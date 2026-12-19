// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { isEnteringTerminal, TERMINAL_STATUSES } from '../../server/services/ticket-state-machine'
import { computeComplianceRate, resolutionMinutes } from '../../server/services/user-metrics'

describe('isEnteringTerminal', () => {
  it('从非终态进入终态时计数', () => {
    expect(isEnteringTerminal('IN_PROGRESS', 'RESOLVED')).toBe(true)
    expect(isEnteringTerminal('PENDING', 'RESOLVED')).toBe(true)
    expect(isEnteringTerminal('TRIAGE', 'CLOSED')).toBe(true)
    expect(isEnteringTerminal('NEW', 'CLOSED')).toBe(true)
  })

  it('终态之间流转不重复计数', () => {
    // 正常流程 IN_PROGRESS→RESOLVED→CLOSED 只应计一次
    expect(isEnteringTerminal('RESOLVED', 'CLOSED')).toBe(false)
  })

  it('非终态之间流转不计数', () => {
    expect(isEnteringTerminal('NEW', 'TRIAGE')).toBe(false)
    expect(isEnteringTerminal('TRIAGE', 'IN_PROGRESS')).toBe(false)
    expect(isEnteringTerminal('IN_PROGRESS', 'PENDING')).toBe(false)
  })

  it('重开后再次结案会重新计数', () => {
    expect(isEnteringTerminal('CLOSED', 'REOPENED')).toBe(false)
    expect(isEnteringTerminal('REOPENED', 'IN_PROGRESS')).toBe(false)
    expect(isEnteringTerminal('IN_PROGRESS', 'RESOLVED')).toBe(true)
  })

  it('非法状态串不会误触发', () => {
    expect(isEnteringTerminal('IN_PROGRESS', 'DONE')).toBe(false)
    expect(isEnteringTerminal('', '')).toBe(false)
  })

  it('终态集合与状态机一致', () => {
    expect([...TERMINAL_STATUSES].sort()).toEqual(['CLOSED', 'RESOLVED'])
  })
})

describe('computeComplianceRate', () => {
  it('没处理过工单时无达标率，而不是满分', () => {
    expect(computeComplianceRate(0, 0)).toBeNull()
  })

  it('有违约时低于 100%', () => {
    expect(computeComplianceRate(10, 1)).toBe(90)
    expect(computeComplianceRate(3, 1)).toBe(66.7)
  })

  it('零违约是 100%', () => {
    expect(computeComplianceRate(10, 0)).toBe(100)
  })

  it('违约数超过处理数时夹到 0，不出现负数', () => {
    expect(computeComplianceRate(2, 5)).toBe(0)
  })
})

describe('resolutionMinutes', () => {
  it('按分钟算耗时', () => {
    const a = new Date('2026-01-01T00:00:00Z')
    const b = new Date('2026-01-01T02:30:00Z')
    expect(resolutionMinutes(a, b)).toBe(150)
  })

  it('时钟回拨不产生负耗时', () => {
    const a = new Date('2026-01-01T02:00:00Z')
    const b = new Date('2026-01-01T01:00:00Z')
    expect(resolutionMinutes(a, b)).toBe(0)
  })
})
