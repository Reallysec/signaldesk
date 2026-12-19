// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 群里 bot 回复的节流（Redis）。
 *
 * why：Telegram 对 bot 在同一个群里发消息有频率上限（约 20 条 / 分钟）。超了回 429，而发送是在轮询循环里
 * 同步做的 —— 429 的等待会把整条轮询拖住，后面的审批按钮、命令都跟着延迟。bot 自己的话越少，
 * 留给工单卡片、状态通报、审批这些真正要紧的消息的配额越多。所以：
 *   - 提示类（请先绑定、请在工单卡片下回复）：同一个人 10 分钟只提示一次
 *   - 命令回复（确认、失败原因、用法）：先按人、再按群计数 —— 每人每分钟 USER_REPLY_PER_MIN 条、
 *     每个群每分钟 CHAT_REPLY_PER_MIN 条，超出的不回，只记 debug
 *   - 工单卡片、状态通报、审批、开放接口推送不走这里，不受限；总开关（/ai_pause、/ai_resume）的回执与
 *     /bind 成功的回复也不走（essential），见 inbound.ts
 *
 * why 先按人：群额度谁都能耗光（/status 不用绑定），一个人连发十几次，这一分钟里别人按总开关就看不到回执。
 * 按人超限的不占群额度，刷屏的人只能耗掉自己的那份
 */
import { getRedisConnection } from '../../../lib/redis'
import { logger } from '../../../lib/logger'

export const HINT_TTL_SEC = 600
/** 每个群每分钟最多回几条命令回复。留 5 条给卡片、状态通报与审批 */
export const CHAT_REPLY_PER_MIN = 15

/** 每人每分钟最多几条命令回复 */
export const USER_REPLY_PER_MIN = 5

export type HintKind = 'unbound' | 'not-on-card' | 'status' | 'bind-usage'

/** 同一个 Telegram 用户（在同一个租户的群里）每种提示 10 分钟内只给一次；返回 true 表示这次该提示 */
export async function hintOnce(kind: HintKind, tenantId: string, externalUserId: string): Promise<boolean> {
  const res = await getRedisConnection().set(`soc:tg:hint:${kind}:${tenantId}:${externalUserId}`, '1', 'EX', HINT_TTL_SEC, 'NX')
  return res === 'OK'
}

export const STATUS_TTL_SEC = 60

/**
 * 已绑定的人发 /status：每人每分钟答一次（值班的人会反复用它看总开关状态，10 分钟一次太严）。
 * 未绑定的人走 hintOnce('status')，10 分钟一次
 */
export async function statusOncePerMinute(tenantId: string, externalUserId: string): Promise<boolean> {
  const res = await getRedisConnection().set(`soc:tg:status:${tenantId}:${externalUserId}`, '1', 'EX', STATUS_TTL_SEC, 'NX')
  return res === 'OK'
}

async function countThisMinute(key: string, now: number): Promise<number> {
  const redis = getRedisConnection()
  const k = `${key}:${Math.floor(now / 60_000)}`
  const n = await redis.incr(k)
  if (n === 1) await redis.expire(k, 120)
  return n
}

/**
 * 给这个人在这个群里再回一条命令回复行不行（固定窗口计数，先按人后按群）。
 * 不记 chat_id / 用户 id：日志里不留群与人的标识（与 channels.ts 同一口径）
 */
export async function allowChatReply(chatId: string, externalUserId: string, now = Date.now()): Promise<boolean> {
  const mine = await countThisMinute(`soc:tg:user-reply:${chatId}:${externalUserId}`, now)
  if (mine > USER_REPLY_PER_MIN) {
    logger.debug({ n: mine }, '[Telegram] 此人命令回复已达每分钟上限，这条不回')
    return false
  }
  const all = await countThisMinute(`soc:tg:chat-reply:${chatId}`, now)
  if (all > CHAT_REPLY_PER_MIN) {
    logger.debug({ n: all }, '[Telegram] 本群命令回复已达每分钟上限，这条不回')
    return false
  }
  return true
}
