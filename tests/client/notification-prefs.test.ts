// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/** 偏好页的每个格子都要在服务端真的起作用：行 id 两边各写一份，对不上就是一个假开关。 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../server/lib/prisma', () => ({ prisma: {} }))
import { getCollaborationNotifications } from '../../app/features/account/components/preferences/data'
import { wantsNotification, type PreferenceEvent } from '../../server/services/notification-prefs'

const EVENTS: PreferenceEvent[] = [
  'TICKET_CREATED', 'TICKET_ASSIGNED', 'TICKET_COMMENTED', 'TICKET_RESOLVED',
  'TICKET_ESCALATED', 'SLA_WARNING', 'SLA_BREACHED', 'MENTION',
]
const rows = getCollaborationNotifications((key: string) => key)
const off = (row: string, channel: string) => ({ preferences: { notifications: { matrix: { [row]: { [channel]: false } } } } })

describe('通知偏好', () => {
  it('页面上的每一行都对应服务端的事件，每个事件都有一行', () => {
    const covered = new Set<string>()
    for (const row of rows) {
      const hit = EVENTS.filter((e) => !wantsNotification(off(row.id, 'inApp'), e, 'inApp'))
      expect(hit, row.id).not.toEqual([])
      hit.forEach((e) => covered.add(e))
    }
    expect([...covered].sort()).toEqual([...EVENTS].sort())
  })

  it('没设置过、或偏好内容残缺时照常接收', () => {
    for (const preferences of [undefined, null, {}, 'x', { notifications: null }, { notifications: { matrix: { mentioned: null } } }]) {
      expect(wantsNotification({ preferences }, 'MENTION', 'inApp')).toBe(true)
    }
  })

  it('总开关只管自己那条渠道', () => {
    expect(wantsNotification({ pushNotifications: false }, 'TICKET_ASSIGNED', 'inApp')).toBe(false)
    expect(wantsNotification({ pushNotifications: false }, 'TICKET_ASSIGNED', 'email')).toBe(true)
    expect(wantsNotification({ emailNotifications: false }, 'TICKET_ASSIGNED', 'email')).toBe(false)
  })
})
