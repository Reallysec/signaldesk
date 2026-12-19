// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { prisma } from '../lib/prisma'
import { logger } from '../lib/logger'
import type { NotificationEvent } from './notification'

/**
 * 个人通知偏好（账户 → 偏好设置 → 协作提醒）。
 *
 * 存两处：总开关是 User.emailNotifications / pushNotifications 两个布尔列，按事件的
 * 勾选是 preferences.notifications.matrix[行 id][email | inApp]。行 id 与前端
 * app/features/account/components/preferences/data.tsx 一一对应。
 *
 * 只有明确设为 false 才不发：没打开过设置页的人照常接收，不会因此错过派给他的 P1。
 * 只管工单事件。值班呼叫、审批、交接班和系统告警不看这里，始终送达。
 */
const ROW_OF = {
  TICKET_CREATED: 'ticket-created',
  TICKET_ASSIGNED: 'ticket-assigned',
  TICKET_COMMENTED: 'customer-replied',
  TICKET_RESOLVED: 'ticket-resolved',
  TICKET_ESCALATED: 'escalation-handed',
  SLA_WARNING: 'sla-warning',
  SLA_BREACHED: 'sla-warning',
  MENTION: 'mentioned',
} as const satisfies Record<NotificationEvent | 'MENTION', string>

export type PreferenceEvent = keyof typeof ROW_OF

interface PreferenceFields {
  emailNotifications?: boolean | null
  pushNotifications?: boolean | null
  preferences?: unknown
}

export function wantsNotification(user: PreferenceFields, event: PreferenceEvent, channel: 'email' | 'inApp'): boolean {
  if ((channel === 'email' ? user.emailNotifications : user.pushNotifications) === false) return false
  // preferences 是用户可写的任意 JSON，逐层按未知形状读
  const prefs = user.preferences as { notifications?: { matrix?: Record<string, Record<string, unknown> | null> | null } | null } | null | undefined
  return prefs?.notifications?.matrix?.[ROW_OF[event]]?.[channel] !== false
}

/** 去掉关掉了该事件站内通知的人。查询失败时照发：多收一条好过漏掉一条 */
export async function withoutInAppOptOuts<T extends { id: string }>(
  tenantId: string,
  users: T[],
  event: PreferenceEvent
): Promise<T[]> {
  if (!users.length) return users
  try {
    const rows = await prisma.user.findMany({
      where: { tenantId, id: { in: users.map((u) => u.id) } },
      select: { id: true, pushNotifications: true, preferences: true },
    })
    const optedOut = new Set(rows.filter((r) => !wantsNotification(r, event, 'inApp')).map((r) => r.id))
    return users.filter((u) => !optedOut.has(u.id))
  } catch (err) {
    logger.error({ err: (err as Error).message }, `[Notification] ${event} 读取通知偏好失败，按全部接收处理`)
    return users
  }
}
