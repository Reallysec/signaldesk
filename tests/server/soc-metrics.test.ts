// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { Prisma } from '@prisma/client'

/**
 * SOC 运营指标（server/services/soc/metrics）：
 *  - 汇总纯函数（一致率、抽检、处置误封、百分比）
 *  - CSV 防公式注入（规则名来自 SIEM，外部可控）
 *  - 每条聚合 SQL 都带 tenantId；工单类聚合都带查看者的可见范围
 *  - 路由：时间窗校验、CSV 输出
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const queryRaw = vi.fn(async (..._args: any[]): Promise<any[]> => [])
/** $queryRaw 是模板标签：拿到的是 (strings, ...values)，拼回 Prisma.Sql 才看得到展开后的 SQL 与参数 */
const sqlOf = (args: any[]): Prisma.Sql => Prisma.sql(args[0], ...args.slice(1))
vi.mock('../../server/lib/prisma', () => ({ prisma: { $queryRaw: queryRaw } }))
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', 't1')
    c.set('user', { userId: 'u1', name: 'L1', role: 'L1_ANALYST', tenantId: 't1' })
    await next()
  },
}))
vi.mock('../../server/services/access-scope', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    ticketScopeFor: vi.fn(async (user: any) => ({ scope: 'OWN', user, where: { createdById: user.userId } })),
  }
})

const {
  computeSocMetrics,
  socMetricsToCsv,
  summarizeAiAgreement,
  summarizeReviews,
  summarizeActions,
  pct,
} = await import('../../server/services/soc/metrics/service')
const { metricsRoutes, resolveWindow } = await import('../../server/services/soc/metrics/routes')

const app = new Hono()
app.route('/api/soc/metrics', metricsRoutes)
app.onError((err, c) => c.json({ message: err.message }, err instanceof HTTPException ? err.status : 500))

beforeEach(() => {
  queryRaw.mockReset()
  queryRaw.mockResolvedValue([])
})

describe('汇总纯函数', () => {
  it('pct：分母为 0 给 null，不给 0%', () => {
    expect(pct(0, 0)).toBeNull()
    expect(pct(1, 3)).toBe(33.3)
  })

  it('一致率：UNDETERMINED 进分母、不可比的不进', () => {
    const s = summarizeAiAgreement([
      { verdict: 'TRUE_POSITIVE', humanVerdict: 'TRUE_POSITIVE', n: 6 },
      { verdict: 'FALSE_POSITIVE', humanVerdict: 'BENIGN_TRUE_POSITIVE', n: 2 },
      { verdict: 'TRUE_POSITIVE', humanVerdict: 'FALSE_POSITIVE', n: 1 },
      { verdict: 'UNDETERMINED', humanVerdict: 'TRUE_POSITIVE', n: 1 },
      { verdict: 'TRUE_POSITIVE', humanVerdict: 'OPS_RESOLVED', n: 5 },
    ])
    expect(s).toMatchObject({ judged: 15, agree: 8, disagree: 1, undetermined: 1, notComparable: 5, agreementRate: 80 })
    expect(s.matrix.TRUE_POSITIVE).toEqual({ TRUE_POSITIVE: 6, FALSE_POSITIVE: 1, OPS_RESOLVED: 5 })
  })

  it('抽检正确率：部分正确不算正确', () => {
    expect(summarizeReviews([
      { reviewResult: 'CORRECT', n: 9 },
      { reviewResult: 'PARTIAL', n: 1 },
    ])).toEqual({ total: 10, correct: 9, partial: 1, wrong: 0, correctRate: 90 })
  })

  it('处置：驳回、超时、误封率', () => {
    const s = summarizeActions(
      [
        { status: 'REJECTED', n: 2 },
        { status: 'EXPIRED', n: 1 },
        { status: 'ROLLED_BACK', n: 4 },
        { status: 'SHADOW', n: 10 },
      ],
      { executed: 8, executedWithTtl: 4, rolledBackEarly: 1, manualRevoked: 2 }
    )
    expect(summarizeActions([], { executed: 1, executedWithTtl: 1, rolledBackEarly: 2, manualRevoked: 0 }).misblockRate).toBe(100)
    // 误封率分母只算带 TTL 的动作；无 TTL 的人工撤销单列
    expect(s).toMatchObject({
      total: 17, rejected: 2, expired: 1, rolledBack: 4, shadow: 10, executed: 8,
      rolledBackEarly: 1, manualRevoked: 2, misblockRate: 25,
    })
  })
})

describe('computeSocMetrics', () => {
  it('每条 SQL 都带 tenantId；工单类聚合带查看者的范围条件', async () => {
    const scope = { scope: 'OWN' as const, user: { userId: 'u9' }, where: { createdById: 'u9' } }
    await computeSocMetrics('t1', new Date('2026-10-01'), new Date('2026-10-22'), scope)
    expect(queryRaw.mock.calls.length).toBeGreaterThanOrEqual(12)
    let scoped = 0
    for (const call of queryRaw.mock.calls) {
      const sql = sqlOf(call as any[])
      expect(sql.sql).toContain('"tenantId"')
      expect(sql.values).toContain('t1')
      if (sql.sql.includes('"createdById"')) {
        expect(sql.values).toContain('u9')
        scoped++
      }
    }
    // 只有告警总量那一条不套范围（告警全租户可见）
    expect(scoped).toBe(queryRaw.mock.calls.length - 1)
  })

  it('误封口径：只数有 TTL 且到期前撤销的；排除只释放本工单、熔断兜底；继承行只从执行数里去重', async () => {
    await computeSocMetrics('t1', new Date('2026-10-01'), new Date('2026-10-22'))
    const sql = queryRaw.mock.calls.map((c) => sqlOf(c as any[]).sql).find((s) => s.includes('manual_revoked'))!
    expect(sql).toContain('r."rollbackAt" IS NOT NULL AND r."rolledBackAt" < r."rollbackAt"')
    expect(sql).toContain("COALESCE(r.\"result\"->>'releasedOnly', '') <> 'true'")
    // 只数人撤的：forced（熔断 / 兜底）与 expiry（到期任务，延期后可能早于改过的 rollbackAt）都不算
    expect(sql).toContain("COALESCE(r.\"result\"->>'rollbackKind', 'manual') = 'manual'")
    // 继承行排除只出现在两个执行计数里
    expect(sql.split("? 'inheritedFrom'").length - 1).toBe(2)
  })

  it('结案码分布与误报率：分母只算有码的结案', async () => {
    queryRaw.mockImplementation(async (...args: any[]) => {
      if (sqlOf(args).sql.includes('"closureCode"::text AS code')) {
        return [
          { code: 'FALSE_POSITIVE', n: 3 },
          { code: 'TRUE_POSITIVE', n: 1 },
          { code: null, n: 6 },
        ]
      }
      return []
    })
    const m = await computeSocMetrics('t1', new Date('2026-10-01'), new Date('2026-10-22'))
    expect(m.tickets.closed).toBe(10)
    expect(m.tickets.byClosureCode).toEqual({ FALSE_POSITIVE: 3, TRUE_POSITIVE: 1, UNSET: 6 })
    expect(m.tickets.falsePositiveRate).toBe(75)
    expect(m.tickets.mttaMinutes).toBeNull()
    expect(m.alerts.ticketRate).toBeNull()
  })
})

describe('CSV', () => {
  it('规则名里的公式前缀被转义', async () => {
    queryRaw.mockImplementation(async (...args: any[]) =>
      sqlOf(args).sql.includes('a."ruleName"') ? [{ key: '=HYPERLINK("http://x")', total: 2, with_ticket: 1, fp: 0 }] : []
    )
    const m = await computeSocMetrics('t1', new Date('2026-10-01'), new Date('2026-10-22'))
    const csv = socMetricsToCsv(m, '2026-10-22T00:00:00.000Z')
    expect(csv.split('\n')[0]).toBe('Section,Metric,Value')
    expect(csv).toContain(`"'=HYPERLINK(""http://x"") / total",2`)
    expect(csv).not.toMatch(/(^|,)=HYPERLINK/m)
  })
})

describe('路由', () => {
  it('缺省最近 30 天；from 晚于 to、超过一年 → 400', () => {
    const now = new Date('2026-10-22T00:00:00.000Z')
    expect(resolveWindow({}, now).start.toISOString()).toBe('2026-09-22T00:00:00.000Z')
    expect(() => resolveWindow({ from: new Date('2026-10-23'), to: now }, now)).toThrow('开始时间不能晚于结束时间')
    expect(() => resolveWindow({ from: new Date('2025-01-01'), to: now }, now)).toThrow('统计时间范围不能超过一年')
  })

  it('JSON 与 CSV；非法时间 400', async () => {
    const res = await app.request('/api/soc/metrics?from=2026-10-01T00:00:00Z&to=2026-10-22T00:00:00Z')
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.period.start).toBe('2026-10-01T00:00:00.000Z')

    const csv = await app.request('/api/soc/metrics?format=csv')
    expect(csv.status).toBe(200)
    expect(csv.headers.get('content-type')).toContain('text/csv')
    expect(csv.headers.get('content-disposition')).toContain('signaldesk-soc-metrics-')

    expect((await app.request('/api/soc/metrics?from=not-a-date')).status).toBe(400)
  })
})
