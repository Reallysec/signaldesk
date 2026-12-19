// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Worker } from 'bullmq'
import { trackWorker } from '../lib/shutdown'
import { logger } from '../lib/logger'
import { prisma } from '../lib/prisma'
import { getRedisConnection } from '../lib/redis'
import { runRecurring, syncRecurringScheduler } from '../services/recurring-ticket'

const connection = getRedisConnection()

const worker = trackWorker(new Worker(
  'recurring-ticket',
  async (job) => {
    const { recurringId, tenantId } = job.data as { recurringId: string; tenantId: string }
    const ticketId = await runRecurring(recurringId, tenantId)
    return { ticketId }
  },
  // 并发 1：同一实例上几条规则撞在整点也只是排队几秒，而建单链路里
  // generateTicketNumber 是按租户取号的，串行跑省掉一整类竞争
  { connection, concurrency: 1 }
))

worker.on('failed', (job, err) => {
  logger.error({ err: err.message }, `[Recurring] 任务 ${job?.id} 失败`)
})

export async function startRecurringTicketWorker() {
  // 进程重启后把库里的规则重新推给 BullMQ —— 排期存在 Redis 里，
  // Redis 被清空过就会全丢，靠这一步兜住（与 report.worker 同一处理）
  const rules = await prisma.recurringTicket.findMany({ where: { enabled: true } })
  for (const r of rules) {
    await syncRecurringScheduler(r).catch((err) =>
      logger.error({ err: err.message }, `[Recurring] 规则 ${r.id} 排期同步失败`)
    )
  }

  logger.info(`[Recurring] Worker 已启动，周期规则 ${rules.length} 条`)
}
