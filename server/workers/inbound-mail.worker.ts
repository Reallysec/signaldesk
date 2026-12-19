// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Worker } from 'bullmq'
import { trackWorker } from '../lib/shutdown'
import { inboundMailQueue } from '../lib/queue'
import { logger } from '../lib/logger'
import { getRedisConnection } from '../lib/redis'
import {
  INBOUND_MAIL_JOB,
  INBOUND_MAIL_SCHEDULER_ID,
  inboundPollMinutes,
  pollAllMailboxes,
} from '../services/inbound-mail'

const connection = getRedisConnection()

const worker = trackWorker(new Worker(
  'inbound-mail',
  async () => {
    await pollAllMailboxes()
  },
  // 并发 1：一次 tick 已经串行遍历了所有邮箱，再并发只会让同一个 IMAP 账号
  // 被两个 job 同时拉取 —— 幂等挡得住重复建单，但白白多一条 IMAP 连接
  { connection, concurrency: 1 }
))

worker.on('failed', (job, err) => {
  logger.error({ err: err.message }, `[InboundMail] 任务 ${job?.id} 失败`)
})

export async function startInboundMailWorker() {
  // 与周期工单/报表同样在启动时回灌排期：scheduler 存在 Redis 里，
  // Redis 被清空过就全丢了。
  //
  // why 这里是**一条全局 scheduler**而不是每个邮箱一条：邮箱是固定间隔轮询，
  // 不像周期工单那样每条规则有自己的 cron —— 一条 tick 里遍历所有邮箱，
  // 邮箱的增删改就不需要同步任何排期。
  const minutes = inboundPollMinutes()
  await inboundMailQueue.upsertJobScheduler(
    INBOUND_MAIL_SCHEDULER_ID,
    { every: minutes * 60_000 },
    { name: INBOUND_MAIL_JOB }
  )

  logger.info(`[InboundMail] Worker 已启动，轮询间隔 ${minutes} 分钟`)
}
