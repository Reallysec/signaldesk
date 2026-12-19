// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { notificationListQuery } from '../../server/routes/notifications'

describe('通知列表分页', () => {
  it('page=abc 钳成第 1 页，超大 limit 停在 50，skip 不会是 NaN', () => {
    const query = notificationListQuery.parse({ page: 'abc', limit: '999' })
    expect(query.page).toBe(1)
    expect(query.limit).toBe(50)
    expect(Number.isFinite((query.page - 1) * query.limit)).toBe(true)
  })

  it('缺省是第 1 页、每页 20 条', () => {
    expect(notificationListQuery.parse({})).toMatchObject({ page: 1, limit: 20 })
  })
})
