// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * bot 在工单话题里发出的每条消息 → 工单（ChatBotMessage）。
 *
 * why：值班的人很少去翻回最上面的那张卡片，多半直接回复最近一条 —— 状态进展、bot 的确认、AI 追问的回答。
 * Telegram 的 reply_to_message 只带被回复的那一条（不嵌套），不记下这些消息的 id 就认不出它们属于哪张单。
 *
 * 保留 90 天：回复一条三个月前的进展消息几乎不会发生，而根卡片（ChatThread.rootMessageId）永久有效，
 * 过期后回复根卡片照样能定位。量级：每张单十来条，日均千张单约一万行，90 天不到百万行，唯一索引查一次是常数级。
 * 清理顺带在写入时做：每个进程每小时最多一次（Redis 锁），删 90 天前的；不另起定时任务。
 *
 * 记录失败只记日志：它只影响「回复这条能不能定位」，不能让通报本身失败。
 *
 * 同一把清理锁顺带清另外两张只增不减的表，各保留 30 天（collectChatGarbage）：
 *   - ChatInboundMessage（群消息去重）：Telegram 只保留 24 小时内没取走的 update，30 天前的消息不可能再被重投
 *   - OpenCommentRequest（开放接口写评论的幂等记录）：幂等窗口 30 天，对接方的重试远在这之内；文档里写明了
 */
import { prisma } from '../../../lib/prisma'
import { getRedisConnection } from '../../../lib/redis'
import { logger } from '../../../lib/logger'
import { errMsg } from './api'

export const BOT_MESSAGE_RETENTION_DAYS = 90
export const INBOUND_DEDUP_RETENTION_DAYS = 30
export const OPEN_COMMENT_IDEMPOTENCY_DAYS = 30
const GC_LOCK_KEY = 'soc:tg:bot-msg-gc'
const GC_EVERY_SEC = 3600

export interface BotMessageRef {
  tenantId: string
  channelId: string
  chatId: string
  messageId: number
  ticketId: string
}

export async function recordBotMessage(ref: BotMessageRef): Promise<void> {
  try {
    await prisma.chatBotMessage.createMany({
      data: [
        {
          tenantId: ref.tenantId,
          channelId: ref.channelId,
          chatId: ref.chatId,
          messageId: String(ref.messageId),
          ticketId: ref.ticketId,
        },
      ],
      skipDuplicates: true,
    })
    await collectChatGarbage()
  } catch (err) {
    logger.warn({ err: errMsg(err), ticketId: ref.ticketId }, '[Telegram] 记录 bot 消息失败')
  }
}

/** 本渠道里 bot 发过的这条消息挂在哪张工单上；过期或不是 bot 发的返回 null */
export async function ticketOfBotMessage(tenantId: string, channelId: string, chatId: string, messageId: number) {
  return prisma.chatBotMessage.findFirst({
    where: { tenantId, channelId, chatId, messageId: String(messageId) },
    select: { ticketId: true },
  })
}

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000)

/**
 * 每个部署每小时最多跑一次（Redis 锁，抢不到直接返回）。写 bot 消息与开放接口写评论时顺带调用：
 * 只接开放接口、不用 Telegram 的部署也清得到幂等记录。
 * 跨租户清理：这是按时间的全局保留策略，与租户无关；三张表都走 createdAt 索引
 */
export async function collectChatGarbage(): Promise<void> {
  const got = await getRedisConnection().set(GC_LOCK_KEY, '1', 'EX', GC_EVERY_SEC, 'NX')
  if (got !== 'OK') return
  await purgeExpiredChatRecords()
}

/** 不抢锁、直接删过期记录（collectChatGarbage 的本体；测试直接调它，不和并行的用例抢全局锁） */
export async function purgeExpiredChatRecords(): Promise<void> {
  await prisma.chatBotMessage.deleteMany({ where: { createdAt: { lt: daysAgo(BOT_MESSAGE_RETENTION_DAYS) } } })
  await prisma.chatInboundMessage.deleteMany({ where: { createdAt: { lt: daysAgo(INBOUND_DEDUP_RETENTION_DAYS) } } })
  await prisma.openCommentRequest.deleteMany({ where: { createdAt: { lt: daysAgo(OPEN_COMMENT_IDEMPOTENCY_DAYS) } } })
}
