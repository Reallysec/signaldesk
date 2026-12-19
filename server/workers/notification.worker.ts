// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Worker } from 'bullmq'
import { trackWorker } from '../lib/shutdown'
import { logger } from '../lib/logger'
import { getRedisConnection } from '../lib/redis'
import { sendEmail } from '../services/email'
import { dispatchWebhook } from '../services/webhook-notify'
import type { NotificationJobData } from '../services/notification'

const connection = getRedisConnection()

const notificationWorker = trackWorker(new Worker(
  'notification',
  async (job) => {
    const data = job.data as NotificationJobData

    // IM / 通用 Webhook 通道
    if (data.kind === 'webhook') {
      logger.info(`[Webhook] 发送: ${data.event} → ${data.channelType} (通道: ${data.channelName})`)
      await dispatchWebhook(data.channelType, data.webhookUrl, data.message, data.secret)
      logger.info(`[Webhook] 发送成功: ${data.channelName}`)
      return { ok: true }
    }

    // 邮件通道（kind 缺省也走这里，兼容旧任务）
    logger.info(
      `[Email] 发送: ${data.event} → ${Array.isArray(data.email.to) ? data.email.to.join(', ') : data.email.to} (通道: ${data.channelName})`
    )
    const result = await sendEmail(data.channelId, data.smtpConfig, data.email)
    logger.info(`[Email] 发送成功: messageId=${result.messageId}`)
    return { messageId: result.messageId }
  },
  {
    connection,
    concurrency: 3,
  }
))

notificationWorker.on('failed', (job, err) => {
  const data = job?.data as NotificationJobData | undefined
  const label = data?.kind === 'webhook' ? `[Webhook] ${data.channelType}` : '[Email]'
  logger.error(
    {
      err: err.message,
      event: data?.event,
      channelName: data?.channelName,
      attempt: job?.attemptsMade,
      maxAttempts: job?.opts?.attempts,
    },
    `${label} 发送失败`
  )
})

/**
 * 启动通知 Worker
 */
export async function startNotificationWorker() {
  logger.info('[Notification] Worker 已启动，并发: 3')
}
