// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * H5(d) / N1 / N2 维护窗口 / 静默结束后的「期间被压制的 HIGH+ 告警」摘要（从规则表出发）：
 *  - 规则还在生效 / 本次结束已经报过：不发
 *  - 结束了、期间有 HIGH+：发给创建人 + SOC 主管（去重）；都没有时发给 OPS_ADMIN 兜底
 *  - 游标推进与写通知在同一事务里；游标没抢到（别的实例先推进了）不重复发
 *  - 周期窗口按「最近一次已结束的时段」报
 *  - 告警查询按 tenantId + suppressRuleId + severity，且限定在 (游标, 结束] 之间
 */
const h = vi.hoisted(() => ({
  windows: [] as any[],
  silences: [] as any[],
  count: 0,
  claim: 1,
  usersByRole: {} as Record<string, any[]>,
  notifications: [] as any[],
  claims: [] as any[],
  alertWheres: [] as any[],
  txCount: 0,
}))

vi.mock('../../server/lib/prisma', () => {
  const prisma: any = {
    alert: {
      count: vi.fn(async (args: any) => {
        h.alertWheres.push(args.where)
        return h.count
      }),
      findMany: vi.fn(async () => [
        { title: 'Gateway 5xx spike', severity: 'CRITICAL', hostnames: ['gw-01'] },
        { title: 'RDS failover', severity: 'HIGH', hostnames: [] },
      ]),
    },
    maintenanceWindow: {
      findMany: vi.fn(async () => h.windows),
      updateMany: vi.fn(async (args: any) => {
        h.claims.push(args)
        return { count: h.claim }
      }),
    },
    alertSilence: {
      findMany: vi.fn(async () => h.silences),
      updateMany: vi.fn(async (args: any) => {
        h.claims.push(args)
        return { count: h.claim }
      }),
    },
    user: { findMany: vi.fn(async (args: any) => h.usersByRole[args.where.role] ?? []) },
    notification: {
      createMany: vi.fn(async (args: any) => {
        h.notifications.push(...args.data)
        return { count: args.data.length }
      }),
    },
    $transaction: vi.fn(async (fn: any) => {
      h.txCount++
      return fn(prisma)
    }),
  }
  return { prisma }
})
vi.mock('../../server/lib/event-bus', () => ({ eventBus: { emit: vi.fn() } }))

const { sweepSuppressionSummaries } = await import('../../server/services/alert-suppression-summary')

const HOUR = 3_600_000
const now = new Date('2026-10-25T06:00:00Z')
const oneOff = (over: Record<string, unknown> = {}) => ({
  id: 'mw-1', tenantId: 't1', name: '周日变更', createdById: 'u-creator', summaryCursor: null,
  createdAt: new Date(now.getTime() - 10 * HOUR), startsAt: new Date(now.getTime() - 3 * HOUR),
  endsAt: new Date(now.getTime() - HOUR), recurrence: null, timezone: 'UTC', ...over,
})

beforeEach(() => {
  Object.assign(h, {
    windows: [oneOff()],
    silences: [],
    count: 2,
    claim: 1,
    usersByRole: { SOC_MANAGER: [{ id: 'u-mgr' }, { id: 'u-creator' }], OPS_ADMIN: [{ id: 'u-admin' }] },
    notifications: [],
    claims: [],
    alertWheres: [],
    txCount: 0,
  })
})

describe('压制摘要巡检', () => {
  it('窗口结束、期间有 HIGH+：发给创建人与 SOC 主管（去重），游标推进到结束时刻，同一事务', async () => {
    expect(await sweepSuppressionSummaries(now)).toEqual({ sent: 1 })
    expect(h.notifications.map((n) => n.userId).sort()).toEqual(['u-creator', 'u-mgr'])
    expect(h.notifications[0]).toMatchObject({ tenantId: 't1', type: 'SYSTEM_ALERT', priority: 'HIGH' })
    expect(h.notifications[0].title).toContain('2')
    expect(h.notifications[0].message).toContain('Gateway 5xx spike')
    expect(h.claims[0].where).toMatchObject({ id: 'mw-1', tenantId: 't1', summaryCursor: null })
    expect(h.claims[0].data.summaryCursor).toEqual(oneOff().endsAt)
    expect(h.txCount).toBe(1)
    // N3：按租户 + 规则 + 严重度查，限定在 (游标, 结束]
    expect(h.alertWheres[0]).toMatchObject({ tenantId: 't1', suppressRuleId: 'mw-1', severity: { in: ['HIGH', 'CRITICAL'] } })
    expect(h.alertWheres[0].OR[0].suppressedAt.lte).toEqual(oneOff().endsAt)
  })

  it('没有创建人也没有 SOC 主管：发给 OPS_ADMIN 兜底', async () => {
    h.windows = [oneOff({ createdById: null })]
    h.usersByRole = { SOC_MANAGER: [], OPS_ADMIN: [{ id: 'u-admin' }] }
    expect(await sweepSuppressionSummaries(now)).toEqual({ sent: 1 })
    expect(h.notifications.map((n) => n.userId)).toEqual(['u-admin'])
  })

  it('窗口还没结束 / 这次结束已经报过：不发', async () => {
    h.windows = [oneOff({ endsAt: new Date(now.getTime() + HOUR) })]
    expect(await sweepSuppressionSummaries(now)).toEqual({ sent: 0 })
    h.windows = [oneOff({ summaryCursor: oneOff().endsAt })]
    expect(await sweepSuppressionSummaries(now)).toEqual({ sent: 0 })
    expect(h.notifications).toHaveLength(0)
  })

  it('期间没有 HIGH+：游标照样推进，不发通知', async () => {
    h.count = 0
    expect(await sweepSuppressionSummaries(now)).toEqual({ sent: 0 })
    expect(h.claims).toHaveLength(1)
    expect(h.notifications).toHaveLength(0)
  })

  it('别的实例先推进了游标：不重复发', async () => {
    h.claim = 0
    expect(await sweepSuppressionSummaries(now)).toEqual({ sent: 0 })
    expect(h.notifications).toHaveLength(0)
  })

  it('周期窗口：按最近一次已结束的时段报，游标推进到那次结束', async () => {
    // 每周日 02:00–04:00 UTC；now = 周日 06:00 → 这一次 04:00 结束
    h.windows = [oneOff({ endsAt: null, startsAt: new Date('2026-01-01T00:00:00Z'), recurrence: { days: [0], startTime: '02:00', endTime: '04:00' } })]
    expect(await sweepSuppressionSummaries(now)).toEqual({ sent: 1 })
    expect(h.claims[0].data.summaryCursor.toISOString()).toBe('2026-10-25T04:00:00.000Z')
  })

  it('静默结束（含提前结束）后发摘要', async () => {
    h.windows = []
    h.silences = [{ id: 'si-1', tenantId: 't1', reason: '网关压测', createdById: 'u-l2', summaryCursor: null, createdAt: new Date(now.getTime() - HOUR), endsAt: new Date(now.getTime() - 60_000) }]
    expect(await sweepSuppressionSummaries(now)).toEqual({ sent: 1 })
    expect(h.notifications.map((n) => n.userId).sort()).toEqual(['u-creator', 'u-l2', 'u-mgr'])
  })
})
