// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Worker } from 'bullmq'
import { trackWorker } from '../lib/shutdown'
import { getRedisConnection } from '../lib/redis'
import { triageTicket } from '../services/triage'
import { logger } from '../lib/logger'

const connection = getRedisConnection()

interface TriageJobData {
  ticketId: string
  tenantId: string
}

const triageWorker = trackWorker(new Worker(
  'ai-triage',
  async (job) => {
    const { ticketId, tenantId } = job.data as TriageJobData
    await triageTicket(ticketId, tenantId)
  },
  {
    connection,
    // AI 调用较慢且可能限流，并发压低
    concurrency: 2,
  }
))

triageWorker.on('failed', (job, err) => {
  logger.error(
    { ticketId: (job?.data as TriageJobData | undefined)?.ticketId, attempt: job?.attemptsMade, err: err.message },
    '[Triage] 分诊任务失败'
  )
})

/**
 * 启动 AI 分诊 Worker
 */
export async function startTriageWorker() {
  logger.info('[Triage] Worker 已启动，并发: 2')
}
