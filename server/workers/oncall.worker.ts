// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Queue, Worker, type Job } from 'bullmq'
import { trackWorker } from '../lib/shutdown'
import { logger } from '../lib/logger'
import { getRedisConnection } from '../lib/redis'
import { oncallQueue } from '../lib/queue'
import { deliverDigest, deliverPage, pageForNewTicket, runDuePages } from '../services/oncall/paging'
import { runDueHandovers } from '../services/oncall/handover'

/**
 * 值班队列的 worker。同一条队列里四种任务：
 *  - oncall-periodic-check：job scheduler 每 30s 一次（固定 scheduler id，多实例一份排期）——
 *    结束已结案 / 已在处理的呼叫、补投、推进到点的呼叫、生成交接单；
 *  - new-ticket：新工单呼叫（建单链路只入队，jobId = new-<ticketId>）；
 *  - deliver：投递一步（jobId = deliver-<pageId>-<seq>）；
 *  - digest：按人聚合的摘要（jobId = digest-<租户>-<人>-<分钟桶>）。
 * tick 意外重叠也安全：推进有 seq 乐观锁、交接单有唯一键、投递有确定性 jobId。
 *
 * Worker 在 start 时才建（不在模块加载时）：测试要用隔离的 prefix，不抢本机 dev server 的队列。
 */

export const ONCALL_QUEUE = 'oncall'
const SCHEDULER_ID = 'oncall-periodic-check'
export const ONCALL_TICK_MS = 30_000

export async function runOnCallTick(now: Date = new Date()) {
  // 两件事各自兜底：呼叫推进失败不能让交接单不生成，反之亦然
  const pages = await runDuePages(now).catch((err) => {
    logger.error({ err: (err as Error).message }, '[OnCall] 推进呼叫失败')
    return null
  })
  const handovers = await runDueHandovers(now).catch((err) => {
    logger.error({ err: (err as Error).message }, '[OnCall] 生成交接单失败')
    return null
  })
  if (pages?.notified || pages?.failed || pages?.redelivered || pages?.settled || handovers?.created || handovers?.failed) {
    logger.info({ pages, handovers }, '[OnCall] 巡检完成')
  }
  return { pages, handovers }
}

async function handle(job: Job) {
  switch (job.name) {
    case 'new-ticket':
      return pageForNewTicket(job.data.tenantId, job.data.ticketId)
    case 'deliver':
      return deliverPage(job.data)
    case 'digest':
      return deliverDigest(job.data)
    default:
      return runOnCallTick()
  }
}

export async function startOnCallWorker(opts: { prefix?: string; every?: number } = {}): Promise<{ worker: Worker; queue: Queue }> {
  const connection = getRedisConnection()
  const queue = opts.prefix ? new Queue(ONCALL_QUEUE, { connection, prefix: opts.prefix }) : oncallQueue
  const worker = trackWorker(
    new Worker(ONCALL_QUEUE, handle, {
      connection,
      // 投递与新单呼叫可以并行；tick 自己只会一个接一个排（scheduler 每次只投一个）
      concurrency: 5,
      ...(opts.prefix ? { prefix: opts.prefix } : {}),
    })
  )
  worker.on('failed', (job, err) => logger.error({ err: err.message, job: job?.name }, '[OnCall] 任务失败'))
  const every = opts.every ?? ONCALL_TICK_MS
  await queue.upsertJobScheduler(SCHEDULER_ID, { every }, { name: SCHEDULER_ID })
  logger.info(`[OnCall] Worker 已启动，巡检间隔: ${every / 1000}s`)
  return { worker, queue }
}
