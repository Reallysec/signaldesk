// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 审计日志的每日任务：存量回填续跑与停滞告警 → 保留期决定 → 逐租户增量链校验
 * → 链尾外送 → 按锚点清理过期记录。
 *
 * 从 retention worker 里拆出来：worker 模块一加载就连 Redis 建 BullMQ Worker，
 * 逻辑放在这里才能在真库测试里直接调用。
 */
import { logger } from '../lib/logger'
import { prisma } from '../lib/prisma'
import { RETENTION_POLICIES, resolveRetentionDays, retentionCutoff } from '../lib/retention'
import { AUDIT_RETENTION_HARD_FLOOR_DAYS, resolveAuditRetentionDays } from '../lib/audit-chain'
import { writeAuditLog } from './audit'
import {
  checkBackfillStall,
  getEffectiveFloor,
  notifyAuditAdminsOnce,
  publicSchemaOpenForCreate,
  setRetentionFloor,
  getAuditRetentionSettings,
  getChainState,
  notifyChainBroken,
  purgeExpiredAuditLogs,
  runAuditBackfill,
  saveVerifyCheckpoint,
  updateAuditRetentionSettings,
  verifyAuditChain,
  type AuditRetentionSettings,
} from './audit-chain'

/** 增量校验之外，每隔这么久做一次从锚点起的全量校验 */
export const FULL_VERIFY_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000

/** 清理 cutoff 的时钟余量 */
const CUTOFF_MARGIN_MS = 60 * 60 * 1000

/** 本租户本轮的审计保留期（天，0 = 永久），GET /retention 与每日任务共用 */
export async function resolveTenantAuditRetention(
  tenantId: string
): Promise<{ days: number; settings: AuditRetentionSettings }> {
  const settings = await getAuditRetentionSettings(tenantId)
  const days = resolveAuditRetentionDays(settings.configured, resolveRetentionDays(RETENTION_POLICIES.auditLog))
  return { days, settings }
}

/**
 * 链尾外送：结构化日志带固定标记字段 auditChainHead=true，日志转发到 SIEM 后可按此字段
 * 建索引留存。why：库内的链挡不住拿到超级用户权限、把整条链重算一遍的人；只要库外留有
 * 每天的链尾 seq/hash，事后重算的链就对不上。
 */
function emitChainHead(tenantId: string, head: { seq: number; hash: string } | null, full: boolean, headSeq: number | null) {
  logger.info(
    { auditChainHead: true, tenantId, seq: head?.seq ?? null, hash: head?.hash ?? null, headSeq, fullVerify: full },
    '[AuditChain] 每日链尾'
  )
}

/** 保留期决定：本轮生效天数同步为库内清理下限，返回本轮生效天数 */
async function applyRetentionDecision(tenantId: string): Promise<number> {
  const retention = await resolveTenantAuditRetention(tenantId)
  // 本轮生效保留期同步为库内清理下限（owner-only，提高立即生效、降低 30 天后生效；值不变时库函数什么都不做）
  await setRetentionFloor(tenantId, retention.days <= 0 ? 0 : Math.max(retention.days, AUDIT_RETENTION_HARD_FLOOR_DAYS + 1), 'system')
  return retention.days
}

/** public schema 对 PUBLIC 开放 CREATE：每个租户只通知一次管理员（日志每天都打） */
async function warnPublicSchemaOnce(tenantId: string, now: Date): Promise<void> {
  const settings = await getAuditRetentionSettings(tenantId)
  if (settings.schemaWarnedAt) return
  await notifyAuditAdminsOnce(
    tenantId,
    '数据库权限建议',
    '数据库的 public schema 允许任何账号建对象。审计链本身不受影响，但建议由 DBA 执行 REVOKE CREATE ON SCHEMA public FROM PUBLIC 收紧权限。'
  )
  await updateAuditRetentionSettings(tenantId, { schemaWarnedAt: now.toISOString() })
}

export async function runAuditDaily(now: Date): Promise<number> {
  // 回填续跑：启动时已经在跑；这里兜底（进程曾重启、或多实例时另一实例中断）
  await runAuditBackfill().catch((err) => logger.error({ err: (err as Error)?.message }, '[AuditChain] 存量回填失败'))
  await checkBackfillStall(now).catch((err) => logger.error({ err: (err as Error)?.message }, '[AuditChain] 回填停滞检查失败'))

  const tenants = await prisma.tenant.findMany({ select: { id: true } })
  let total = 0
  const schemaOpen = await publicSchemaOpenForCreate().catch(() => false)
  if (schemaOpen) {
    logger.warn({ auditSchemaWarning: true }, '[AuditChain] public schema 对 PUBLIC 开放了 CREATE，建议执行 REVOKE CREATE ON SCHEMA public FROM PUBLIC')
  }

  for (const { id: tenantId } of tenants) {
    try {
      const days = await applyRetentionDecision(tenantId)
      if (schemaOpen) await warnPublicSchemaOnce(tenantId, now)

      const state = await getChainState(tenantId)
      if (state && state.backfillCompletedAt === null) {
        // 回填未完成：不校验存量段、不清理（存量段还没有可写锚点的位置）
        logger.info({ tenantId, done: state.legacyDone, total: state.legacyCount }, '[AuditChain] 存量回填未完成，跳过本轮校验与清理')
        continue
      }

      // 检查点缺失、全量校验到期、或上次全量时间在未来（被改过 / 时钟异常）都做全量
      const lastFull = state?.lastFullVerifyAt?.getTime() ?? null
      const wantFull =
        lastFull === null || lastFull > now.getTime() || now.getTime() - lastFull > FULL_VERIFY_INTERVAL_MS ||
        state?.checkpointSeq == null || !state.checkpointHash
      const verify = await verifyAuditChain(
        tenantId,
        wantFull ? {} : { startAt: { seq: state!.checkpointSeq!, hash: state!.checkpointHash! } }
      )
      // 检查点不可用时 verify 会自动退回全量
      const full = !verify.incremental

      if (verify.headSeq !== null) {
        void writeAuditLog({
          tenantId,
          type: 'AUDIT_VERIFY',
          action: verify.ok ? (full ? '每日审计链全量校验通过' : '每日审计链增量校验通过') : '每日审计链校验失败',
          severity: verify.ok ? 'INFO' : verify.status === 'CHANGED' ? 'WARNING' : 'CRITICAL',
          success: verify.ok,
          errorMessage: verify.break ? `${verify.break.reason} @ seq ${verify.break.seq}` : verify.ok ? undefined : verify.status,
          metadata: {
            scheduled: true,
            full,
            status: verify.status,
            checked: verify.checked,
            fromSeq: verify.fromSeq,
            toSeq: verify.toSeq,
            head: verify.verifiedHead,
            break: verify.break,
          },
        })
      }
      if (!verify.ok) {
        logger.error({ tenantId, status: verify.status, break: verify.break }, '[Retention] 审计链校验未通过，本轮跳过该租户的审计清理')
        await notifyChainBroken(verify)
        continue
      }
      if (verify.verifiedHead) await saveVerifyCheckpoint(tenantId, verify.verifiedHead, full)
      emitChainHead(tenantId, verify.verifiedHead, full, verify.headSeq)

      // 清理按「本轮保留期」与「库内生效下限」中更长的那个；下限为 0 表示永久保留
      const floor = await getEffectiveFloor(tenantId)
      if (floor === 0) continue
      const exact = retentionCutoff(days <= 0 ? 0 : Math.max(days, floor), now)
      if (!exact) continue
      // 多留 1 小时：库用自己的 now() 校验下限，应用与数据库之间的时钟偏差不该让清理被拒
      const cutoff = new Date(exact.getTime() - CUTOFF_MARGIN_MS)

      const result = await purgeExpiredAuditLogs(tenantId, cutoff)
      if (result.deleted > 0) {
        total += result.deleted
        logger.info(`[Retention] AuditLog(${tenantId}): 删除 ${result.deleted} 条, 锚点 seq ${result.anchorSeq}, 保留 ${days} 天`)
        void writeAuditLog({
          tenantId,
          type: 'AUDIT_RETENTION',
          action: `保留期清理：删除 ${result.deleted} 条超过 ${days} 天的审计记录`,
          severity: 'WARNING',
          metadata: { deleted: result.deleted, anchorSeq: result.anchorSeq, cutoff: cutoff.toISOString(), retentionDays: days },
        })
      }
    } catch (err) {
      // 单租户失败不阻断其他租户
      logger.error({ err: (err as Error).message, tenantId }, '[Retention] 审计日志清理失败')
    }
  }
  return total
}
