// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { logger } from '../lib/logger'
import { tr } from '../lib/locale'
import { z } from 'zod'
import { createHmac, timingSafeEqual } from 'crypto'
import { HTTPException } from 'hono/http-exception'
import { prisma } from '../lib/prisma'
import { pageQuery, limitQuery } from '../lib/pagination'
import { generateTicketNumber } from '../lib/ticket-number'
import { slaAttachQueue } from '../lib/queue'
import { triggerNotification } from '../services/notification'
import { enqueueAutomation, buildTicketFacts } from '../services/automation-events'
import { afterAlertLinked, afterTicketCreated, changeTicketStatus } from '../services/ticket-lifecycle'
import { parseAlertAi } from '../services/alert-ai'
import {
  deriveCorrelation,
  isGenericEntity,
  selectChainLinks,
  shouldMergeIntoParent,
  stableFingerprint,
  type ChainCandidate,
} from '../services/alert-correlation'
import {
  buildTicketDescription,
  elkEntities,
  legacySiemRefs,
  listEntities,
  MAX_SIEM_REFS,
  normalizeAlert,
  siemRefKey,
  toSourcePlatform,
  type SiemRef,
} from '../services/alert-normalize'
import { ALERT_STATUSES } from '../domain/enums'
import { eventBus } from '../lib/event-bus'
import { auth, requireRoles, type AuthUser } from '../middleware/auth'
import { writeAuditLog } from '../services/audit'
import {
  ACTIVE_ALERT_STATUSES,
  ALERT_RECOVERY_RESOLVER,
  TICKET_CASCADE_RESOLVER,
  buildAlertStatusUpdate,
  canTransitionAlert,
  type AlertStatusValue,
} from '../services/alert-status'
import { TERMINAL_STATUSES, type TicketStatus } from '../services/ticket-state-machine'
import type { Alert, Prisma } from '@prisma/client'
import { apiKeyAuth, requireScope } from '../middleware/api-key'
import { rateLimiter, getClientIp } from '../middleware/rate-limit'
import { API_KEY_SCOPES } from '../services/api-key'
import type { AppEnv } from '../types'
import {
  SUPPRESS_REASONS,
  appendOccurrence,
  isQuietSuppression,
  isRecoveryEvent,
  mergeStoredFacts,
  occurrencesToKeep,
  securityTagsOf,
  severityRank,
  suppressionData,
  type SuppressionDecision,
} from '../services/alert-policy'
import {
  alertFactsOf,
  appendOccurrenceAtomic,
  decideOrAllow,
  loadSuppressionContext,
} from '../services/alert-suppression'
import { applyElkRecovery, applyRecovery } from '../services/alert-recovery'
import { stripNul } from '../lib/nul-bytes'
import { capDepth } from '../lib/json-depth'

export const alertRoutes = new Hono<AppEnv>()

// ========== Schemas ==========

const listQuerySchema = z.object({
  page: pageQuery,
  limit: limitQuery(25),
  status: z.string().optional(),
  severity: z.string().optional(),
  sourcePlatform: z.string().optional(),
  // 分类过滤：全站顶栏的作用域切换器按工单分类过滤，告警也带 category，
  // 少这一项会让切换器在告警页静默失效（zod 把未知键剥掉，不报错也不过滤）
  category: z.string().optional(),
  search: z.string().optional(),
  // 压制筛选：true = 只看被压制（没建单）的，false = 只看没被压制的；suppressReason 逗号分隔、优先
  suppressed: z.enum(['true', 'false']).optional(),
  suppressReason: z.string().optional(),
  // 白名单：sortBy 直接进 Prisma orderBy，自由串会让不存在的字段打出 500；
  // 非法值 catch 回落默认，别让一个拼错的列名把列表页打挂
  sortBy: z
    .enum(['alertId', 'title', 'severity', 'status', 'sourcePlatform', 'occurrenceCount', 'alertTime', 'createdAt', 'updatedAt'])
    .catch('alertTime'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
})

// 取自唯一真源 server/domain/enums.ts —— 这里原本另存了一份同样的字面量
const ALERT_STATUS_ENUM = ALERT_STATUSES

// 告警分诊(改状态/批量)开放给所有 SOC 角色,排除 CUSTOMER_USER——客户无权改告警状态
const ALERT_TRIAGE_ROLES = ['L1_ANALYST', 'L2_ANALYST', 'L3_EXPERT', 'SOC_MANAGER', 'OPS_ADMIN'] as const

const updateAlertSchema = z.object({
  status: z.enum(ALERT_STATUS_ENUM).optional(),
  resolution: z.string().optional(),
})

// 批量改状态：ids 上限 500，防单请求把库拖垮；status 必填（目前批量仅支持改状态）
const bulkAlertSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(500),
  status: z.enum(ALERT_STATUS_ENUM),
})

// ========== 告警严重度 → 工单优先级映射 ==========

const SEVERITY_TO_PRIORITY: Record<string, 'P1' | 'P2' | 'P3' | 'P4'> = {
  CRITICAL: 'P1',
  HIGH: 'P2',
  MEDIUM: 'P3',
  LOW: 'P4',
  INFO: 'P4',
}


// ================================================================
// 已认证路由（Session 认证，面向前端）
// ================================================================

const authedRoutes = new Hono<AppEnv>()
authedRoutes.use('*', auth())

/**
 * GET /api/alerts - 告警列表
 */
authedRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const query = listQuerySchema.parse(c.req.query())

  const where: any = { tenantId }

  if (query.status) {
    where.status = { in: query.status.split(',') }
  }
  if (query.severity) {
    where.severity = { in: query.severity.split(',') }
  }
  if (query.sourcePlatform) {
    where.sourcePlatform = query.sourcePlatform
  }
  if (query.category) {
    where.category = query.category
  }
  if (query.suppressReason) {
    // 只认已知原因：拼错的值进 where 不报错，只会让列表静默变空
    const reasons = query.suppressReason.split(',').filter((r) => (SUPPRESS_REASONS as readonly string[]).includes(r))
    where.suppressReason = { in: reasons }
  } else if (query.suppressed === 'true') {
    where.suppressReason = { not: null }
  } else if (query.suppressed === 'false') {
    where.suppressReason = null
  }
  if (query.search) {
    where.OR = [
      { title: { contains: query.search, mode: 'insensitive' } },
      { alertId: { contains: query.search, mode: 'insensitive' } },
      { description: { contains: query.search, mode: 'insensitive' } },
    ]
  }

  const [items, total] = await Promise.all([
    prisma.alert.findMany({
      where,
      orderBy: { [query.sortBy]: query.sortOrder },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.alert.count({ where }),
  ])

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

/**
 * GET /api/alerts/:id - 告警详情
 */
authedRoutes.get('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const alert = await prisma.alert.findFirst({
    where: { id, tenantId },
  })

  if (!alert) {
    throw new HTTPException(404, { message: '告警不存在' })
  }

  return c.json({ success: true, data: alert })
})

/**
 * PATCH /api/alerts/:id - 更新告警状态
 */
authedRoutes.patch('/:id', requireRoles(...ALERT_TRIAGE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = updateAlertSchema.parse(await c.req.json())

  const alert = await prisma.alert.findFirst({
    where: { id, tenantId },
  })

  if (!alert) {
    throw new HTTPException(404, { message: '告警不存在' })
  }

  // 时间戳盖章逻辑与 /bulk 共用同一纯函数（buildAlertStatusUpdate）
  const updateData: any = { ...body }
  if (body.status) {
    if (!canTransitionAlert(alert.status, body.status)) {
      throw new HTTPException(400, {
        message: `不允许从 ${alert.status} 转换到 ${body.status}`,
      })
    }
    Object.assign(updateData, buildAlertStatusUpdate(alert.status, body.status, user.userId))
  }

  // 乐观锁：把读到的旧状态写进 where。与工单同理 —— 校验用的是读快照，
  // 读写之间无互斥，并发下两个请求会各自通过校验并先后落盘。
  if (body.status) {
    const claimed = await prisma.alert
      .updateMany({
        where: { id, tenantId, status: alert.status },
        data: updateData,
      })
      .catch(rethrowReopenConflict)
    if (claimed.count === 0) {
      throw new HTTPException(409, { message: '告警状态已被其他人变更，请刷新后重试' })
    }
    const updated = await prisma.alert.findUnique({ where: { id } })
    return c.json({ success: true, data: updated })
  }

  const updated = await prisma.alert.update({
    where: { id },
    data: updateData,
  })

  return c.json({ success: true, data: updated })
})

/**
 * POST /api/alerts/bulk - 批量改告警状态
 *
 * tenantId 恒在 where（多租户隔离硬约束，杜绝跨租户批量）。updateMany 无法按各告警
 * 当前状态逐条盖 acknowledged/resolved 时间戳，故逐条 update（ids ≤ 500 可接受）。
 */
authedRoutes.post('/bulk', requireRoles(...ALERT_TRIAGE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = bulkAlertSchema.parse(await c.req.json())

  const alerts = await prisma.alert.findMany({
    where: { tenantId, id: { in: body.ids } },
    select: { id: true, status: true, fingerprint: true },
  })

  const now = new Date()
  // 非法流转直接跳过，不能因为走批量入口就绕开状态机
  let eligible = alerts.filter((a) => canTransitionAlert(a.status, body.status))

  // 批量重新打开：同指纹已有活跃告警（再次触发后新建的那条）、或本批里同指纹的第二条，
  // 都会撞 Alert_active_fingerprint_key —— 单事务里撞一条就整批回滚成 500。预先跳过，计进 skipped
  if (body.status === 'NEW' && eligible.length > 0) {
    const active = await prisma.alert.findMany({
      where: {
        tenantId,
        fingerprint: { in: [...new Set(eligible.map((a) => a.fingerprint))] },
        status: { in: [...ACTIVE_ALERT_STATUSES] },
      },
      select: { fingerprint: true },
    })
    const taken = new Set(active.map((a) => a.fingerprint))
    eligible = eligible.filter((a) => {
      if (taken.has(a.fingerprint)) return false
      taken.add(a.fingerprint)
      return true
    })
  }

  // 单事务批量提交:原子(全成全败),避免部分成功留下不一致状态。
  // where 带上读到的旧状态，并发批量之间互斥。
  const results = await prisma
    .$transaction(
      eligible.map((a) =>
        prisma.alert.updateMany({
          where: { id: a.id, tenantId, status: a.status },
          data: buildAlertStatusUpdate(a.status, body.status as AlertStatusValue, user.userId, now),
        })
      )
    )
    .catch(rethrowReopenConflict)

  // updated 取 updateMany 的实际命中数（并发改过状态的那条命中 0 行不算写入）；
  // 不存在 / 跨租户的 id 和非法流转的一起计入 skipped，三者相加等于 requested
  const updated = results.reduce((n, r) => n + r.count, 0)
  const skipped = body.ids.length - updated

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'ALERT_BULK_STATUS', action: '批量更新告警状态',
    description: `批量将 ${updated} 条告警置为 ${body.status}`,
    severity: 'INFO',
    metadata: { ids: eligible.map((a) => a.id), status: body.status, skipped },
  })

  return c.json({
    success: true,
    data: { updated, requested: body.ids.length, skipped },
  })
})

/**
 * DELETE /api/alerts/:id - 删除告警（硬删，Alert 无软删字段）
 *
 * 破坏性操作，限管理员角色。tenantId 过滤确保只能删本租户告警。
 */
authedRoutes.delete('/:id', requireRoles('SOC_MANAGER', 'OPS_ADMIN'), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  const alert = await prisma.alert.findFirst({ where: { id, tenantId } })
  if (!alert) {
    throw new HTTPException(404, { message: '告警不存在' })
  }

  await prisma.alert.delete({ where: { id } })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'ALERT_DELETE', action: '删除告警',
    description: `删除告警 ${alert.alertId}: ${alert.title}`,
    severity: 'WARNING',
    resourceType: 'Alert', resourceId: alert.id, resourceName: alert.alertId,
  })

  return c.json({ success: true })
})

// ================================================================
// 公开 Webhook 路由（API Key 认证，面向外部 SIEM/脚本）
// ================================================================

/** 定长 hex 摘要的常量时间比对。长度不等直接判假（摘要长度本就是公开常量）。 */
function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  try {
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
  } catch {
    return false
  }
}

/** 坏 JSON 是调用方的错，回 400 让对方能自查；不接住会落到全局错误处理变成 500 */
function parseJsonBody(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    throw new HTTPException(400, { message: '请求体不是合法的 JSON' })
  }
}

const webhookRoutes = new Hono<AppEnv>()
webhookRoutes.use('*', apiKeyAuth())
webhookRoutes.use('*', requireScope(API_KEY_SCOPES.ALERTS_INGEST))

// 背压安全阀:单个 webhook 每分钟上限。建单链路每请求多次 DB 往返,某个 SIEM
// 配置错/被打爆时会把全库拖垮。超限返回 429,规范客户端应退避重试(告警不丢)。
// 默认 300/min(5/s)远高于正常告警速率,只拦异常洪峰;可经环境变量调整配额。
// ponytail: 这是「拒绝式」背压。要「吸收式」(入库后异步建单、burst 不丢)需把
// 关联+建单搬进 worker,但会改掉同步返回 ticketId 的响应契约,风险更大,留作后续。
const WEBHOOK_RATE_MAX = Number(process.env.WEBHOOK_RATE_LIMIT_PER_MIN) || 300
webhookRoutes.use(
  '*',
  rateLimiter({
    name: 'alert-webhook',
    windowMs: 60_000,
    max: WEBHOOK_RATE_MAX,
    // why 三级兜底：新体系 ApiKey 只 set apiKeyId 不 set webhookConfig，只看后者会让所有
    // 用新 key 的租户挤进同一个 webhook:unknown 桶，任一租户洪峰把别家也打成 429
    keyGenerator: (c) =>
      `webhook:${c.get('apiKeyId') ?? (c.get('webhookConfig') as any)?.id ?? getClientIp(c)}`,
    message: '告警上报过于频繁,请降低频率或联系管理员提升配额',
  })
)

/**
 * POST /api/alerts/webhook/:provider - 接收外部告警并自动创建工单
 *
 * 认证方式: Authorization: Bearer <WebhookConfig.secret>
 * Provider: splunk / elk / wazuh / other
 *
 * 流程:
 * 1. 验证 API Key → 获取 tenantId
 * 2. 可选签名验证 (HMAC-SHA256)
 * 3. 告警去重 (fingerprint)
 * 4. 创建 Alert 记录
 * 5. 自动创建关联 Ticket
 * 6. 触发 SLA 挂载 + 通知
 */
webhookRoutes.post('/:provider', async (c) => {
  const tenantId = c.get('tenantId') as string
  const webhookConfig = c.get('webhookConfig') as any
  // 入站一律剥 NUL 而不是拒：Postgres 存不了 NUL，但 SIEM 报文里偶尔带（二进制日志片段、截断的字段），
  // 拒成 400 来源多半不会改报文重发，等于丢告警。签名照旧对原文验（发送方签的是原文）
  const provider = stripNul(c.req.param('provider')).toUpperCase()

  let payload: any

  // —— 签名验证 ——
  // 新体系 ApiKey 路径没有 webhookConfig（签名验证是旧 WebhookConfig 的功能），不能直接解引用
  if (webhookConfig?.verifySignature) {
    const rawBody = await c.req.text()
    const signatureHeader = webhookConfig.signatureHeader || 'X-Webhook-Signature'
    const receivedSig = c.req.header(signatureHeader)

    if (!receivedSig) {
      await markFailure(webhookConfig?.id, '缺少签名头')
      throw new HTTPException(401, { message: `缺少签名头: ${signatureHeader}` })
    }

    const expectedSig = createHmac('sha256', webhookConfig.secret)
      .update(rawBody)
      .digest('hex')

    // 支持 sha256=xxx 格式和纯 hex 格式
    const normalizedSig = receivedSig.replace(/^sha256=/, '')
    // 常量时间比对:`!==` 会在第一个不同字节处短路,把「猜对了几位」通过响应时间
    // 泄漏出去,让攻击者能逐字节还原出 HMAC(进而伪造任意告警)。
    if (!timingSafeHexEqual(normalizedSig, expectedSig)) {
      await markFailure(webhookConfig?.id, '签名验证失败')
      throw new HTTPException(401, { message: '签名验证失败' })
    }

    // 签名验证通过，需要重新解析 body（text 已消费）
    payload = parseJsonBody(rawBody)
  } else {
    payload = parseJsonBody(await c.req.text())
  }
  // 先截深度再剥 NUL：几千层嵌套的畸形报文在后面的 JSON.stringify / 写 rawPayload 时会爆栈 500，
  // 截掉异常的深层部分让告警照常入库（见 lib/json-depth.ts）
  const capped = capDepth(payload)
  const truncated = capped !== payload
  payload = stripNul(capped)

  // —— 解析告警数据（支持多 provider 格式） ——
  const alertData = normalizeAlert(provider, payload)
  // 报文顶层的结构化 AI 结论（可选）：宽松校验，畸形字段丢掉、不影响收告警（services/alert-ai.ts）
  const aiInsight = parseAlertAi(payload)
  // 报文被截过：告警上留个标记，分析员知道原文不全。payload:* 是系统保留前缀，报文自带的会被剥掉
  if (truncated) alertData.tags.push('payload:truncated')
  // 这次请求用的接入凭据：新体系 ApiKey 的 id，旧体系 WebhookConfig 的 id。记进告警，恢复事件要对得上
  const ingestKeyId: string | null = (c.get('apiKeyId') as string | undefined) ?? webhookConfig?.id ?? null

  // —— 恢复事件（status=resolved / event_type=recovery，约定见 alert-policy.ts isRecoveryEvent）——
  // 不建告警、不建单：只把同指纹的活跃告警置为已恢复；对不上就回 recovered=false，来源不必重试
  if (isRecoveryEvent(provider, payload)) {
    // 恢复事件必须带得出身份：显式指纹或规则名。两者都没有时指纹只是标题的哈希，
    // 拿它去「解决」告警等于按标题模糊匹配 —— 宁可拒掉让来源补字段
    const explicitFingerprint = alertData.fingerprint !== stableFingerprint(alertData)
    if (!explicitFingerprint && !alertData.ruleName.trim()) {
      throw new HTTPException(400, { message: '恢复事件必须带指纹或规则名' })
    }
    const result =
      toSourcePlatform(provider) === 'ELK' && payload.watch_id
        ? await applyElkRecovery(tenantId, String(payload.watch_id), payload, provider, ingestKeyId)
        : await applyRecovery(tenantId, alertData.fingerprint, provider, ingestKeyId)
    await markSuccess(webhookConfig?.id)
    // 不回显指纹：指纹是「规则名 + 主机」推出来的，回给调用方等于教人怎么伪造恢复
    return c.json({ success: true, data: { recovery: true, ...result } })
  }

  // 压制判定用的是这一次上报的事实（严重度、主机等），不是库里第一次的快照
  const facts = alertFactsOf(provider, alertData)

  // —— 告警去重 ——
  //
  // 注意：这段「先查后写」在并发下不成立 —— 实测 4 条同指纹告警同时到达，
  // 全部走 create 分支，产生 4 条重复告警 + 4 张重复工单。SIEM 告警风暴恰恰
  // 就是并发场景，去重会在最需要它的时候失效。
  // 真正的不变量落在数据库上：Alert_active_fingerprint_key 部分唯一索引保证
  // 「同租户同指纹最多一条活跃告警」。这里的快路径只是省一次写；真正兜底的是
  // 下面 create 的 P2002 捕获 —— 撞约束说明另一条并发请求已经建好了，转合并即可。
  //
  // 去重只认活跃告警：工单结案时会把名下的活跃告警连带处置（ticket-lifecycle），结案后
  // 同指纹再次触发就走下面的新建路径 —— 建新单、关联前序工单。否则计数加在挂着已结案
  // 工单的旧告警上，既没有新工单，也没有任何通知。

  /**
   * 把这次上报计进一条已有的活跃告警。返回 null 表示这条告警其实挂在已结案工单上
   * （修复前的存量数据，或结案与这次上报并发）：这里补上连带处置，调用方按「再次触发」新建。
   */
  const mergeOccurrence = async (target: Alert): Promise<Response | null> => {
    const ticket = target.ticketId
      ? await prisma.ticket.findFirst({
          where: { id: target.ticketId, tenantId, isDeleted: false },
          select: { id: true, ticketNumber: true, status: true },
        })
      : null
    if (ticket && TERMINAL_STATUSES.includes(ticket.status as TicketStatus)) {
      await prisma.alert.updateMany({
        where: { id: target.id, tenantId, status: { in: [...ACTIVE_ALERT_STATUSES] } },
        data: { status: 'RESOLVED', resolvedAt: new Date(), resolvedBy: TICKET_CASCADE_RESOLVER },
      })
      return null
    }

    // 没挂工单的活跃告警（被压制的，或上次建单失败的孤儿）：每次上报都重新判定压不压。
    // 窗口结束、静默到期、严重度升上来、计数到了，这一次就补建单；不在后台定时补建 ——
    // 维护窗口里攒下的告警窗口一结束全变成工单，正是维护窗口要避免的
    const now = new Date()

    // 计数只加在仍活跃的告警上：同指纹的恢复事件可能刚把它解决掉。命中 0 行就当它已不活跃，
    // 回 null 让调用方按新告警走（经「恢复后又触发」会并回原工单），不往已恢复的告警上记次数
    // 这次上报带来的安全标记 / MITRE 并进库里的告警（只增不减）：同指纹第一次按运维进来、
    // 后来的上报带了 ES 特征，告警就得从此按安全处理。sd_class:ops 不随后续上报并入（见 mergeStoredFacts）
    const newSecurityTags = securityTagsOf(alertData.tags).filter((t) => !(target.tags ?? []).includes(t))
    const newTactics = alertData.mitreTactics.filter((t) => !(target.mitreTactics ?? []).includes(t))
    const newTechniques = alertData.mitreTechniques.filter((t) => !(target.mitreTechniques ?? []).includes(t))
    const counted = await prisma.alert.updateMany({
      where: { id: target.id, tenantId, status: { in: [...ACTIVE_ALERT_STATUSES] } },
      data: {
        occurrenceCount: { increment: 1 },
        lastOccurrence: now,
        rawPayload: payload,
        // 这次带了 AI 结论就换成最近一次的；没带不清掉上一次的
        ...(aiInsight ? { aiInsight: aiInsight as object } : {}),
        ...(newSecurityTags.length ? { tags: { push: newSecurityTags } } : {}),
        ...(newTactics.length ? { mitreTactics: { push: newTactics } } : {}),
        ...(newTechniques.length ? { mitreTechniques: { push: newTechniques } } : {}),
      },
    })
    if (counted.count === 0) return null
    // 严重度只升不降：窗口里 MEDIUM 的告警后来升到 CRITICAL，库里要跟着升，结束摘要（按库里的严重度筛 HIGH+）
    // 才报得出来，判定也按升级后的重新评估（升到 HIGH 后计数阈值豁免）。
    // 一条条件 SQL：PG 枚举按声明顺序比较（CRITICAL < HIGH < … < INFO），只在库里更低时写，并发升级不会被降回去
    if (severityRank(alertData.severity) > severityRank(target.severity)) {
      await prisma.$executeRaw`
        UPDATE "Alert" SET "severity" = ${alertData.severity}::"AlertSeverity", "updatedAt" = NOW()
        WHERE "id" = ${target.id} AND "tenantId" = ${tenantId} AND "severity" > ${alertData.severity}::"AlertSeverity"`.catch(
        (err: Error) => logger.error({ err: err.message, alertId: target.id }, '[Webhook] 升级告警严重度失败')
      )
    }
    // rawPayload 是「最近一次」的报文；这次触发对应的 notable 记进 siemRefs，回写与认领才找得到它
    // 挂着工单时同一个事务里刷新工单 updatedAt（加锁顺序见 appendSiemRef）
    await appendSiemRef(tenantId, target, alertData.siemRef, ticket?.id ?? null)

    // ELK 一份报文可带多台主机、按规则合并：比上一次多出来的主机写进工单时间线，不然只剩计数、没人看得到
    if (ticket && toSourcePlatform(provider) === 'ELK') {
      const before = new Set(elkEntities(target.rawPayload))
      const added = elkEntities(payload).filter((e) => !before.has(e))
      if (added.length) {
        await prisma.ticketTimeline
          .create({
            data: {
              ticketId: ticket.id,
              action: 'ALERT_ENTITIES_ADDED',
              description: tr(`告警再次触发，新增对象: ${listEntities(added)}`, `Alert fired again with new affected objects: ${listEntities(added)}`),
              isAutomatic: true,
              metadata: { alertId: target.id, count: added.length },
            },
          })
          .then(() => eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId: ticket.id } }))
          .catch((err: Error) => logger.error({ err: err.message, ticketId: ticket.id }, '[Webhook] 记录新增对象失败'))
      }
    }

    let decision: SuppressionDecision | null = null
    if (!ticket) {
      const ctx = await loadSuppressionContext(tenantId, now)
      // 计数阈值开着才需要计数：SQL 原子追加并截断，拿库里返回的列表判定（并发上报不丢次数）；
      // 失败返回 null，判定按放行处理
      const recent =
        ctx && ctx.policy.countThreshold.enabled
          ? await appendOccurrenceAtomic(tenantId, target.id, now, occurrencesToKeep(ctx.policy))
          : null
      // 判定以库里的告警为底（按安全入库的不会因为这次上报声明了 ops 就被压）
      decision = decideOrAllow(ctx, mergeStoredFacts(facts, target), recent, now)
      // 压制字段只写在仍没挂工单的告警上：并发的另一次上报可能刚补建了工单、清了压制标记，
      // 这里晚到的「还在压」不能把标记写回一条已有工单的告警
      await prisma.alert.updateMany({
        where: { id: target.id, tenantId, ticketId: null },
        data: suppressionData(decision, now, target),
      })
    }

    if (!ticket && decision) {
      await markSuccess(webhookConfig?.id)
      return c.json({
        success: true,
        data: {
          id: target.id,
          deduplicated: true,
          occurrenceCount: target.occurrenceCount + 1,
          ticketId: null,
          suppressed: true,
          suppressReason: decision.reason,
          suppressRuleName: decision.ruleName,
        },
      })
    }

    if (!ticket) {
      // 孤儿告警：上次建单失败（告警已入库、建单抛错）、工单被删除（删除会把 ticketId 置空），
      // 或刚解除压制。不补建的话这个指纹以后每次触发都只加计数，永远不会再有工单。
      // 在这里补建（照常走归并/建单/通知）
      return linkOrCreateTicket({ ...target, occurrenceCount: target.occurrenceCount + 1 })
    }

    afterAlertLinked(tenantId, ticket.id, target.id)
    await markSuccess(webhookConfig?.id)
    return c.json({
      success: true,
      data: {
        id: target.id,
        deduplicated: true,
        occurrenceCount: target.occurrenceCount + 1,
        ticketId: ticket.id,
        // 调用方（如 RST Splunk AI Copilot）要给分析员显示「已并入 TKT-…」，只有 id 认不出
        ticketNumber: ticket.ticketNumber,
      },
    })
  }

  /** 告警（新建的，或补建工单的孤儿）→ 关联归并进已有工单，或新建工单 */
  const linkOrCreateTicket = async (alert: Alert): Promise<Response> => {
    const priority = SEVERITY_TO_PRIORITY[alertData.severity] || 'P3'

    // —— 告警关联：同一主机/IP/用户在关联窗口内已有活跃工单 → 归并，不再建新单 ——
    // why：告警风暴（同一实体短时间内大量不同规则告警）否则会 1:1 变成工单风暴、淹没 SOC。
    // 精确指纹去重（上面）只收敛"完全相同的重复告警"，跨指纹的同实体关联由这里兜住。
    const corr = deriveCorrelation(alertData)
    // 同实体、关联时间窗内已挂工单的告警所挂的工单 id（新近在前）：归并取第一条，攻击链关联取全部，
    // 两处共用这一次查询。
    // ponytail: 实体数组字段无 GIN 索引，has 走顺序扫描；告警量大时给 Alert 的
    // (tenantId, receivedAt) 与 hostnames/sourceIps/usernames 加索引，此处查询即可提速。当前 MVP 量级可接受。
    const siblingTicketIds: string[] = corr
      ? (
          await prisma.alert.findMany({
            where: {
              tenantId,
              id: { not: alert.id },
              ticketId: { not: null },
              receivedAt: { gte: new Date(Date.now() - correlationWindowMs()) },
              [corr.field]: { has: corr.key },
            },
            orderBy: { receivedAt: 'desc' },
            take: CHAIN_SCAN_ALERTS,
            select: { ticketId: true },
          })
        ).map((s) => s.ticketId as string)
      : []
    if (corr) {
      const recentTicketId = siblingTicketIds[0]
      if (recentTicketId) {
        const parent = await prisma.ticket.findFirst({
          where: { id: recentTicketId, tenantId, isDeleted: false, status: { notIn: ['RESOLVED', 'CLOSED'] } },
        })

        // 仅在新告警「不比」现有工单更紧急时归并；更紧急者跳过归并、走下方正常路径
        // 另建单并照常触发通知——确保高危告警不被静默并入低优先级工单、通知不被吞。
        if (parent && shouldMergeIntoParent(priority, parent.priority)) {
          await prisma.alert.update({
            where: { id: alert.id },
            data: { ticketId: parent.id, ticketNumber: parent.ticketNumber, ...NOT_SUPPRESSED },
          })
          await prisma.ticket.update({
            where: { id: parent.id },
            data: {
              relatedAlertIds: { push: alert.id },
              timeline: {
                create: {
                  action: 'ALERT_CORRELATED',
                  description: tr(`关联告警归并: ${alertData.title} (${corr.field}=${corr.key})`, `Related alert merged: ${alertData.title} (${corr.field}=${corr.key})`),
                  metadata: { alertId: alert.id, correlationField: corr.field, correlationKey: corr.key, severity: alertData.severity } as any,
                },
              },
            },
          })

          // 归并只刷新看板/详情，不再发"新工单"通知（避免风暴期通知轰炸；
          // 更紧急的告警已在上面被排除、会另建单并正常通知）
          eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId: parent.id } })
          // 建单时的认领任务早已跑完，归并进来的告警带来的 notable 要另外认领
          afterAlertLinked(tenantId, parent.id, alert.id)
          await markSuccess(webhookConfig?.id)
          logger.info(`[Webhook] ${provider} → 告警 ${alert.alertId} 归并到工单 ${parent.ticketNumber} (${corr.field}=${corr.key})`)

          return c.json({
            success: true,
            data: { alertId: alert.id, correlated: true, ticketId: parent.id, ticketNumber: parent.ticketNumber },
          }, 201)
        }
      }
    }

    // —— 无可关联工单：创建新工单 ——
    // 同指纹以前建过单（多半已结案、告警随之处置）：新单与它互相关联，处置人一眼看出是复发
    const prevAlert = await prisma.alert.findFirst({
      where: { tenantId, fingerprint: alertData.fingerprint, id: { not: alert.id }, ticketId: { not: null } },
      orderBy: { createdAt: 'desc' },
      select: { ticketId: true, resolvedBy: true },
    })
    const prevTicket = prevAlert?.ticketId
      ? await prisma.ticket.findFirst({
          where: { id: prevAlert.ticketId, tenantId, isDeleted: false },
          select: {
            id: true, ticketNumber: true, title: true, status: true, priority: true, assigneeId: true,
            createdById: true, customerId: true, customerName: true, createdAt: true, slaStatus: true,
          },
        })
      : null

    // —— 恢复后又触发（抖动）：上一条是来源自动恢复的、它的工单还没结 → 并回那张单 ——
    // why：CPU、5xx 这类运维告警常在阈值附近反复「恢复 / 触发」，每抖一次建一张新单会把值班淹掉。
    // 只认来源恢复的（ALERT_RECOVERY_RESOLVER）：分析员手动结掉告警后再触发，仍按复发建新单
    if (
      prevTicket &&
      prevAlert?.resolvedBy === ALERT_RECOVERY_RESOLVER &&
      !TERMINAL_STATUSES.includes(prevTicket.status as TicketStatus) &&
      shouldMergeIntoParent(priority, prevTicket.priority)
    ) {
      const claimed = await prisma.alert.updateMany({
        where: { id: alert.id, tenantId, ticketId: null },
        data: { ticketId: prevTicket.id, ticketNumber: prevTicket.ticketNumber, ...NOT_SUPPRESSED },
      })
      if (claimed.count > 0) {
        await prisma.ticket.update({
          where: { id: prevTicket.id },
          data: {
            relatedAlertIds: { push: alert.id },
            timeline: {
              create: {
                action: 'ALERT_RECURRED',
                description: tr(`告警恢复后再次触发，并回本工单: ${alertData.title}`, `Alert fired again after recovering, merged back into this ticket: ${alertData.title}`),
                isAutomatic: true,
                metadata: { alertId: alert.id, severity: alertData.severity },
              },
            },
          },
        })
        // 原单挂起等外部（PENDING）时告警又来了：拉回处理中（changeTicketStatus 写时间线与审计）。
        // 失败只记日志 —— 告警已并进去，状态没拉回来不该让这次上报失败
        if (prevTicket.status === 'PENDING') {
          await changeTicketStatus(tenantId, { userId: null, name: 'SignalDesk' }, prevTicket, 'IN_PROGRESS', {
            reason: tr('告警恢复后再次触发', 'Alert fired again after recovering'),
          }).catch((err: Error) => logger.error({ err: err.message, ticketId: prevTicket.id }, '[Webhook] 复发拉回处理中失败'))
        }
        // 并回不发「新工单」通知，但负责人得知道问题又回来了
        if (prevTicket.assigneeId) {
          await prisma.notification
            .create({
              data: {
                tenantId,
                userId: prevTicket.assigneeId,
                type: 'TICKET_UPDATED',
                title: `工单 ${prevTicket.ticketNumber} 的告警恢复后再次触发`,
                message: alertData.title,
                priority: 'HIGH',
                entityType: 'TICKET',
                entityId: prevTicket.id,
                entityNumber: prevTicket.ticketNumber,
                actionUrl: `/tickets/${prevTicket.id}`,
                channels: ['IN_APP'],
              },
            })
            .then(() => eventBus.emit(tenantId, { type: 'NOTIFICATION', payload: { ticketId: prevTicket.id } }))
            .catch((err: Error) => logger.error({ err: err.message, ticketId: prevTicket.id }, '[Webhook] 复发通知负责人失败'))
        }
        eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId: prevTicket.id } })
        afterAlertLinked(tenantId, prevTicket.id, alert.id)
        await markSuccess(webhookConfig?.id)
        logger.info(`[Webhook] ${provider} → 告警 ${alert.alertId} 恢复后再次触发，并回工单 ${prevTicket.ticketNumber}`)
        return c.json({
          success: true,
          data: { alertId: alert.id, recurred: true, ticketId: prevTicket.id, ticketNumber: prevTicket.ticketNumber },
        }, 201)
      }
    }

    // —— 攻击链：更紧急的告警另建单（保留独立 SLA / 通知），但与同实体还开着的前序工单互相关联 ——
    // why：爆破 → 提权 → 外传会因严重度递增拆成几张单，分析员原先得自己去串。复发关联过的前序单
    // 不再重复挂。关联放进下面的建单事务：新单是事务里刚建的，关联与时间线不会被告警重投重复写
    // 泛化实体（root、localhost、公共 DNS…）在不相干的告警里都会出现，按它串会把无关工单连成「攻击链」
    const chainTargets =
      corr && !isGenericEntity(corr.key)
        ? await findChainPredecessors(tenantId, siblingTicketIds, priority, prevTicket?.id)
        : []
    const chainEntity = corr ? `${corr.field}=${corr.key}`.slice(0, 200) : ''

    const ticketNumber = await generateTicketNumber(tenantId)

    // 建单、回写告警的 ticketId、复发关联放进同一个事务：原先建单失败会留下一条 ticketId 为空
    // 的告警，而它占着活跃指纹，之后同指纹的上报全被去重吞掉、再也不建单。现在要么全成，要么
    // 只剩告警本身（下次触发由 mergeOccurrence 补建）。回写带 ticketId: null 条件：
    // 两个并发上报同时给同一条孤儿补建时，只有一个能认领，另一个回滚
    let ticket
    try {
      ticket = await prisma.$transaction(async (tx) => {
        const t = await tx.ticket.create({
          data: {
            tenantId,
            ticketNumber,
            title: `[${provider}] ${alertData.title}`,
            description: buildTicketDescription(alertData),
            priority,
            source: 'SIEM',
            status: 'NEW',
            category: alertData.category || provider,
            tags: alertData.tags,
            relatedAlertIds: [alert.id],
            alertFingerprint: alertData.fingerprint,
            currentLevel: 'L1',
            timeline: {
              create: [
                {
                  action: 'CREATED',
                  description:
                    tr(
                      `告警自动创建工单 (来源: ${provider})`,
                      `Ticket created automatically from an alert (source: ${provider})`
                    ),
                  metadata: {
                    alertId: alert.id,
                    sourcePlatform: provider,
                    severity: alertData.severity,
                  } as any,
                },
                ...(prevTicket
                  ? [{
                      action: 'RELATION_ADDED',
                      description: tr(
                        `同一告警再次触发，前序工单 ${prevTicket.ticketNumber}`,
                        `The same alert fired again; previous ticket ${prevTicket.ticketNumber}`
                      ),
                      isAutomatic: true,
                      metadata: { recurrence: true, alertId: alert.id, previousTicketId: prevTicket.id } as any,
                    }]
                  : []),
              ],
            },
          },
        })

        const claimed = await tx.alert.updateMany({
          where: { id: alert.id, tenantId, ticketId: null },
          data: { ticketId: t.id, ticketNumber: t.ticketNumber, ...NOT_SUPPRESSED },
        })
        if (claimed.count === 0) throw new AlertAlreadyLinkedError()

        if (prevTicket) {
          await tx.ticketRelation.createMany({
            data: [
              { sourceTicketId: t.id, targetTicketId: prevTicket.id, relationType: 'RELATES_TO' },
              { sourceTicketId: prevTicket.id, targetTicketId: t.id, relationType: 'RELATES_TO' },
            ],
            skipDuplicates: true,
          })
          await tx.ticketTimeline.create({
            data: {
              ticketId: prevTicket.id,
              action: 'RELATION_ADDED',
              description: tr(`同一告警再次触发，已新建工单 ${t.ticketNumber}`, `The same alert fired again; created ticket ${t.ticketNumber}`),
              isAutomatic: true,
              metadata: { recurrence: true, alertId: alert.id, nextTicketId: t.id } as any,
            },
          })
        }

        if (chainTargets.length > 0 && corr) {
          // RELATES_TO 双向：攻击链各阶段是同一事件的不同侧面，没有父子从属（PARENT_OF 在产品里表达拆分子任务）
          await tx.ticketRelation.createMany({
            data: chainTargets.flatMap((p) => [
              { sourceTicketId: t.id, targetTicketId: p.id, relationType: 'RELATES_TO' as const },
              { sourceTicketId: p.id, targetTicketId: t.id, relationType: 'RELATES_TO' as const },
            ]),
            skipDuplicates: true,
          })
          const chainMeta = { attackChain: true, alertId: alert.id, correlationField: corr.field, correlationKey: corr.key }
          await tx.ticketTimeline.createMany({
            data: [
              {
                ticketId: t.id,
                action: 'RELATION_ADDED',
                description: tr(
                  `因同一实体 ${chainEntity} 的更高严重度告警自动关联 ${chainTargets.map((p) => p.ticketNumber).join('、')}`,
                  `Linked automatically to ${chainTargets.map((p) => p.ticketNumber).join(', ')} after a more severe alert on the same entity ${chainEntity}`
                ),
                isAutomatic: true,
                metadata: {
                  ...chainMeta,
                  relatedTicketIds: chainTargets.map((p) => p.id),
                  relatedTicketNumbers: chainTargets.map((p) => p.ticketNumber),
                },
              },
              ...chainTargets.map((p) => ({
                ticketId: p.id,
                action: 'RELATION_ADDED',
                description: tr(
                  `因同一实体 ${chainEntity} 的更高严重度告警自动关联 ${t.ticketNumber}`,
                  `Linked automatically to ${t.ticketNumber} after a more severe alert on the same entity ${chainEntity}`
                ),
                isAutomatic: true,
                metadata: { ...chainMeta, relatedTicketIds: [t.id], relatedTicketNumbers: [t.ticketNumber] },
              })),
            ],
          })
        }
        return t
      })
    } catch (err) {
      if (!(err instanceof AlertAlreadyLinkedError)) throw err
      // 并发补建输给了另一个请求：这次上报已计入计数，回它建好的那张单
      const linked = await prisma.alert.findFirst({
        where: { id: alert.id, tenantId },
        select: { ticketId: true, ticketNumber: true },
      })
      await markSuccess(webhookConfig?.id)
      return c.json({
        success: true,
        data: { id: alert.id, deduplicated: true, ticketId: linked?.ticketId ?? null, ticketNumber: linked?.ticketNumber ?? null },
      })
    }

    enqueueAutomation({
      tenantId,
      trigger: 'TICKET_CREATED',
      entityType: 'TICKET',
      entityId: ticket.id,
      facts: buildTicketFacts(ticket),
      depth: 0,
    })

    // 前序工单多了一条关联与时间线，打开着的详情页要刷新
    for (const p of chainTargets) eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId: p.id } })

    // 异步挂载 SLA
    await slaAttachQueue.add('attach', { ticketId: ticket.id, tenantId })

    // AI 分诊 + 自动分派：告警是主路径，原始日志正是最值得分诊的自由文本
    await afterTicketCreated(ticket.id, tenantId)

    // 触发通知
    triggerNotification('TICKET_CREATED', {
      id: ticket.id,
      tenantId,
      ticketNumber: ticket.ticketNumber,
      title: ticket.title,
      priority: ticket.priority,
      status: ticket.status,
      description: ticket.description,
      assigneeId: null,
      assigneeName: null,
      createdById: null,
    })

    await markSuccess(webhookConfig?.id)

    logger.info(
      `[Webhook] ${provider} → 告警 ${alert.alertId} → 工单 ${ticketNumber} (${priority})` +
        (prevTicket ? `，复发自 ${prevTicket.ticketNumber}` : '') +
        (chainTargets.length ? `，攻击链关联 ${chainTargets.map((p) => p.ticketNumber).join(',')}` : '')
    )

    return c.json({
      success: true,
      data: {
        alertId: alert.id,
        ticketId: ticket.id,
        ticketNumber: ticket.ticketNumber,
        priority,
        ...(prevTicket ? { previousTicketNumber: prevTicket.ticketNumber } : {}),
        ...(chainTargets.length ? { chainLinkedTicketNumbers: chainTargets.map((p) => p.ticketNumber) } : {}),
      },
    }, 201)
  }

  if (alertData.fingerprint) {
    const existing = await findActiveAlert(tenantId, alertData.fingerprint)
    if (existing) {
      const merged = await mergeOccurrence(existing)
      if (merged) return merged
    }
  }

  // —— 压制判定：维护窗口 / 静默 / 建单阈值。命中的照常入库，只是不建单 ——
  // 判定失败（读库出错、规则坏了）一律放行建单，见 alert-suppression.ts 的红线说明
  const now = new Date()
  const ctx = await loadSuppressionContext(tenantId, now)
  const recent = appendOccurrence([], now, ctx?.policy ?? null)
  const decision = decideOrAllow(ctx, facts, recent, now)

  // —— 创建告警 ——
  let alert: Alert
  try {
    alert = await prisma.alert.create({
      data: {
        recentOccurrences: recent,
        ...(decision ? suppressionData(decision, now) : {}),
        tenantId,
        alertId: alertData.alertId,
        externalAlertId: alertData.externalAlertId,
        sourcePlatform: toSourcePlatform(provider),
        title: alertData.title,
        description: alertData.description,
        severity: alertData.severity as any,
        fingerprint: alertData.fingerprint,
        rawPayload: payload,
        ...(aiInsight ? { aiInsight: aiInsight as object } : {}),
        siemRefs: alertData.siemRef ? [alertData.siemRef] : [],
        sourceIps: alertData.sourceIps,
        destIps: alertData.destIps,
        usernames: alertData.usernames,
        hostnames: alertData.hostnames,
        ruleName: alertData.ruleName,
        mitreTactics: alertData.mitreTactics,
        mitreTechniques: alertData.mitreTechniques,
        tags: alertData.tags,
        category: alertData.category,
        alertTime: alertData.alertTime,
        receivedAt: new Date(),
        webhookId: webhookConfig?.id ?? null,
        ingestKeyId,
      },
    })
  } catch (err: any) {
    if (err?.code !== 'P2002') throw err
    const target = uniqueTarget(err)
    const idCollision = target.includes('alertId') || target.includes('externalAlertId')

    // 撞 Alert_active_fingerprint_key：另一条并发请求刚建好同指纹的活跃告警，合并计数即可，
    // 客户端重试也安全。target 认不出时（驱动没给）也先按这条试
    if (!idCollision && alertData.fingerprint) {
      const winner = await findActiveAlert(tenantId, alertData.fingerprint)
      // winner 为 null 或挂着已结案工单（刚被补上连带处置）：极少见的竞态，抛 500 让客户端重试走新建
      const merged = winner ? await mergeOccurrence(winner) : null
      if (merged) return merged
    }

    // 同一条告警重投（Splunk 告警动作重试、插件补发同一行）：alertId / externalAlertId 由
    // sid + 行内容哈希算出，重投必然相同。原先一律当指纹并发处理，旧告警已处置时找不到活跃的
    // 同指纹告警就原样抛成 500，对方无限重试。幂等：回 200 + 原告警与工单，不计次数
    if (!target.includes('fingerprint')) {
      const dup = await prisma.alert.findFirst({
        where: {
          tenantId,
          OR: [
            { alertId: alertData.alertId },
            { externalAlertId: alertData.externalAlertId, sourcePlatform: toSourcePlatform(provider) },
          ],
        },
      })
      if (dup) {
        await markSuccess(webhookConfig?.id)
        return c.json({
          success: true,
          data: {
            id: dup.id,
            duplicate: true,
            occurrenceCount: dup.occurrenceCount,
            ticketId: dup.ticketId,
            ticketNumber: dup.ticketNumber,
          },
        })
      }
    }
    throw err
  }

  // 自动化规则：告警接收触发。放在建单/归并之前 —— 规则可能只想对告警本身
  // 发通知，不该被后面的归并分支决定跑不跑。
  // 维护窗口 / 静默命中的不跑：这类规则多半是发通知，「别打扰」就是连通知也不发；
  // 阈值类（INFO、未到计数）照跑，规则自己可以按严重度过滤
  if (!isQuietSuppression(decision?.reason)) enqueueAutomation({
    tenantId,
    trigger: 'ALERT_RECEIVED',
    entityType: 'ALERT',
    entityId: alert.id,
    facts: {
      id: alert.id,
      alertId: alert.alertId,
      title: alert.title,
      severity: alert.severity,
      sourcePlatform: alert.sourcePlatform,
      category: alert.category,
      ruleName: alert.ruleName,
      tags: alert.tags,
      hostnames: alert.hostnames,
      sourceIps: alert.sourceIps,
      usernames: alert.usernames,
      mitreTactics: alert.mitreTactics,
      mitreTechniques: alert.mitreTechniques,
    },
    depth: 0,
  })

  if (decision) {
    // 压制：不建单、不通知、不进 AI 研判 / 调查 / 处置（这些都挂在建单之后）
    await markSuccess(webhookConfig?.id)
    logger.info(`[Webhook] ${provider} → 告警 ${alert.alertId} 被压制（${decision.reason}: ${decision.ruleName}），不建单`)
    return c.json({
      success: true,
      data: {
        alertId: alert.id,
        ticketId: null,
        suppressed: true,
        suppressReason: decision.reason,
        suppressRuleName: decision.ruleName,
      },
    }, 201)
  }

  return linkOrCreateTicket(alert)
})

// ================================================================
// 挂载路由
// ================================================================

// webhook 路由先注册（API Key 认证，不经过 Session auth）
alertRoutes.route('/webhook', webhookRoutes)
alertRoutes.route('/', authedRoutes)

// ================================================================
// 工具函数
// ================================================================


/**
 * 去重时把这次上报的 Splunk 引用追加到已有告警的 siemRefs（见 alert-normalize.ts SiemRef）。
 *
 * why 一条 SQL 原子追加：告警风暴时同指纹的上报是并发的，读-改-写会互相覆盖丢掉引用 ——
 * 丢一条就是一个永远没人认领、回写的 notable。同一条引用重投不重复追加（@> 判包含，
 * 比对键不含时间）；超过 MAX_SIEM_REFS 只留最近的。
 * 加列之前建的告警 siemRefs 为空：先补上从 externalAlertId / 旧 rawPayload 还原出的引用再追加。
 *
 * 真追加了、且传了 ticketId（告警挂着工单）时，同一个事务里把工单 updatedAt 刷新到现在。
 * why：开放接口 GET /api/open/tickets 按工单 updatedAt 增量拉取，告警的 eventIds 跟着工单返回。
 * 这条路径只改 Alert 表，工单行不动 —— 不刷新的话 Splunk 拉不到新 event_id，工单结案时这条 notable
 * 就落下没关。why 同一个事务：引用写进去了、刷新却失败，这个 event_id 就永久错过增量窗口。
 * 重投同一条引用（@> 已包含）时不刷新。只写 updatedAt（应用时钟，与 Prisma @updatedAt 同源），没有副作用。
 *
 * 加锁顺序必须是「先 Ticket 后 Alert」：结案（ticket-lifecycle.ts changeTicketStatus：先改工单状态、
 * 再连带处置名下活跃告警）与软删（routes/tickets.ts DELETE：先软删工单、再解除告警指向）都在一个事务里
 * 先锁工单行再锁告警行。这里要是先改 Alert 再碰 Ticket，与它们并发时两边各持一把、互等对方 —— 死锁，
 * 被 PG 选为牺牲方的一侧回滚；轮到这边回滚，这次触发的 notable 引用就丢了（联调审查在真库上复现过）。
 * 所以先用 FOR NO KEY UPDATE 把工单行锁住（与 UPDATE 非键列同级，不挡外键检查），再追加、再刷新。
 *
 * 事务失败时退一步只追加引用（见 catch 里的说明）。
 * 返回是否真追加了（重投同一条引用、写失败都是 false）。导出给真库测试用。
 */
export async function appendSiemRef(
  tenantId: string,
  alert: { id: string; externalAlertId: string; rawPayload: unknown; alertTime: Date },
  ref: SiemRef | null,
  ticketId: string | null
): Promise<boolean> {
  if (!ref) return false
  const seed = JSON.stringify(legacySiemRefs(alert))
  const add = JSON.stringify([ref])
  const probe = JSON.stringify([siemRefKey(ref)])
  // 追加本身（判重、截到 MAX_SIEM_REFS）：事务里与兜底各用一次
  const appendRefs = (db: Pick<Prisma.TransactionClient, '$executeRaw'>) => db.$executeRaw`
    UPDATE "Alert" SET "siemRefs" = (
      SELECT COALESCE(jsonb_agg(s.e ORDER BY s.i), '[]'::jsonb) FROM (
        SELECT t.e, t.i FROM jsonb_array_elements(
          (CASE WHEN jsonb_array_length("siemRefs") = 0 THEN ${seed}::jsonb ELSE "siemRefs" END) || ${add}::jsonb
        ) WITH ORDINALITY AS t(e, i)
        ORDER BY t.i DESC LIMIT ${MAX_SIEM_REFS}
      ) s
    )
    WHERE id = ${alert.id} AND "tenantId" = ${tenantId} AND NOT ("siemRefs" @> ${probe}::jsonb)`
  try {
    return await prisma.$transaction(async (tx) => {
      if (ticketId) {
        await tx.$queryRaw`SELECT id FROM "Ticket" WHERE id = ${ticketId} AND "tenantId" = ${tenantId} FOR NO KEY UPDATE`
      }
      const n = await appendRefs(tx)
      if (n > 0 && ticketId) {
        await tx.ticket.updateMany({ where: { id: ticketId, tenantId }, data: { updatedAt: new Date() } })
      }
      return n > 0
    })
  } catch (err) {
    /*
     * 事务失败（等工单锁超时 P2028、连接池等待超时、死锁等）时退一步：单独自动提交一次「只追加引用」。
     * why：引用是这次触发的 notable 唯一的落脚点 —— 丢了就永远没人认领、回写、关闭，而工单 updatedAt
     * 没刷新的代价只是这张单晚一轮才被增量拉到（下次任何变化都会带上这条 eventId）。两者轻重不对等，
     * 所以宁可先保引用。兜底不锁工单、不刷新工单，只碰 Alert 一行，不会与「先 Ticket 后 Alert」的路径互锁。
     */
    logger.warn({ err: (err as Error).message, alertId: alert.id }, '[Webhook] 记录 Splunk 引用的事务失败，改为只追加引用')
    try {
      return (await appendRefs(prisma)) > 0
    } catch (fallbackErr) {
      // 兜底也失败只记日志：计数已经 +1，这里抛 500 会让 SIEM 重投、把同一次触发再计一遍
      logger.error({ err: (fallbackErr as Error).message, alertId: alert.id }, '[Webhook] 记录 Splunk 引用失败')
      return false
    }
  }
}

/** 同租户同指纹的那条活跃告警（Alert_active_fingerprint_key 保证至多一条） */
function findActiveAlert(tenantId: string, fingerprint: string): Promise<Alert | null> {
  return prisma.alert.findFirst({
    where: { tenantId, fingerprint, status: { in: [...ACTIVE_ALERT_STATUSES] } },
  })
}

/**
 * 告警挂上工单时一并清掉压制标记（与认领同一条 UPDATE）。
 * why 不只靠判定放行时清：并发上报里拿着旧计数的那次「还在压」可能晚一步写回压制标记，
 * 落在已挂工单的告警上就成了「有工单却显示被压制」（真库并发复现过）。挂单这一步清，一定是最后写的
 */
const NOT_SUPPRESSED = suppressionData(null, new Date())

/** 建单事务里认领告警时发现它已被并发请求挂到别的工单上：回滚本次建单 */
class AlertAlreadyLinkedError extends Error {}

/**
 * P2002 撞的是哪个唯一约束，归一成字段名 / 索引名的词列表。
 * Prisma 对 @@unique 给字段数组；对 migration 里手写的部分唯一索引（Alert_active_fingerprint_key）
 * 可能只给索引名字符串。索引名按下划线拆开，两种形态都能按字段名判断。
 */
function uniqueTarget(err: any): string[] {
  const t = err?.meta?.target
  const list: string[] = Array.isArray(t) ? t.map(String) : typeof t === 'string' ? [t] : []
  return list.flatMap((x) => [x, ...x.split('_')])
}

/**
 * 告警重新打开撞上同指纹的活跃告警（部分唯一索引）→ 409。
 * why：旧告警处置后同指纹再次触发，已经另建了一条活跃告警（及新工单）；再把旧的翻回
 * 活跃就是两条活跃告警，数据库拒绝。原先这里漏成 500，分析员看不出原因。
 */
function rethrowReopenConflict(err: any): never {
  if (err?.code === 'P2002' && uniqueTarget(err).includes('fingerprint')) {
    throw new HTTPException(409, { message: '同一指纹已有活跃告警（再次触发后新建），不能重新打开这条' })
  }
  throw err
}

/** 告警关联时间窗（毫秒）。可由 ALERT_CORRELATION_WINDOW_MINUTES 覆盖，默认 15 分钟 */
function correlationWindowMs(): number {
  const min = Number(process.env.ALERT_CORRELATION_WINDOW_MINUTES)
  return (Number.isFinite(min) && min > 0 ? min : 15) * 60_000
}

/** 同实体告警最多看多少条：风暴里同一个 IP 可能有上千条，只看最近的（归并只要第一条，攻击链取前序工单） */
const CHAIN_SCAN_ALERTS = 200

/**
 * 同一实体在关联时间窗内、仍未结案、比新单不紧急的旧单（攻击链的前序阶段），按新近排序、已截断到上限。
 * siblingTicketIds 来自本租户的同实体告警（新近在前）；工单这一段再按 tenantId 查一次，跨租户同 IP 不会被串起来。
 */
async function findChainPredecessors(
  tenantId: string,
  siblingTicketIds: string[],
  priority: string,
  excludeTicketId: string | undefined
): Promise<ChainCandidate[]> {
  const order = [...new Set(siblingTicketIds)].filter((id) => id !== excludeTicketId)
  if (order.length === 0) return []

  const tickets = await prisma.ticket.findMany({
    where: { id: { in: order }, tenantId, isDeleted: false, status: { notIn: [...TERMINAL_STATUSES] } },
    select: { id: true, ticketNumber: true, priority: true },
  })
  if (tickets.length === 0) return []
  const counts = await prisma.ticketRelation.groupBy({
    by: ['sourceTicketId'],
    where: { sourceTicketId: { in: tickets.map((t) => t.id) }, relationType: 'RELATES_TO' },
    _count: { _all: true },
  })
  const countOf = new Map(counts.map((r) => [r.sourceTicketId, r._count._all]))
  const rank = new Map(order.map((id, i) => [id, i]))
  const candidates = tickets
    .map((t) => ({ ...t, relationCount: countOf.get(t.id) ?? 0 }))
    .sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0))
  return selectChainLinks(priority, candidates)
}


// 成功 / 失败计数只属于旧 WebhookConfig；ApiKey 路径没有这行记录，直接跳过
async function markSuccess(configId: string | undefined) {
  if (!configId) return
  // tenant-safe: caller has already validated configId belongs to the tenant
  // via findFirst({ where: { id, tenantId } }); we update counters by PK only.
  await prisma.webhookConfig.update({
    where: { id: configId },
    data: {
      successCount: { increment: 1 },
      lastSuccessAt: new Date(),
    },
  }).catch(() => {})
}

async function markFailure(configId: string | undefined, error: string) {
  if (!configId) return
  // tenant-safe: caller has already validated configId belongs to the tenant
  // via findFirst({ where: { id, tenantId } }); we update counters by PK only.
  await prisma.webhookConfig.update({
    where: { id: configId },
    data: {
      failureCount: { increment: 1 },
      lastFailureAt: new Date(),
      lastError: error,
    },
  }).catch(() => {})
}
