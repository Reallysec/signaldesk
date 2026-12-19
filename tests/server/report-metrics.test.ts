// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'

import { computeSlaComplianceRate, metricsToCsv, periodFor } from '../../server/services/report-metrics'

/**
 * 报表指标口径（services/report-metrics.ts）的纯函数部分：时间窗口与 CSV 序列化。
 * 仪表盘的月报导出与定时报告共用这一份，所以留在核心测试里。
 * 报告生成与投递的测试在 tests/ee/report.test.ts。
 */

const SAMPLE = {
  period: { start: '2026-01-01T00:00:00.000Z', end: '2026-01-08T00:00:00.000Z' },
  tickets: {
    totalCreated: 3,
    totalResolved: 1,
    totalClosed: 0,
    byPriority: { P1: 2, P3: 1 },
    byStatus: { NEW: 3 },
    avgResolutionMinutes: 42,
    slaComplianceRate: 66.67,
    topCategories: [{ category: '钓鱼, 邮件', count: 2 }],
  },
  alerts: { totalReceived: 5, bySeverity: { HIGH: 5 } },
}

describe('时间窗口', () => {
  const now = new Date('2026-03-15T12:00:00.000Z')
  it('日/周/月的口径与既有 dashboard 报表一致（从 now 往回推）', () => {
    expect(periodFor('DAILY', now).start.toISOString()).toBe('2026-03-14T12:00:00.000Z')
    expect(periodFor('WEEKLY', now).start.toISOString()).toBe('2026-03-08T12:00:00.000Z')
    expect(periodFor('MONTHLY', now).start.toISOString()).toBe('2026-02-13T12:00:00.000Z')
    expect(periodFor('DAILY', now).end).toBe(now)
  })
  it('不改动传入的 now', () => {
    const before = now.getTime()
    periodFor('MONTHLY', now)
    expect(now.getTime()).toBe(before)
  })
})

describe('CSV 序列化', () => {
  const csv = metricsToCsv('WEEKLY', SAMPLE as never, '2026-01-08T01:00:00.000Z')

  it('表头与各段落齐全', () => {
    expect(csv.split('\n')[0]).toBe('Section,Metric,Value')
    expect(csv).toContain('Tickets,Total Created,3')
    expect(csv).toContain('Tickets,SLA Compliance Rate (%),66.67')
    expect(csv).toContain('Tickets By Priority,P1,2')
    expect(csv).toContain('Alerts By Severity,HIGH,5')
  })

  it('含逗号的分类名被正确转义，不把列错开', () => {
    const line = csv.split('\n').find((l) => l.startsWith('Top Categories'))!
    expect(line).toBe('Top Categories,"钓鱼, 邮件",2')
    // 每一行都应该正好是 3 列（转义生效的判据）
    for (const l of csv.split('\n')) {
      const cells = l.match(/(".*?"|[^,]*)(,|$)/g)!.filter((x) => x !== '')
      expect(cells.length).toBe(3)
    }
  })

  it('引号被按 CSV 规则加倍', () => {
    const withQuote = metricsToCsv(
      'WEEKLY',
      { ...SAMPLE, tickets: { ...SAMPLE.tickets, topCategories: [{ category: 'a"b', count: 1 }] } } as never,
      'x'
    )
    expect(withQuote).toContain('Top Categories,"a""b",1')
  })
})

describe('SLA 合规率（按违约工单张数）', () => {
  it('分子是去重后的违约工单数', () => {
    expect(computeSlaComplianceRate(3, 1)).toBeCloseTo(66.67, 2)
    expect(computeSlaComplianceRate(2, 1)).toBe(50)
  })
  it('无工单按 100%，任何输入都夹在 [0, 100]', () => {
    expect(computeSlaComplianceRate(0, 0)).toBe(100)
    // 旧口径把违约记录数当分子，2 张单 3 条记录会算成 -50%
    expect(computeSlaComplianceRate(2, 3)).toBe(0)
    expect(computeSlaComplianceRate(2, -1)).toBe(100)
  })
})
