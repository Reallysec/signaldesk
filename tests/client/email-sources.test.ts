// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { emailSourcesOf, type TicketTimelineEntry } from '@/features/tickets/api'

/** 邮件回信落成的评论：来源记在 EMAIL_REPLIED 时间线上，按 commentId 对回评论 */
const entry = (over: Partial<TicketTimelineEntry>): TicketTimelineEntry => ({
  id: 'e', action: 'COMMENTED', description: '', performedByName: null, metadata: null, isAutomatic: false,
  createdAt: '2026-10-01T00:00:00Z', ...over,
})

describe('emailSourcesOf', () => {
  it('只认 EMAIL_REPLIED，按 commentId 给出发件地址', () => {
    expect(
      emailSourcesOf([
        entry({ action: 'EMAIL_REPLIED', metadata: { commentId: 'c1', from: 'bob@corp.com' } }),
        entry({ action: 'COMMENTED', metadata: { commentId: 'c2', from: 'x@y.z' } }),
        entry({ action: 'EMAIL_REPLIED', metadata: { from: 'no-id@corp.com' } }),
      ])
    ).toEqual({ c1: 'bob@corp.com' })
    expect(emailSourcesOf(undefined)).toEqual({})
  })
})
