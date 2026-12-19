// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { z } from 'zod'
import { HTTPException } from 'hono/http-exception'
import { prisma } from '../lib/prisma'
import { pageQuery, limitQuery } from '../lib/pagination'
import { auth, requireRoles, type AuthUser } from '../middleware/auth'
import type { AppEnv } from '../types'
import { AUDIT_TYPES } from '../domain/enums'
import { csvRow } from '../lib/csv'
import { logger } from '../lib/logger'
import {
  AUDIT_HASH_VERSION,
  AUDIT_RETENTION_DEFAULT_DAYS,
  AUDIT_RETENTION_MAX_DAYS,
  AUDIT_RETENTION_MIN_DAYS,
  GENESIS_HASH,
} from '../lib/audit-chain'
import { writeAuditLog, writeAuditLogStrict } from '../services/audit'
import { auditRequestContext, writeViewAuditLog } from '../services/audit-view'
import {
  acquireAuditHeavySlot,
  getEffectiveFloor,
  getPendingFloor,
  setRetentionFloor,
  notifyChainBroken,
  openAuditExport,
  updateAuditRetentionSettings,
  verifyAuditChain,
  type AuditExportRow,
} from '../services/audit-chain'
import { resolveTenantAuditRetention } from '../services/audit-daily'

export const auditRoutes = new Hono<AppEnv>()

/** 导出流多久没被读取就主动结束（归还并发槽位） */
const EXPORT_IDLE_MS = 60_000

auditRoutes.use('*', auth())
// 审计日志只对管理角色开放。
//
// why：前端把「运营 > 审计」整个页面按 SOC_MANAGER|OPS_ADMIN 隐藏了，后端却只挂了
// auth() —— 任何 L1 分析师直接 curl /api/audit-logs 就能读到全租户的登录失败记录、
// 配置变更、操作者姓名与 IP。这是典型的「前端门禁没在后端复验」。
// 审计日志本身就是合规证据面，读取权限必须与运营配置同级。
//
// 本路由只读：不存在修改 / 删除审计的接口（数据库层也由触发器拒绝 UPDATE/DELETE）。
auditRoutes.use('*', requireRoles('SOC_MANAGER', 'OPS_ADMIN'))

const listQuerySchema = z.object({
  page: pageQuery,
  limit: limitQuery(30),
  // 不在集合里的值当没筛（筛选是显示偏好，传歪了给整表而不是 400）
  type: z.enum(AUDIT_TYPES).optional().catch(undefined),
  userId: z.string().optional(),
  search: z.string().optional(),
  // coerce.date 把非法日期挡成 400，此前 new Date('notadate') 直接进 Prisma 变 500
  startDate: z.coerce.date().optional(),
  endDate: z.coerce.date().optional(),
})

/**
 * GET /api/audit-logs - 审计日志列表
 */
auditRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const query = listQuerySchema.parse(c.req.query())

  const where: any = { tenantId }

  if (query.type) {
    where.type = query.type
  }
  if (query.userId) {
    where.userId = query.userId
  }
  if (query.search) {
    where.OR = [
      { action: { contains: query.search, mode: 'insensitive' } },
      { description: { contains: query.search, mode: 'insensitive' } },
      { userName: { contains: query.search, mode: 'insensitive' } },
      { resourceName: { contains: query.search, mode: 'insensitive' } },
    ]
  }
  if (query.startDate || query.endDate) {
    where.createdAt = {}
    if (query.startDate) where.createdAt.gte = query.startDate
    if (query.endDate) where.createdAt.lte = query.endDate
  }

  const [items, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.auditLog.count({ where }),
  ])

  // PCI DSS 10.2.1.3：对审计日志本身的访问也要留痕。翻页/筛选会连续打很多次，按人去重
  writeViewAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'AUDIT_ACCESS', action: '查看审计日志', resourceType: 'AuditLog',
    ...auditRequestContext(c),
  })

  return c.json({
    success: true,
    data: {
      items,
      total,
      page: query.page,
      limit: query.limit,
      totalPages: Math.ceil(total / query.limit),
    },
  })
})


// ========== 链校验 ==========

/** 手动校验默认只看最近 90 天：近期最常被追问，且耗时可控；全量校验需显式要求 */
const DEFAULT_VERIFY_DAYS = 90

const verifySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  /** 从锚点（或链头）起校验整条链；大租户可能需要数分钟 */
  full: z.boolean().optional(),
})

/**
 * POST /api/audit-logs/verify - 校验当前租户的审计哈希链，返回第一处断链
 *
 * 默认校验最近 90 天（并核对其与前一条的衔接）；full=true 校验整条链；也可给 from/to。
 * 存量回填未完成时返回 status=BACKFILLING（只校验新段），不当作断链告警。
 */
auditRoutes.post('/verify', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = verifySchema.parse(await c.req.json().catch(() => ({})))
  if (body.from && body.to && body.from > body.to) {
    throw new HTTPException(400, { message: '开始时间不能晚于结束时间' })
  }
  const from = body.full ? undefined : (body.from ?? new Date(Date.now() - DEFAULT_VERIFY_DAYS * 86400_000))
  const to = body.full ? undefined : body.to

  // 全量校验是重操作，与导出共用全局并发上限
  const release = body.full ? await acquireAuditHeavySlot() : async () => {}
  if (!release) throw new HTTPException(429, { message: '审计导出或全量校验的并发数已达上限，请稍后再试' })
  let result: Awaited<ReturnType<typeof verifyAuditChain>>
  try {
    result = await verifyAuditChain(tenantId, { from, to })
  } finally {
    await release()
  }
  const alarm = result.status === 'BROKEN' || result.status === 'UNSEALED'

  void writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'AUDIT_VERIFY',
    action: alarm ? '审计链校验失败'
      : result.status === 'BACKFILLING' ? '审计链校验（存量回填中）'
      : result.status === 'CHANGED' ? '审计链校验未完成（校验期间链头被清理，请重试）'
      : '审计链校验通过',
    severity: alarm ? 'CRITICAL' : 'INFO',
    success: !alarm,
    errorMessage: result.break ? `${result.break.reason} @ seq ${result.break.seq}` : alarm ? result.status : undefined,
    metadata: {
      full: !!body.full,
      from: from?.toISOString() ?? null,
      to: to?.toISOString() ?? null,
      status: result.status,
      checked: result.checked,
      fromSeq: result.fromSeq,
      toSeq: result.toSeq,
      headSeq: result.headSeq,
      break: result.break,
    },
    ...auditRequestContext(c),
  })
  if (alarm) await notifyChainBroken(result)

  return c.json({ success: true, data: { ...result, scope: body.full ? 'full' : 'range', from: from?.toISOString() ?? null } })
})

// ========== 导出 ==========

const exportQuerySchema = z.object({
  format: z.enum(['csv', 'jsonl']).default('csv'),
  type: z.enum(AUDIT_TYPES).optional().catch(undefined),
  userId: z.string().optional(),
  search: z.string().max(200).optional(),
  startDate: z.coerce.date().optional(),
  endDate: z.coerce.date().optional(),
})

const CSV_HEADERS = [
  'seq', 'createdAt', 'userName', 'userId', 'type', 'action', 'description', 'severity',
  'resourceType', 'resourceId', 'resourceName', 'ipAddress', 'userAgent', 'method', 'path',
  'statusCode', 'success', 'errorMessage', 'prevHash', 'hash',
] as const

function csvLine(r: AuditExportRow): string {
  return csvRow([
    r.seq, r.createdAt.toISOString(), r.userName, r.userId, r.type, r.action, r.description, r.severity,
    r.resourceType, r.resourceId, r.resourceName, r.ipAddress, r.userAgent, r.method, r.path,
    r.statusCode, r.success, r.errorMessage, r.prevHash, r.hash,
  ])
}

/**
 * JSONL 每行是一条完整记录（参与哈希的全部字段 + prevHash + hash），外部可按
 * server/lib/audit-chain.ts 的规则逐行重算 hash，并核对 seq 连续时 prevHash 首尾相接。
 * 第一行是元数据（算法说明、起始锚点、存量段信息），以 "_meta" 键区分。
 * 尚未回填入链的存量行 seq/prevHash/hash 为 null，排在最前。
 */
function jsonlLine(r: AuditExportRow): string {
  return JSON.stringify({
    id: r.id, tenantId: r.tenantId, seq: r.seq, createdAt: r.createdAt.toISOString(),
    userId: r.userId, userName: r.userName, type: r.type, action: r.action, description: r.description,
    severity: r.severity, resourceType: r.resourceType, resourceId: r.resourceId, resourceName: r.resourceName,
    before: r.before, after: r.after, ipAddress: r.ipAddress, userAgent: r.userAgent, method: r.method,
    path: r.path, statusCode: r.statusCode, duration: r.duration, success: r.success,
    errorMessage: r.errorMessage, metadata: r.metadata, prevHash: r.prevHash, hash: r.hash,
  })
}

/**
 * GET /api/audit-logs/export?format=csv|jsonl - 导出审计日志（按链顺序）
 *
 * 导出动作本身先写审计（严格模式：写不进去就不导出），再流式输出。
 * 背压：ReadableStream 用 pull 模式、highWaterMark = 1 批 —— 客户端读得慢，pull 就不被调用，
 * 数据库那边也就不再取下一批；整份结果不会堆在内存里。客户端断开时 cancel 结束快照事务。
 */
auditRoutes.get('/export', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const query = exportQuerySchema.parse(c.req.query())
  if (query.startDate && query.endDate && query.startDate > query.endDate) {
    throw new HTTPException(400, { message: '开始时间不能晚于结束时间' })
  }
  const { format, ...filter } = query
  const filterMeta = {
    type: filter.type ?? null,
    userId: filter.userId ?? null,
    search: filter.search ?? null,
    startDate: filter.startDate?.toISOString() ?? null,
    endDate: filter.endDate?.toISOString() ?? null,
  }

  // 导出与全量校验共用的全局并发上限（跨实例）
  const release = await acquireAuditHeavySlot()
  if (!release) throw new HTTPException(429, { message: '审计导出或全量校验的并发数已达上限，请稍后再试' })

  try {
    await writeAuditLogStrict({
      tenantId, userId: user.userId, userName: user.name,
      type: 'AUDIT_EXPORT', action: `导出审计日志（${format.toUpperCase()}）`, severity: 'WARNING',
      resourceType: 'AuditLog',
      metadata: { format, ...filterMeta },
      ...auditRequestContext(c),
    })
  } catch {
    await release()
    throw new HTTPException(503, { message: '审计记录写入失败，已中止导出' })
  }

  let cursor: Awaited<ReturnType<typeof openAuditExport>>
  try {
    cursor = await openAuditExport(tenantId, filter)
  } catch (err) {
    await release()
    throw err
  }
  const encoder = new TextEncoder()
  const stamp = new Date().toISOString().slice(0, 10)
  let headerSent = false

  // 客户端长时间不读（挂起的下载、卡住的代理）就主动结束，归还并发槽位
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let ended = false
  const finish = async () => {
    if (ended) return
    ended = true
    if (idleTimer) clearTimeout(idleTimer)
    await release()
  }

  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (idleTimer) clearTimeout(idleTimer)
        try {
          if (!headerSent) {
            headerSent = true
            if (format === 'csv') {
              // BOM 让 Excel 正确识别 UTF-8；单元格统一走 csvCell 防公式注入
              controller.enqueue(encoder.encode('\uFEFF' + CSV_HEADERS.join(',') + '\n'))
            } else {
              const a = cursor.anchor
              const s = cursor.state
              controller.enqueue(encoder.encode(JSON.stringify({
                _meta: {
                  tenantId,
                  exportedAt: new Date().toISOString(),
                  hashVersion: AUDIT_HASH_VERSION,
                  algorithm: 'hash = hex(sha256(utf8(canonical(record) + prevHash))); canonical = PostgreSQL jsonb text of the record fields plus {"v": 1}; see server/lib/audit-chain.ts',
                  genesisPrevHash: GENESIS_HASH,
                  segments: 'legacy rows seq -L..-1 then new rows seq 1..; both start from genesisPrevHash; the hash of seq -1 must equal metadata.legacyTailHash of the first AUDIT_VERIFY record with metadata.event = legacy_backfill_complete',
                  order: cursor.order === 'seq'
                    ? 'seq ascending (chain order)'
                    : 'createdAt, id ascending (legacy backfill still running; sort by seq yourself to check links)',
                  note: 'read in batches without a long transaction: if a retention purge ran during the export, the first rows may be missing and the first prevHash then matches a newer anchor',
                  legacy: s ? { count: s.legacyCount, completed: s.backfillCompletedAt !== null } : null,
                  anchor: a ? { seq: a.seq, hash: a.hash, cutoff: a.cutoff.toISOString() } : null,
                  filter: filterMeta,
                },
              }) + '\n'))
            }
          } else {
            const batch = await cursor.next()
            if (!batch) {
              controller.close()
              await finish()
              return
            }
            controller.enqueue(encoder.encode(batch.map(format === 'csv' ? csvLine : jsonlLine).join('\n') + '\n'))
          }
          idleTimer = setTimeout(() => {
            logger.warn({ tenantId }, '[Audit] 导出客户端 60 秒未读取，主动结束')
            try {
              controller.error(new Error('export idle timeout'))
            } catch {
              /* 流已结束 */
            }
            void finish()
          }, EXPORT_IDLE_MS)
        } catch (err) {
          logger.error({ err: (err as Error)?.message, tenantId }, '[Audit] 导出中断')
          controller.error(err)
          await finish()
        }
      },
      async cancel() {
        await finish()
      },
    },
    { highWaterMark: 1 }
  )

  return new Response(stream, {
    headers: {
      'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8',
      'Content-Disposition': `attachment; filename="audit-log-${stamp}.${format}"`,
      'Cache-Control': 'no-store',
    },
  })
})

// ========== 保留期 ==========

/** 当前租户的审计保留期：设置值、生效值、可选范围 */
async function retentionView(tenantId: string) {
  const r = await resolveTenantAuditRetention(tenantId)
  return {
    configuredDays: r.settings.configured,
    effectiveDays: r.days,
    defaultDays: AUDIT_RETENTION_DEFAULT_DAYS,
    minDays: AUDIT_RETENTION_MIN_DAYS,
    maxDays: AUDIT_RETENTION_MAX_DAYS,
    /** 库内清理下限（0 = 永久）与挂起中的降低 */
    floorDays: await getEffectiveFloor(tenantId),
    pendingFloor: await getPendingFloor(tenantId),
  }
}

/** GET /api/audit-logs/retention */
auditRoutes.get('/retention', async (c) => {
  const tenantId = c.get('tenantId') as string
  return c.json({ success: true, data: await retentionView(tenantId) })
})

const retentionSchema = z.object({
  days: z.number().int().min(AUDIT_RETENTION_MIN_DAYS).max(AUDIT_RETENTION_MAX_DAYS),
})

/**
 * PUT /api/audit-logs/retention - 设置本租户审计保留天数（365–3650）。仅运维管理员。
 */
auditRoutes.put('/retention', requireRoles('OPS_ADMIN'), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const { days } = retentionSchema.parse(await c.req.json())
  const before = (await resolveTenantAuditRetention(tenantId)).settings.configured
  const auditBase = {
    tenantId, userId: user.userId, userName: user.name,
    type: 'AUDIT_RETENTION' as const, severity: 'CRITICAL' as const,
    resourceType: 'Tenant', resourceId: tenantId,
    before: { auditRetentionDays: before }, after: { auditRetentionDays: days },
    ...auditRequestContext(c),
  }

  // 改保留期直接决定哪些证据会被删，必须先留痕再生效
  try {
    await writeAuditLogStrict({ ...auditBase, action: `修改审计日志保留期为 ${days} 天` })
  } catch {
    throw new HTTPException(503, { message: '审计记录写入失败，设置未保存' })
  }
  try {
    await updateAuditRetentionSettings(tenantId, { configured: days })
    // 库内清理下限同步：提高立即生效，降低要 30 天后才生效（库函数在链上留记录）
    await setRetentionFloor(tenantId, days, user.name)
  } catch (err) {
    // 上面那条记的是「意图」；真没改成要再记一条失败，否则审计里看起来像是改成功了
    void writeAuditLog({
      ...auditBase, action: `修改审计日志保留期为 ${days} 天失败`, success: false,
      errorMessage: err instanceof Error ? err.message : String(err),
    })
    throw err
  }
  return c.json({ success: true, data: await retentionView(tenantId) })
})
