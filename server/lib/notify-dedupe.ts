// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 通知任务幂等键(纯函数,无副作用/无 Redis)—— 抽出便于单测,不牵连队列连接。
 */

/**
 * 同一 (事件,工单,通道) 在队列窗口内只投递一次,防重复轰炸。
 * 典型场景:SLA worker 每 60s 复扫,对同一超时工单反复 enqueue SLA_BREACHED,
 * 不去重就每分钟发一封邮件。
 *
 * TICKET_COMMENTED 例外:每条评论都是独立通知,不能按 (事件,工单,通道) 去重
 * (否则同工单第二条评论的通知会被丢),返回 undefined 让 BullMQ 自动分配 id。
 */
export function notifyJobId(
  event: string,
  ticketId: string,
  channelId: string
): string | undefined {
  if (event === 'TICKET_COMMENTED') return undefined
  return `${event}:${ticketId}:${channelId}`
}
