// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import {
  addBusinessMinutes,
  businessMinutesBetween,
  buildSlaStatus,
  updateSlaMilestone,
  markFirstResponse,
  detectBreaches,
  detectUpcomingBreaches,
  type SlaStatus,
} from '../../server/services/sla'

// ---------- fixtures ----------

// Mon-Fri, 09:00–18:00, UTC, no holidays — keeps math predictable on CI.
const BUSINESS_HOURS_UTC = {
  workDays: [1, 2, 3, 4, 5],
  startTime: '09:00',
  endTime: '18:00',
  timezone: 'UTC',
  holidays: [],
}

// Minimal rule fixture.
function ruleFixture() {
  return {
    id: 'rule-1',
    name: 'P2 SLA',
    businessHours: BUSINESS_HOURS_UTC,
    businessHoursConfig: {
      firstResponseMinutes: 30,
      firstHandleMinutes: 60,
      resolveMinutes: 240,
      closeMinutes: 480,
    },
    nonBusinessHoursConfig: {
      firstResponseMinutes: 60,
      firstHandleMinutes: 120,
      resolveMinutes: 480,
      closeMinutes: 960,
    },
  }
}

describe('SLA — addBusinessMinutes', () => {
  it('adds minutes within the same business day', () => {
    // Monday 2026-04-20 10:00 UTC + 60 min → 11:00
    const start = new Date(Date.UTC(2026, 3, 20, 10, 0, 0))
    const out = addBusinessMinutes(start, 60, BUSINESS_HOURS_UTC)
    expect(out.getUTCHours()).toBe(11)
    expect(out.getUTCDate()).toBe(20)
  })

  it('rolls to next business day if minutes overflow end-of-day', () => {
    // Monday 17:30 + 60 min (30 min left today, 30 min tomorrow) → Tuesday 09:30
    const start = new Date(Date.UTC(2026, 3, 20, 17, 30, 0))
    const out = addBusinessMinutes(start, 60, BUSINESS_HOURS_UTC)
    expect(out.getUTCDate()).toBe(21)
    expect(out.getUTCHours()).toBe(9)
    expect(out.getUTCMinutes()).toBe(30)
  })

  it('skips weekends', () => {
    // Friday 17:00 + 90 min (60 min left Fri, 30 more Mon) → Monday 09:30
    const friday5pm = new Date(Date.UTC(2026, 3, 24, 17, 0, 0))
    const out = addBusinessMinutes(friday5pm, 90, BUSINESS_HOURS_UTC)
    expect(out.getUTCDay()).toBe(1) // Monday
    expect(out.getUTCHours()).toBe(9)
    expect(out.getUTCMinutes()).toBe(30)
  })

  it('returns start unchanged when minutes <= 0', () => {
    const start = new Date(Date.UTC(2026, 3, 20, 10, 0, 0))
    expect(addBusinessMinutes(start, 0, BUSINESS_HOURS_UTC).getTime()).toBe(start.getTime())
  })
})

describe('SLA — businessMinutesBetween', () => {
  it('同一工作日内直接相减', () => {
    const a = new Date(Date.UTC(2026, 3, 20, 10, 0, 0))
    const b = new Date(Date.UTC(2026, 3, 20, 12, 30, 0))
    expect(businessMinutesBetween(a, b, BUSINESS_HOURS_UTC)).toBe(150)
  })

  it('跨周末只数工作时段', () => {
    const fri = new Date(Date.UTC(2026, 3, 24, 17, 0, 0))
    const mon = new Date(Date.UTC(2026, 3, 27, 11, 0, 0))
    expect(businessMinutesBetween(fri, mon, BUSINESS_HOURS_UTC)).toBe(180)
  })

  it('与 addBusinessMinutes 互逆', () => {
    const start = new Date(Date.UTC(2026, 3, 24, 16, 0, 0))
    const due = addBusinessMinutes(start, 1000, BUSINESS_HOURS_UTC)
    expect(businessMinutesBetween(start, due, BUSINESS_HOURS_UTC)).toBe(1000)
  })

  it('end 早于 start 返回 0', () => {
    const a = new Date(Date.UTC(2026, 3, 20, 12, 0, 0))
    expect(businessMinutesBetween(a, new Date(a.getTime() - 1), BUSINESS_HOURS_UTC)).toBe(0)
  })
})

describe('SLA — buildSlaStatus', () => {
  it('emits ISO due dates for each milestone', () => {
    const createdAt = new Date(Date.UTC(2026, 3, 20, 10, 0, 0)) // Mon 10:00 UTC
    const status = buildSlaStatus(ruleFixture(), createdAt)

    expect(status.slaRuleId).toBe('rule-1')
    expect(status.attachedAt).toBe(createdAt.toISOString())
    expect(status.firstResponseDue).not.toBeNull()
    expect(status.firstHandleDue).not.toBeNull()
    expect(status.resolveDue).not.toBeNull()
    expect(status.closeDue).not.toBeNull()
    expect(status.breached).toBe(false)
    expect(status.breachedNodes).toEqual([])
    expect(status.pausedAt).toBeNull()
    expect(status.totalPausedMs).toBe(0)
  })

  it('skips a node whose configured minutes is 0', () => {
    const rule = ruleFixture()
    rule.businessHoursConfig.closeMinutes = 0
    const status = buildSlaStatus(rule, new Date(Date.UTC(2026, 3, 20, 10, 0, 0)))
    expect(status.closeDue).toBeNull()
  })
})

// Helper to build a minimal status-in-progress for milestone / breach tests.
function statusAt(createdAt: Date): SlaStatus {
  return buildSlaStatus(ruleFixture(), createdAt)
}

describe('SLA — updateSlaMilestone', () => {
  const created = new Date(Date.UTC(2026, 3, 20, 10, 0, 0))

  it('records firstResponseAt when leaving NEW', () => {
    const s = statusAt(created)
    const later = new Date(created.getTime() + 5 * 60_000)
    const next = updateSlaMilestone(s, 'NEW', 'TRIAGE', later)
    expect(next.firstResponseAt).toBe(later.toISOString())
  })

  it('公开回复已记过首响：离开 NEW / 进入处理都不覆盖它（markFirstResponse 幂等）', () => {
    const repliedAt = new Date(created.getTime() + 2 * 60_000)
    const s = markFirstResponse(statusAt(created), repliedAt)
    expect(s.firstResponseAt).toBe(repliedAt.toISOString())
    expect(markFirstResponse(s, new Date(created.getTime() + 9 * 60_000))).toBe(s)
    const later = new Date(created.getTime() + 20 * 60_000)
    expect(updateSlaMilestone(s, 'NEW', 'TRIAGE', later).firstResponseAt).toBe(repliedAt.toISOString())
    const handled = updateSlaMilestone(s, 'NEW', 'IN_PROGRESS', later)
    expect(handled.firstResponseAt).toBe(repliedAt.toISOString())
    expect(handled.firstHandleAt).toBe(later.toISOString())
  })

  it('records firstHandleAt + firstResponseAt when entering IN_PROGRESS fresh', () => {
    const s = statusAt(created)
    const later = new Date(created.getTime() + 20 * 60_000)
    const next = updateSlaMilestone(s, 'NEW', 'IN_PROGRESS', later)
    expect(next.firstHandleAt).toBe(later.toISOString())
    expect(next.firstResponseAt).toBe(later.toISOString())
  })

  it('records resolvedAt on RESOLVED and closedAt on CLOSED', () => {
    const s = statusAt(created)
    const t1 = new Date(created.getTime() + 30 * 60_000)
    const t2 = new Date(created.getTime() + 60 * 60_000)
    const afterResolve = updateSlaMilestone(s, 'IN_PROGRESS', 'RESOLVED', t1)
    expect(afterResolve.resolvedAt).toBe(t1.toISOString())
    const afterClose = updateSlaMilestone(afterResolve, 'RESOLVED', 'CLOSED', t2)
    expect(afterClose.closedAt).toBe(t2.toISOString())
  })

  it('pauses on PENDING and extends due dates on resume', () => {
    const s = statusAt(created)
    const t1 = new Date(created.getTime() + 10 * 60_000)
    const paused = updateSlaMilestone(s, 'IN_PROGRESS', 'PENDING', t1)
    expect(paused.pausedAt).toBe(t1.toISOString())
    expect(paused.resolveDue).toBe(s.resolveDue) // still the original due while paused

    // Resume 30 minutes later → all unfinished dues shift by +30min
    const pauseMs = 30 * 60_000
    const t2 = new Date(t1.getTime() + pauseMs)
    const resumed = updateSlaMilestone(paused, 'PENDING', 'IN_PROGRESS', t2)
    expect(resumed.pausedAt).toBeNull()
    expect(resumed.totalPausedMs).toBe(pauseMs)

    const originalResolveMs = new Date(s.resolveDue!).getTime()
    const resumedResolveMs = new Date(resumed.resolveDue!).getTime()
    expect(resumedResolveMs - originalResolveMs).toBe(pauseMs)
  })

  it('带规则时按工作时间恢复：跨周末暂停不把周末算进顺延', () => {
    // 周五 16:00 建单，resolve 240 分钟 → 周五剩 2h + 周一 2h = 周一 11:00
    const fri = new Date(Date.UTC(2026, 3, 24, 16, 0, 0))
    const s = statusAt(fri)
    expect(s.resolveDue).toBe(new Date(Date.UTC(2026, 3, 27, 11, 0, 0)).toISOString())

    // 周五 17:00 暂停（剩 180 工作分钟），周一 14:00 恢复：自然时长 69h
    const pauseAt = new Date(Date.UTC(2026, 3, 24, 17, 0, 0))
    const resumeAt = new Date(Date.UTC(2026, 3, 27, 14, 0, 0))
    const paused = updateSlaMilestone(s, 'IN_PROGRESS', 'PENDING', pauseAt, ruleFixture())
    const resumed = updateSlaMilestone(paused, 'PENDING', 'IN_PROGRESS', resumeAt, ruleFixture())
    // 正确：周一 14:00 + 180 工作分钟 = 周一 17:00；按自然时间会是周四 08:00
    expect(resumed.resolveDue).toBe(new Date(Date.UTC(2026, 3, 27, 17, 0, 0)).toISOString())
    expect(resumed.totalPausedMs).toBe(resumeAt.getTime() - pauseAt.getTime())
  })

  it('暂停时已超期的节点恢复后不顺延', () => {
    const s = statusAt(created)
    const pauseAt = new Date(new Date(s.firstResponseDue!).getTime() + 60_000)
    const paused = updateSlaMilestone(s, 'IN_PROGRESS', 'PENDING', pauseAt, ruleFixture())
    const resumed = updateSlaMilestone(paused, 'PENDING', 'IN_PROGRESS', new Date(pauseAt.getTime() + 3_600_000), ruleFixture())
    expect(resumed.firstResponseDue).toBe(s.firstResponseDue)
  })

  it('REOPENED 清 resolvedAt/closedAt，从重开时刻重算解决与关闭截止点', () => {
    const s = statusAt(created)
    const resolved = updateSlaMilestone(s, 'IN_PROGRESS', 'RESOLVED', new Date(created.getTime() + 60_000))
    const closed = updateSlaMilestone(resolved, 'RESOLVED', 'CLOSED', new Date(created.getTime() + 120_000))
    const withBreach = { ...closed, breached: true, breachedNodes: ['resolve'], warnedNodes: ['close'] }

    const reopenAt = new Date(Date.UTC(2026, 3, 21, 10, 0, 0))
    const reopened = updateSlaMilestone(withBreach, 'CLOSED', 'REOPENED', reopenAt, ruleFixture())
    expect(reopened.resolvedAt).toBeNull()
    expect(reopened.closedAt).toBeNull()
    expect(reopened.resolveDue).toBe(addBusinessMinutes(reopenAt, 240, BUSINESS_HOURS_UTC).toISOString())
    expect(reopened.closeDue).toBe(addBusinessMinutes(reopenAt, 480, BUSINESS_HOURS_UTC).toISOString())
    expect(reopened.breachedNodes).toEqual([])
    expect(reopened.breached).toBe(false)
    expect(reopened.warnedNodes).toEqual([])
  })

  it('does not re-record firstResponseAt if already set', () => {
    const s = statusAt(created)
    const t1 = new Date(created.getTime() + 5 * 60_000)
    const afterFirst = updateSlaMilestone(s, 'NEW', 'TRIAGE', t1)
    const t2 = new Date(t1.getTime() + 5 * 60_000)
    const afterSecond = updateSlaMilestone(afterFirst, 'TRIAGE', 'IN_PROGRESS', t2)
    expect(afterSecond.firstResponseAt).toBe(t1.toISOString())
  })
})

describe('SLA — detectBreaches', () => {
  const created = new Date(Date.UTC(2026, 3, 20, 10, 0, 0))

  it('returns empty when nothing is overdue', () => {
    const s = statusAt(created)
    const breaches = detectBreaches(s, new Date(created.getTime() + 10 * 60_000))
    expect(breaches).toEqual([])
  })

  it('reports a breach once a due time has passed without completion', () => {
    const s = statusAt(created) // firstResponseDue = +30 min of business time
    const future = new Date(new Date(s.firstResponseDue!).getTime() + 60_000) // 1 min past due
    const breaches = detectBreaches(s, future)
    const nodes = breaches.map((b) => b.node)
    expect(nodes).toContain('firstResponse')
  })

  it('skips nodes already completed', () => {
    const s = statusAt(created)
    const completedEarly = new Date(created.getTime() + 5 * 60_000)
    const withResponse = updateSlaMilestone(s, 'NEW', 'TRIAGE', completedEarly)
    const future = new Date(new Date(s.firstResponseDue!).getTime() + 60_000)
    const nodes = detectBreaches(withResponse, future).map((b) => b.node)
    expect(nodes).not.toContain('firstResponse')
  })

  it('returns nothing while SLA is paused', () => {
    const s = statusAt(created)
    const paused = updateSlaMilestone(s, 'IN_PROGRESS', 'PENDING', new Date(created.getTime() + 5 * 60_000))
    const future = new Date(new Date(s.firstResponseDue!).getTime() + 60 * 60_000)
    expect(detectBreaches(paused, future)).toEqual([])
  })

  // 巡检游标分批依赖此去重：已记录的违约节点不能再次上报，
  // 否则下一轮重扫会重复建 SlaBreach / 重复通知。
  it('does not re-report a node already in breachedNodes', () => {
    const s = { ...statusAt(created), breachedNodes: ['firstResponse'] }
    const future = new Date(new Date(s.firstResponseDue!).getTime() + 60_000)
    const nodes = detectBreaches(s, future).map((b) => b.node)
    expect(nodes).not.toContain('firstResponse')
  })
})

describe('SLA — detectUpcomingBreaches', () => {
  const created = new Date(Date.UTC(2026, 3, 20, 10, 0, 0))

  it('flags a node when "now" is within the warning window of the due date', () => {
    const s = statusAt(created)
    const warningMin = 10
    // Move clock to 5 min before firstResponseDue — inside the 10-min warning window.
    const near = new Date(new Date(s.firstResponseDue!).getTime() - 5 * 60_000)
    const upcoming = detectUpcomingBreaches(s, warningMin, near)
    expect(upcoming).toContain('firstResponse')
  })

  it('does not flag a node outside the warning window', () => {
    const s = statusAt(created)
    const far = new Date(new Date(s.firstResponseDue!).getTime() - 120 * 60_000)
    expect(detectUpcomingBreaches(s, 10, far)).not.toContain('firstResponse')
  })
})

// ---------- 跨夏令时的工作时间推进 ----------

// America/New_York：2026-03-08(周日) 02:00 本地时间进入 EDT（UTC-5 → UTC-4）。
//
// 原实现用「推进前」那一刻的 UTC 偏移，去还原「推进后」（次日）的墙上时间；
// 只要切换点落在这两天之间，结果就整整差一小时。
//
// 关键在于必须让**切换后的那天本身是工作日**：如果它是休息日，循环下一轮会从
// 真实时刻重新读墙上时间，一小时的偏差被顺手抹平（周一~周五的排班就是这样，
// 所以这个 bug 用默认排班测不出来）。这里用周日~周四的排班（中东地区常见），
// 让周日 03-08 直接成为目标工作日，偏差无处可藏。
const BUSINESS_HOURS_NY = {
  workDays: [0, 1, 2, 3, 4],
  startTime: '09:00',
  endTime: '17:00',
  timezone: 'America/New_York',
  holidays: [],
}

describe('SLA — addBusinessMinutes 跨夏令时', () => {
  /** 断言 due 落在目标时区的某个墙上时间点 */
  function wallClockIn(d: Date, timeZone: string) {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d)
  }

  it('从切换前一天的休息日推进到切换当天的工作日，落在 09:30 而不是 10:30', () => {
    // 2026-03-07(周六，非工作日) 18:00 EST = 2026-03-07T23:00Z。
    // 下一个工作时段是 2026-03-08(周日) 09:00 EDT —— 其间跨过 02:00 的夏令时切换。
    const start = new Date('2026-03-07T23:00:00Z')
    const due = addBusinessMinutes(start, 30, BUSINESS_HOURS_NY)

    // 旧实现在这里给出 03/08 10:30（14:30Z）—— 整整晚一小时。
    expect(wallClockIn(due, 'America/New_York')).toBe('03/08/2026, 09:30')
    expect(due.toISOString()).toBe('2026-03-08T13:30:00.000Z')
  })

  it('夏令时当天、营业开始前起算，60 个工作分钟落在 10:00 而不是 11:00', () => {
    // 2026-03-08 01:30 EST = 06:30Z。09:00–17:00，中间 02:00 跳进 EDT。
    // 旧实现把 01:30 到 09:00 的墙上分钟数直接加到 UTC 上，截止变成 11:00 EDT。
    const start = new Date('2026-03-08T06:30:00.000Z')
    const hours = { ...BUSINESS_HOURS_NY, endTime: '18:00' }
    const due = addBusinessMinutes(start, 60, hours)
    expect(wallClockIn(due, 'America/New_York')).toBe('03/08/2026, 10:00')
    expect(due.toISOString()).toBe('2026-03-08T14:00:00.000Z')
    expect(businessMinutesBetween(start, due, hours)).toBe(60)
  })

  it('切换后同一工作日内的推进不受影响', () => {
    // 2026-03-09(周一) 10:00 EDT = 14:00Z，工作时间内，加 60 分钟就是 11:00 EDT
    const start = new Date('2026-03-09T14:00:00Z')
    const due = addBusinessMinutes(start, 60, BUSINESS_HOURS_NY)
    expect(wallClockIn(due, 'America/New_York')).toBe('03/09/2026, 11:00')
  })

  it('秋季回拨（EDT → EST）同样正确', () => {
    // 2026-11-01(周日) 02:00 回拨到 EST。周六 18:00 EDT = 22:00Z 起算，
    // 目标是周日 09:00 EST = 14:00Z（若沿用 EDT 偏移会算成 13:00Z）。
    const start = new Date('2026-10-31T22:00:00Z')
    const due = addBusinessMinutes(start, 30, BUSINESS_HOURS_NY)

    expect(wallClockIn(due, 'America/New_York')).toBe('11/01/2026, 09:30')
    expect(due.toISOString()).toBe('2026-11-01T14:30:00.000Z')
  })
})
