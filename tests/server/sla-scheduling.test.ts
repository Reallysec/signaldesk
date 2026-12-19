// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import {
  addBusinessMinutes,
  businessMinutesBetween,
  buildSlaStatus,
  detectBreaches,
  detectUpcomingBreaches,
  isWithinBusinessHours,
  rebuildSlaStatusForRule,
  updateSlaMilestone,
  validateSlaBusinessHours,
  type BusinessHours,
  type SlaStatus,
} from '../../server/services/sla'
import { isOnDuty } from '../../server/services/assignment'

// 2026-01-03 是周六，2026-01-05 是周一
const SAT_0200 = new Date('2026-01-03T02:00:00Z')

const MON_FRI_UTC: BusinessHours = {
  workDays: [1, 2, 3, 4, 5],
  startTime: '09:00',
  endTime: '18:00',
  timezone: 'UTC',
  holidays: [],
}
const ALWAYS: BusinessHours = { ...MON_FRI_UTC, mode: '24x7' }

const P1_TIMING = { firstResponseMinutes: 15, firstHandleMinutes: 30, resolveMinutes: 240, closeMinutes: 480 }
const P1_NBH = { firstResponseMinutes: 30, firstHandleMinutes: 60, resolveMinutes: 480, closeMinutes: 960 }
const P3_TIMING = { firstResponseMinutes: 60, firstHandleMinutes: 240, resolveMinutes: 1440, closeMinutes: 2880 }

function rule(id: string, bh: BusinessHours, bhc = P1_TIMING, nbhc = P1_NBH) {
  return { id, name: id, businessHours: bh, businessHoursConfig: bhc, nonBusinessHoursConfig: nbhc }
}

// ---------- #2 7x24 ----------

describe('7x24 计时', () => {
  it('周六 02:00 的 P1 按自然时间 15 分钟到期，而不是拖到周一', () => {
    const s = buildSlaStatus(rule('p1', ALWAYS), SAT_0200)
    expect(s.firstResponseDue).toBe('2026-01-03T02:15:00.000Z')
    expect(s.resolveDue).toBe('2026-01-03T06:00:00.000Z')
  })

  it('同一张单按工作时间规则会推到周一（对照组，老规则行为不变）', () => {
    const s = buildSlaStatus(rule('p1', MON_FRI_UTC), SAT_0200)
    // 非工作时间提交用 nonBusinessHoursConfig（30 分钟），从周一 09:00 起算
    expect(s.firstResponseDue).toBe('2026-01-05T09:30:00.000Z')
  })

  it('7x24 下 addBusinessMinutes / businessMinutesBetween 是墙上时间', () => {
    expect(addBusinessMinutes(SAT_0200, 60 * 48, ALWAYS).toISOString()).toBe('2026-01-05T02:00:00.000Z')
    expect(businessMinutesBetween(SAT_0200, new Date('2026-01-03T05:00:00Z'), ALWAYS)).toBe(180)
    expect(isWithinBusinessHours(SAT_0200, ALWAYS)).toBe(true)
  })

  it('7x24 规则暂停恢复按自然时间顺延', () => {
    const r = rule('p1', ALWAYS)
    const s = buildSlaStatus(r, SAT_0200) // firstResponseDue 02:15
    const paused = updateSlaMilestone(s, 'NEW', 'PENDING', new Date('2026-01-03T02:05:00Z'), r)
    const resumed = updateSlaMilestone(paused, 'PENDING', 'TRIAGE', new Date('2026-01-03T03:05:00Z'), r)
    // 暂停时还剩 10 分钟，恢复后 03:05 + 10 分钟
    expect(resumed.firstResponseDue).toBe('2026-01-03T03:15:00.000Z')
    expect(resumed.firstHandleDue).toBe('2026-01-03T03:30:00.000Z')
  })
})

describe('validateSlaBusinessHours', () => {
  it('合法的工作时间与 7x24 通过', () => {
    expect(validateSlaBusinessHours(MON_FRI_UTC)).toBeNull()
    expect(validateSlaBusinessHours(ALWAYS)).toBeNull()
    // 7x24 不校验时段
    expect(validateSlaBusinessHours({ ...ALWAYS, startTime: '18:00', endTime: '09:00', workDays: [] })).toBeNull()
  })

  it('拒绝非法时区、跨午夜时段、空工作日、坏格式', () => {
    expect(validateSlaBusinessHours({ ...MON_FRI_UTC, timezone: 'Not/AZone' })).toBe('SLA 工作时间的时区无效')
    expect(validateSlaBusinessHours({ ...ALWAYS, timezone: 'Not/AZone' })).toBe('SLA 工作时间的时区无效')
    expect(validateSlaBusinessHours({ ...MON_FRI_UTC, startTime: '22:00', endTime: '06:00' })).toMatch(/开始必须早于结束/)
    expect(validateSlaBusinessHours({ ...MON_FRI_UTC, startTime: '09:00', endTime: '09:00' })).toMatch(/开始必须早于结束/)
    expect(validateSlaBusinessHours({ ...MON_FRI_UTC, workDays: [] })).toBe('SLA 工作日至少选择一天')
    expect(validateSlaBusinessHours({ ...MON_FRI_UTC, startTime: '9:00' })).toBe('SLA 工作时间格式应为 HH:MM')
    expect(validateSlaBusinessHours({ ...MON_FRI_UTC, holidays: ['2026/01/01'] })).toBe('SLA 节假日格式应为 YYYY-MM-DD')
  })
})

// ---------- #4 跨午夜排班 ----------

describe('跨午夜时段（夜班 22:00-06:00，周一至周五）', () => {
  const NIGHT: BusinessHours = { ...MON_FRI_UTC, startTime: '22:00', endTime: '06:00' }
  // 2026-01-09 周五，2026-01-10 周六，2026-01-11 周日，2026-01-12 周一，2026-01-13 周二
  it('当晚 22:00 之后在岗', () => {
    expect(isWithinBusinessHours(new Date('2026-01-09T22:00:00Z'), NIGHT)).toBe(true)
    expect(isWithinBusinessHours(new Date('2026-01-09T23:59:00Z'), NIGHT)).toBe(true)
  })

  it('次日凌晨归属前一天的班次：周五夜班延续到周六 05:59', () => {
    expect(isWithinBusinessHours(new Date('2026-01-10T03:00:00Z'), NIGHT)).toBe(true)
    expect(isWithinBusinessHours(new Date('2026-01-10T05:59:00Z'), NIGHT)).toBe(true)
    expect(isWithinBusinessHours(new Date('2026-01-10T06:00:00Z'), NIGHT)).toBe(false)
  })

  it('白天不在岗；周六晚、周一凌晨（属于周日）不在岗；周二凌晨（属于周一）在岗', () => {
    expect(isWithinBusinessHours(new Date('2026-01-09T12:00:00Z'), NIGHT)).toBe(false)
    expect(isWithinBusinessHours(new Date('2026-01-10T23:00:00Z'), NIGHT)).toBe(false)
    expect(isWithinBusinessHours(new Date('2026-01-12T03:00:00Z'), NIGHT)).toBe(false)
    expect(isWithinBusinessHours(new Date('2026-01-13T03:00:00Z'), NIGHT)).toBe(true)
  })

  it('节假日按班次所属那天判断', () => {
    const holidayFri = { ...NIGHT, holidays: ['2026-01-09'] }
    expect(isWithinBusinessHours(new Date('2026-01-10T03:00:00Z'), holidayFri)).toBe(false)
  })

  it('按排班时区判定：上海夜班，UTC 18:00 = 上海 02:00', () => {
    const sh = { ...NIGHT, timezone: 'Asia/Shanghai' }
    // UTC 2026-01-12 18:00 = 上海 2026-01-13 周二 02:00，属于周一夜班
    expect(isWithinBusinessHours(new Date('2026-01-12T18:00:00Z'), sh)).toBe(true)
  })

  it('start === end 视为 24 小时班', () => {
    const fullDay = { ...MON_FRI_UTC, startTime: '08:00', endTime: '08:00' }
    expect(isWithinBusinessHours(new Date('2026-01-09T12:00:00Z'), fullDay)).toBe(true) // 周五
    expect(isWithinBusinessHours(new Date('2026-01-10T07:59:00Z'), fullDay)).toBe(true) // 周五班延续
    expect(isWithinBusinessHours(new Date('2026-01-10T08:00:00Z'), fullDay)).toBe(false) // 周六班不存在
  })

  it('isOnDuty 对夜班生效（派工不再把夜班当成永不在岗）', () => {
    const ws = { workDays: [1, 2, 3, 4, 5], startTime: '22:00', endTime: '06:00', timezone: 'UTC' }
    expect(isOnDuty(ws, new Date('2026-01-13T03:00:00Z'))).toBe(true)
    expect(isOnDuty(ws, new Date('2026-01-13T12:00:00Z'))).toBe(false)
  })
})

// ---------- #3 关闭时限 ----------

function status(overrides: Partial<SlaStatus> = {}): SlaStatus {
  return {
    slaRuleId: 'r',
    slaRuleName: 'r',
    attachedAt: '2026-01-05T09:00:00.000Z',
    firstResponseDue: '2026-01-05T09:15:00.000Z',
    firstHandleDue: '2026-01-05T09:30:00.000Z',
    resolveDue: '2026-01-05T13:00:00.000Z',
    closeDue: '2026-01-05T17:00:00.000Z',
    firstResponseAt: null,
    firstHandleAt: null,
    resolvedAt: null,
    closedAt: null,
    breached: false,
    breachedNodes: [],
    warnedNodes: [],
    pausedAt: null,
    totalPausedMs: 0,
    ...overrides,
  }
}

describe('已解决工单的关闭时限', () => {
  // TRIAGE -> RESOLVED，没经过 IN_PROGRESS，firstHandleAt 为空
  const resolved = status({
    firstResponseAt: '2026-01-05T09:10:00.000Z',
    resolvedAt: '2026-01-05T09:20:00.000Z',
  })

  it('解决后迟迟不关单，关闭节点判违约', () => {
    const b = detectBreaches(resolved, new Date('2026-01-05T18:00:00Z'))
    expect(b.map((x) => x.node)).toEqual(['close'])
  })

  it('已解决的单不会被追判首次处置违约（resolvedAt 视为前置节点已完成）', () => {
    const b = detectBreaches(resolved, new Date('2026-01-05T10:00:00Z'))
    expect(b).toEqual([])
  })

  it('关闭节点到点前预警', () => {
    expect(detectUpcomingBreaches(resolved, 15, new Date('2026-01-05T16:50:00Z'))).toEqual(['close'])
  })

  it('已关闭则不再判关闭违约', () => {
    const closed = { ...resolved, closedAt: '2026-01-05T16:00:00.000Z' }
    expect(detectBreaches(closed, new Date('2026-01-05T18:00:00Z'))).toEqual([])
  })
})

// ---------- #15 改优先级重算 ----------

describe('rebuildSlaStatusForRule（优先级变更后改挂规则）', () => {
  const created = new Date('2026-01-05T10:00:00Z') // 周一工作时间内
  const p3 = rule('p3', MON_FRI_UTC, P3_TIMING, P3_TIMING)
  const p1 = rule('p1', ALWAYS)

  it('P3 -> P1：截止时间按创建时间在新规则下重算', () => {
    const old = buildSlaStatus(p3, created)
    const next = rebuildSlaStatusForRule(old, p1, created)
    expect(next.slaRuleId).toBe('p1')
    expect(next.slaRuleName).toBe('p1')
    expect(next.firstResponseDue).toBe('2026-01-05T10:15:00.000Z')
    expect(next.resolveDue).toBe('2026-01-05T14:00:00.000Z')
    expect(next.attachedAt).toBe(old.attachedAt)
  })

  it('已完成节点保留原截止时间与完成时间', () => {
    const old = { ...buildSlaStatus(p3, created), firstResponseAt: '2026-01-05T10:40:00.000Z' }
    const next = rebuildSlaStatusForRule(old, p1, created)
    expect(next.firstResponseDue).toBe(old.firstResponseDue)
    expect(next.firstResponseAt).toBe('2026-01-05T10:40:00.000Z')
  })

  it('已违约节点不被洗掉：降级后 breached / breachedNodes / 原截止时间都保留', () => {
    const old = {
      ...buildSlaStatus(p1, created),
      breached: true,
      breachedNodes: ['firstResponse'],
    }
    const next = rebuildSlaStatusForRule(old, p3, created)
    expect(next.breached).toBe(true)
    expect(next.breachedNodes).toEqual(['firstResponse'])
    expect(next.firstResponseDue).toBe(old.firstResponseDue)
    // 未违约节点按 P3 放宽
    expect(next.resolveDue).not.toBe(old.resolveDue)
  })

  it('累计暂停时长顺延到新截止时间上，warnedNodes 只留截止时间未变的节点', () => {
    const old = {
      ...buildSlaStatus(p3, created),
      firstResponseAt: '2026-01-05T10:20:00.000Z',
      totalPausedMs: 30 * 60_000,
      warnedNodes: ['firstResponse', 'firstHandle'],
    }
    const next = rebuildSlaStatusForRule(old, p1, created)
    expect(next.firstHandleDue).toBe('2026-01-05T11:00:00.000Z') // 10:30 + 30 分钟暂停
    expect(next.warnedNodes).toEqual(['firstResponse'])
    expect(next.totalPausedMs).toBe(30 * 60_000)
  })

  it('原本没挂 SLA 的单直接按新规则生成', () => {
    const next = rebuildSlaStatusForRule(null, p1, created)
    expect(next.slaRuleId).toBe('p1')
    expect(next.firstResponseDue).toBe('2026-01-05T10:15:00.000Z')
  })
})
