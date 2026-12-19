// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import {
  fillDays,
  fillHours,
  parseDashboardRange,
  percentChange,
  type DashboardTrends,
} from '@/features/dashboard/api'
import { dashboardMetrics, rangeLabel } from '@/features/dashboard/metrics'

/**
 * 仪表盘时间范围：URL 解析、补零、对比百分比与 KPI 卡的口径标注。
 * 后端两段的截取（等长、截到同一时刻）在 tests/server/dashboard-trends.test.ts 走真库。
 */

const t = (key: string, ...args: string[]) => (args.length ? `${key}(${args.join(',')})` : key)

function trendsWith(days: number, current: [number, number, number], previous: [number, number, number]): DashboardTrends {
  const counts = ([ticketsCreated, alertsReceived, criticalAlerts]: [number, number, number]) => ({
    ticketsCreated, alertsReceived, criticalAlerts, start: '', end: '',
  })
  return {
    tickets: [],
    alerts: [],
    period: {
      days, timezone: 'Asia/Shanghai', today: '2026-11-16', hour: 9,
      current: counts(current), previous: counts(previous),
    },
  }
}

describe('parseDashboardRange', () => {
  it('认得四档，其余一律回默认 30 天', () => {
    expect(parseDashboardRange('today')).toBe('today')
    expect(parseDashboardRange('7d')).toBe('7d')
    expect(parseDashboardRange('90d')).toBe('90d')
    expect(parseDashboardRange('30d')).toBe('30d')
    expect(parseDashboardRange(undefined)).toBe('30d')
    expect(parseDashboardRange('365d')).toBe('30d')
    expect(parseDashboardRange(7)).toBe('30d')
  })
})

describe('fillDays', () => {
  it('按传入的 today 锚定，补齐连续 N 天并保留已有点', () => {
    const out = fillDays(
      [{ date: '2026-11-15', created: 3, resolved: 1 }],
      3,
      { created: 0, resolved: 0 },
      '2026-11-16'
    )
    expect(out.map((p) => p.date)).toEqual(['2026-11-14', '2026-11-15', '2026-11-16'])
    expect(out[1].created).toBe(3)
    expect(out[2].created).toBe(0)
  })

  it('兼容旧后端的完整 ISO 时间', () => {
    const out = fillDays([{ date: '2026-11-16T00:00:00.000Z', n: 2 }], 1, { n: 0 }, '2026-11-16')
    expect(out[0].n).toBe(2)
  })

  it('跨月往回数日子不出错', () => {
    const out = fillDays([], 3, { n: 0 }, '2026-03-01')
    expect(out.map((p) => p.date)).toEqual(['2026-02-27', '2026-02-28', '2026-03-01'])
  })
})

describe('fillHours', () => {
  it('24 个桶；已过的小时缺数补零，未到的小时是 null', () => {
    const out = fillHours([{ hour: '2026-11-16T08', created: 4, resolved: 2 }], '2026-11-16', 9)
    expect(out).toHaveLength(24)
    expect(out[0]).toEqual({ hour: 0, created: 0, resolved: 0 })
    expect(out[8]).toEqual({ hour: 8, created: 4, resolved: 2 })
    expect(out[9].created).toBe(0)
    expect(out[10].created).toBeNull()
    expect(out[23].resolved).toBeNull()
  })

  it('昨天同一小时的数不会被当成今天', () => {
    const out = fillHours([{ hour: '2026-11-15T08', created: 9, resolved: 0 }], '2026-11-16', 9)
    expect(out[8].created).toBe(0)
  })
})

describe('percentChange', () => {
  it('上一周期为 0 时不给百分比', () => {
    expect(percentChange(5, 0)).toBeNull()
    expect(percentChange(0, 0)).toBeNull()
  })
  it('正常相除', () => {
    expect(percentChange(15, 10)).toBe(50)
    expect(percentChange(5, 10)).toBe(-50)
  })
})

describe('dashboardMetrics 口径', () => {
  it('存量卡标「当前」且主值不带徽章；流量数字与徽章在对比行', () => {
    const [open, sla, unprocessed, critical] = dashboardMetrics(undefined, trendsWith(7, [12, 30, 3], [8, 40, 0]), t)
    for (const card of [open, sla, unprocessed]) {
      expect(card.scope).toBe('dashboard.current')
      expect(card.badge).toBe('')
    }
    expect(open.comparisonLabel).toBe('dashboard.createdIn(dashboard.range.lastDays(7))')
    expect(open.comparisonValue).toBe('12')
    expect(open.comparisonBadge?.badge).toBe('+50.0%')
    expect(open.comparisonBadge?.title).toBe('dashboard.vsPreviousDays(7)')
    expect(unprocessed.comparisonValue).toBe('30')
    expect(unprocessed.comparisonBadge?.badge).toBe('-25.0%')
    expect(sla.comparisonBadge).toBeUndefined()

    // 严重告警卡是流量：标范围，上一周期 0 时不放徽章，标题不被徽章说明盖掉
    expect(critical.title).toBe('dashboard.criticalAlerts')
    expect(critical.scope).toBe('dashboard.range.lastDays(7)')
    expect(critical.valueBold).toBe('3')
    expect(critical.badge).toBe('')
  })

  it('今天那一档对比的是昨天同一时刻之前', () => {
    const [open, , , critical] = dashboardMetrics(undefined, trendsWith(1, [4, 10, 2], [2, 10, 1]), t)
    expect(open.comparisonLabel).toBe('dashboard.createdIn(dashboard.range.today)')
    expect(open.comparisonBadge?.title).toBe('dashboard.vsYesterday')
    expect(critical.badge).toBe('+100.0%')
    expect(critical.badgeTitle).toBe('dashboard.vsYesterday')
    expect(critical.title).toBe('dashboard.criticalAlerts')
  })

  it('没有 period（旧后端 / 未加载）时不编数字', () => {
    const [open, , , critical] = dashboardMetrics(undefined, undefined, t)
    expect(open.comparisonValue).toBe('—')
    expect(open.comparisonBadge).toBeUndefined()
    expect(critical.valueBold).toBe('—')
    expect(critical.badge).toBe('')
  })

  it('rangeLabel', () => {
    expect(rangeLabel(1, t)).toBe('dashboard.range.today')
    expect(rangeLabel(90, t)).toBe('dashboard.range.lastDays(90)')
  })
})
