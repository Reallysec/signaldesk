// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import {
  RETENTION_POLICIES,
  resolveRetentionDays,
  retentionCutoff,
} from '../../server/lib/retention'

describe('retention — resolveRetentionDays', () => {
  const policy = RETENTION_POLICIES.notification // envKey RETENTION_NOTIFICATION_DAYS, default 90

  it('falls back to default when env is unset or blank', () => {
    expect(resolveRetentionDays(policy, {})).toBe(90)
    expect(resolveRetentionDays(policy, { RETENTION_NOTIFICATION_DAYS: '  ' })).toBe(90)
  })

  it('honors a valid env override', () => {
    expect(resolveRetentionDays(policy, { RETENTION_NOTIFICATION_DAYS: '30' })).toBe(30)
  })

  it('falls back to default on a non-numeric value (never accidental wipe)', () => {
    expect(resolveRetentionDays(policy, { RETENTION_NOTIFICATION_DAYS: 'oops' })).toBe(90)
  })

  it('passes through <= 0 to signal "keep forever"', () => {
    expect(resolveRetentionDays(policy, { RETENTION_NOTIFICATION_DAYS: '0' })).toBe(0)
    expect(resolveRetentionDays(policy, { RETENTION_NOTIFICATION_DAYS: '-5' })).toBe(-5)
  })
})

describe('retention — retentionCutoff', () => {
  const now = new Date('2026-07-13T00:00:00.000Z')

  it('returns null when retention is disabled (days <= 0)', () => {
    expect(retentionCutoff(0, now)).toBeNull()
    expect(retentionCutoff(-1, now)).toBeNull()
  })

  it('subtracts the retention window from now', () => {
    const cutoff = retentionCutoff(90, now)
    expect(cutoff?.toISOString()).toBe('2026-04-14T00:00:00.000Z')
  })
})
