// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Worker } from 'bullmq'
import { trackWorker } from '../lib/shutdown'
import { logger } from '../lib/logger'
import { getRedisConnection } from '../lib/redis'
import { retentionQueue } from '../lib/queue'
import { prisma } from '../lib/prisma'
import {
  RETENTION_POLICIES,
  resolveRetentionDays,
  retentionCutoff,
  type RetentionTable,
} from '../lib/retention'
import { runAuditBackfill } from '../services/audit-chain'
import { runAuditDaily } from '../services/audit-daily'

const connection = getRedisConnection()

// 各表的删除动作 —— 显式绑定 Prisma delegate,不用动态字符串索引(更稳、类型安全)。
// ponytail: 单条 deleteMany 一把删。首轮在历史积压大表上可能较重;
// 若成为问题再改成带 LIMIT 的分批循环(createdAt 已有索引,增量删很轻)。
// AuditLog 不在这里：它是只追加的哈希链，必须按租户先写锚点再截链头（见 services/audit-daily.ts）。
const DELETERS: Record<Exclude<RetentionTable, 'auditLog'>, (cutoff: Date) => Promise<{ count: number }>> = {
  aiAudit: (cutoff) => prisma.aIAudit.deleteMany({ where: { createdAt: { lt: cutoff } } }),
  mcpQuery: (cutoff) => prisma.mcpQuery.deleteMany({ where: { createdAt: { lt: cutoff } } }),
  ruleExecutionLog: (cutoff) =>
    prisma.ruleExecutionLog.deleteMany({ where: { createdAt: { lt: cutoff } } }),
  notification: (cutoff) => prisma.notification.deleteMany({ where: { createdAt: { lt: cutoff } } }),
}

const retentionWorker = trackWorker(new Worker(
  'retention',
  async () => {
    const now = new Date()
    const summary: Record<string, number | 'skipped'> = {}

    for (const key of Object.keys(RETENTION_POLICIES) as RetentionTable[]) {
      const policy = RETENTION_POLICIES[key]

      if (key === 'auditLog') {
        try {
          // 审计日志是只追加的哈希链，按租户先校验再写锚点截链头（services/audit-daily.ts）
          summary[policy.label] = await runAuditDaily(now)
        } catch (err) {
          logger.error({ err: (err as Error).message }, '[Retention] AuditLog 清理失败')
          summary[policy.label] = -1
        }
        continue
      }

      const days = resolveRetentionDays(policy)
      const cutoff = retentionCutoff(days, now)

      if (!cutoff) {
        summary[policy.label] = 'skipped' // 保留天数 <= 0,永久保留
        continue
      }

      try {
        const { count } = await DELETERS[key](cutoff)
        summary[policy.label] = count
        if (count > 0) {
          logger.info(
            `[Retention] ${policy.label}: 删除 ${count} 条(早于 ${cutoff.toISOString()}, 保留 ${days} 天)`
          )
        }
      } catch (err) {
        // 单表失败不阻断其他表清理
        logger.error({ err: (err as Error).message }, '[Retention] ${policy.label} 清理失败')
        summary[policy.label] = -1
      }
    }

    logger.info({ err: JSON.stringify(summary) }, '[Retention] 清理完成')
    return summary
  },
  { connection, concurrency: 1 }
))

retentionWorker.on('failed', (job, err) => {
  logger.error({ err: err.message }, '[Retention] 任务 ${job?.id} 失败')
})

/**
 * 启动数据保留 Worker,并注册每日一次的清理任务。
 */
export async function startRetentionWorker() {
  // 每 24 小时执行一次
  await retentionQueue.upsertJobScheduler(
    'retention-daily',
    { every: 24 * 60 * 60 * 1000 },
    { name: 'retention-daily' }
  )

  logger.info('[Retention] Worker 已启动，清理间隔: 24h')

  // 迁移 20261023000010 之前的存量审计在后台分批入链（不阻塞启动；多实例由库内锁互斥）
  void runAuditBackfill()
    .then((r) => {
      if (r.rows > 0 || r.pending > 0) logger.info(r, '[AuditChain] 存量回填本轮结束')
    })
    .catch((err) => logger.error({ err: (err as Error)?.message }, '[AuditChain] 存量回填失败，将在每日任务中重试'))
}
