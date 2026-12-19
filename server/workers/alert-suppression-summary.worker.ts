// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Queue, Worker } from 'bullmq'
import { trackWorker } from '../lib/shutdown'
import { logger } from '../lib/logger'
import { getRedisConnection } from '../lib/redis'
import { sweepSuppressionSummaries } from '../services/alert-suppression-summary'

/**
 * 维护窗口 / 静默结束后的压制摘要（见 services/alert-suppression-summary.ts）。
 * 一条全局 scheduler 每 5 分钟巡检一次；多实例重复登记是幂等的（同一个 scheduler id）。
 */
const QUEUE = 'alert-suppression-summary'
const SCHEDULER_ID = 'alert-suppression-summary-sweep'
const INTERVAL_MS = 5 * 60_000

const connection = getRedisConnection()
const queue = new Queue(QUEUE, { connection, defaultJobOptions: { removeOnComplete: 50, removeOnFail: 50 } })

const worker = trackWorker(new Worker(QUEUE, async () => sweepSuppressionSummaries(), { connection, concurrency: 1 }))

worker.on('failed', (job, err) => {
  logger.error({ err: err.message }, `[AlertSuppression] 摘要巡检 ${job?.id} 失败`)
})

export async function startAlertSuppressionSummaryWorker() {
  await queue.upsertJobScheduler(SCHEDULER_ID, { every: INTERVAL_MS }, { name: 'sweep' })
  logger.info('[AlertSuppression] 压制摘要巡检已启动，间隔 5 分钟')
}
