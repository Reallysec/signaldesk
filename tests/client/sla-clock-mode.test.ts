// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { initialClockMode } from '@/features/automation/sla/sla-rules-panel'

/** 新建 SLA 规则默认 7x24（与后端不传 businessHours 时的默认一致）；编辑已有规则按规则本身 */
describe('initialClockMode', () => {
  const bh = { workDays: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00', timezone: 'UTC', holidays: [] }

  it('新建：7x24', () => {
    expect(initialClockMode(null)).toBe('24x7')
  })

  it('编辑：按规则；老规则没有 mode 键的按工作时间', () => {
    expect(initialClockMode({ businessHours: { ...bh, mode: '24x7' } })).toBe('24x7')
    expect(initialClockMode({ businessHours: { ...bh, mode: 'business' } })).toBe('business')
    expect(initialClockMode({ businessHours: bh })).toBe('business')
    expect(initialClockMode({ businessHours: null })).toBe('business')
  })
})
