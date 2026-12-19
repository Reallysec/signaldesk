// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * buildAlertStatusUpdate 纯函数回归 —— PATCH 单条与 /bulk 批量共用的时间戳盖章逻辑。
 *
 * 断言：确认态仅 NEW→ACKNOWLEDGED 首次盖 acknowledged*；进入终态盖 resolved*；
 * 中间态不盖多余字段；now 被复用（批量一致性）。
 */
import { describe, it, expect } from 'vitest'
import { buildAlertStatusUpdate } from '../../server/services/alert-status'

const NOW = new Date('2026-07-13T00:00:00.000Z')
const UID = 'user-1'

describe('buildAlertStatusUpdate', () => {
  it('NEW → ACKNOWLEDGED：盖 acknowledgedAt/By，不盖 resolved*', () => {
    const d = buildAlertStatusUpdate('NEW', 'ACKNOWLEDGED', UID, NOW)
    expect(d).toEqual({ status: 'ACKNOWLEDGED', acknowledgedAt: NOW, acknowledgedBy: UID })
  })

  it('非 NEW → ACKNOWLEDGED：不重复盖 acknowledged*', () => {
    const d = buildAlertStatusUpdate('IN_PROGRESS', 'ACKNOWLEDGED', UID, NOW)
    expect(d).toEqual({ status: 'ACKNOWLEDGED' })
  })

  it('进入终态 RESOLVED/CLOSED/FALSE_POSITIVE：盖 resolvedAt/By', () => {
    for (const s of ['RESOLVED', 'CLOSED', 'FALSE_POSITIVE'] as const) {
      const d = buildAlertStatusUpdate('IN_PROGRESS', s, UID, NOW)
      expect(d).toEqual({ status: s, resolvedAt: NOW, resolvedBy: UID })
    }
  })

  it('NEW → IN_PROGRESS：只改 status，不盖任何时间戳', () => {
    const d = buildAlertStatusUpdate('NEW', 'IN_PROGRESS', UID, NOW)
    expect(d).toEqual({ status: 'IN_PROGRESS' })
  })

  it('复用传入的 now（批量场景时间戳一致）', () => {
    const a = buildAlertStatusUpdate('IN_PROGRESS', 'RESOLVED', UID, NOW)
    const b = buildAlertStatusUpdate('NEW', 'CLOSED', UID, NOW)
    expect(a.resolvedAt).toBe(NOW)
    expect(b.resolvedAt).toBe(NOW)
  })

  it('终态 → NEW（重新打开）：清掉 resolvedAt/By', () => {
    for (const s of ['RESOLVED', 'CLOSED', 'FALSE_POSITIVE']) {
      expect(buildAlertStatusUpdate(s, 'NEW', UID, NOW)).toEqual({ status: 'NEW', resolvedAt: null, resolvedBy: null })
    }
  })
})
