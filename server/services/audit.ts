// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { prisma } from '../lib/prisma'
import { type AuditType } from '../domain/enums'
import { logger } from '../lib/logger'
import { isDemoMode } from '../lib/demo'
import type { AuditSeverity } from '@prisma/client'

export interface AuditEntry {
  tenantId: string
  userId?: string
  userName?: string
  /** 固定集合，见 domain/enums.ts AUDIT_TYPES */
  type: AuditType
  action: string
  description?: string
  /**
   * 直接复用 Prisma 生成的枚举，不再手写字面量联合。
   *
   * why:此前这里写的是 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL'，而 DB 侧的
   * AuditSeverity 只有 {INFO, WARNING, CRITICAL} —— 没有 ERROR。writeAuditLog 是
   * fire-and-forget、失败只 console.error，所以任何传 'ERROR' 的调用都会**静默丢掉
   * 那条审计记录**。SOC 产品丢审计等于合规缺口。绑定到生成的枚举后，枚举一改
   * 类型检查就会指出所有需要跟着改的调用点。
   */
  severity?: AuditSeverity
  resourceType?: string
  resourceId?: string
  resourceName?: string
  before?: unknown
  after?: unknown
  ipAddress?: string
  userAgent?: string
  method?: string
  path?: string
  success?: boolean
  errorMessage?: string
  metadata?: Record<string, unknown>
}

/**
 * 哈希链字段（seq / prevHash / hash）不在这里算：由数据库 BEFORE INSERT 触发器在
 * 本租户的 advisory lock 下计算（迁移 20261023000010_audit_hash_chain_triggers）。调用方照旧
 * 只传业务字段，签名不变。
 */
/**
 * 去掉字符串里的 NUL（\u0000），JSON 递归处理（键和值都管）。
 *
 * why：Postgres 的 text 与 jsonb 都不接受 \u0000，带 NUL 的字段会让整条审计 INSERT 失败。
 * 审计内容常常直接来自请求（查询参数、告警标题、User-Agent），攻击者塞一个 %00 就能让
 * 自己的操作「不留痕」。宁可丢掉这一个字符，也要把记录写进去。
 */
export function stripNul<T>(value: T): T {
  if (typeof value === 'string') return (value.includes('\u0000') ? value.split('\u0000').join('') : value) as T
  if (Array.isArray(value)) return value.map(stripNul) as T
  if (value && typeof value === 'object') {
    // Date、Prisma Decimal 等带 toJSON 的对象按其 JSON 形态处理（与写库时的序列化一致）
    const toJSON = (value as { toJSON?: () => unknown }).toJSON
    if (typeof toJSON === 'function') return stripNul(toJSON.call(value)) as T
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [stripNul(k), stripNul(v)])
    ) as T
  }
  return value
}

function toCreateData(raw: AuditEntry) {
  const entry = stripNul(raw)
  return {
    tenantId: entry.tenantId,
    userId: entry.userId,
    userName: entry.userName,
    type: entry.type,
    action: entry.action,
    description: entry.description,
    severity: entry.severity || 'INFO',
    resourceType: entry.resourceType,
    resourceId: entry.resourceId,
    resourceName: entry.resourceName,
    before: entry.before as any,
    after: entry.after as any,
    // 演示账号由所有访客共用，记下来的来源会被其他访客在审计日志里看到
    ipAddress: isDemoMode() ? undefined : entry.ipAddress,
    userAgent: isDemoMode() ? undefined : entry.userAgent,
    method: entry.method,
    path: entry.path,
    success: entry.success ?? true,
    errorMessage: entry.errorMessage,
    metadata: (entry.metadata || {}) as any,
  }
}

async function insertAudit(entry: AuditEntry): Promise<void> {
  try {
    await prisma.auditLog.create({ data: toCreateData(entry) })
  } catch (err) {
    // userId 指向不存在的用户（外键 P2003）：去掉 userId 再写一次，原值放进 metadata。
    // why：操作者 id 对不上不该让整条审计丢掉 —— 尤其导出类动作是「先审计、写不进就不导出」
    if (entry.userId && (err as { code?: string })?.code === 'P2003') {
      await prisma.auditLog.create({
        data: toCreateData({ ...entry, userId: undefined, metadata: { ...(entry.metadata ?? {}), unresolvedUserId: entry.userId } }),
      })
      return
    }
    throw err
  }
}

/** CRITICAL 写失败后的一次重试间隔：足够跨过一次连接池抖动，又不至于让调用方久等 */
const CRITICAL_RETRY_MS = 500

/**
 * 写入审计日志（fire-and-forget，不阻塞主流程）。
 *
 * 失败策略：
 *  - INFO / WARNING：记 error 日志，不影响业务。
 *  - CRITICAL：重试一次；仍失败则打 fatal 级别日志（带 auditWriteFailed 标记，便于日志告警
 *    规则直接匹配）。why 不静默：CRITICAL 动作（角色变更、审计保留期修改、链校验失败…）
 *    恰恰是合规检查最先要看的，丢一条就是一处无法解释的空白，必须让运维看得见。
 *
 * 返回值（可忽略）：是否写入成功。老调用点不 await，签名兼容。
 */
export function writeAuditLog(entry: AuditEntry): Promise<boolean> {
  return insertAudit(entry).then(
    () => true,
    async (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err)
      if (entry.severity !== 'CRITICAL') {
        logger.error({ err: message, type: entry.type, tenantId: entry.tenantId }, '[Audit] 写入失败')
        return false
      }
      await new Promise((r) => setTimeout(r, CRITICAL_RETRY_MS))
      try {
        await insertAudit(entry)
        return true
      } catch (retryErr) {
        logger.fatal(
          {
            auditWriteFailed: true,
            err: retryErr instanceof Error ? retryErr.message : String(retryErr),
            tenantId: entry.tenantId,
            type: entry.type,
            action: entry.action,
            userId: entry.userId,
            resourceType: entry.resourceType,
            resourceId: entry.resourceId,
          },
          '[Audit][CRITICAL] 关键审计写入失败（已重试）'
        )
        return false
      }
    }
  )
}

/**
 * 必须先落审计、再执行的动作用这个（审计导出、修改保留期）：写失败直接抛错，
 * 由调用方中止动作。PCI DSS 10.2.1 要求这类动作「必有记录」，宁可做不成也不能做了没记。
 */
export async function writeAuditLogStrict(entry: AuditEntry): Promise<void> {
  try {
    await insertAudit(entry)
  } catch (err) {
    logger.fatal(
      { auditWriteFailed: true, err: err instanceof Error ? err.message : String(err), tenantId: entry.tenantId, type: entry.type, action: entry.action },
      '[Audit][CRITICAL] 审计写入失败，动作已中止'
    )
    throw err
  }
}

