// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'

/**
 * /api/dashboard/trends 的时间范围口径（真库）：
 *  - 日桶 / 小时桶按服务器时区切（东八区 01:00 的单算今天，不算 UTC 的昨天）
 *  - period：当前周期与上一周期等长、截到同一时刻；今天 09:30 只跟昨天 00:00–09:30 比
 *  - 当前周期的数 = 最近 days 个日桶之和
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'
process.env.DEFAULT_TIMEZONE = 'Asia/Shanghai'

vi.mock('../../server/lib/queue', () => {
  const fake = {
    add: vi.fn(async () => ({ id: 'job' })),
    upsertJobScheduler: vi.fn(async () => ({})),
    removeJobScheduler: vi.fn(async () => true),
  }
  return {
    slaAttachQueue: fake, slaCheckQueue: fake, notificationQueue: fake,
    aiTriageQueue: fake, ldapSyncQueue: fake, retentionQueue: fake,
    automationQueue: fake, reportQueue: fake,
  }
})

/* eslint-disable @typescript-eslint/no-explicit-any */
let authTenantId = ''
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', authTenantId)
    c.set('user', { userId: 'u', name: 'U', role: 'OPS_ADMIN', assignmentGroups: [], tenantId: authTenantId })
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

let prisma: any
let app: any
let tenantId = ''

// 东八区 2026-11-16 09:30
const NOW = new Date('2026-11-16T01:30:00Z')

async function mkTicket(createdAt: string) {
  await prisma.ticket.create({
    data: {
      tenantId,
      ticketNumber: `TKT-DT-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      title: 't', description: 'x', priority: 'P3', source: 'API', status: 'NEW',
      createdAt: new Date(createdAt),
    },
  })
}

async function mkAlert(alertTime: string, severity: string) {
  const id = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  await prisma.alert.create({
    data: {
      tenantId, alertId: `A-${id}`, externalAlertId: `E-${id}`, sourcePlatform: 'SPLUNK',
      title: 'a', severity, fingerprint: `fp-${id}`, alertTime: new Date(alertTime),
    },
  })
}

async function trends(days: number) {
  const res = await app.request(`/api/dashboard/trends?days=${days}`)
  expect(res.status).toBe(200)
  return (await res.json()).data
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  const { Hono } = await import('hono')
  const { errorHandler } = await import('../../server/middleware/error-handler')
  const { dashboardRoutes } = await import('../../server/routes/dashboard')
  app = new Hono()
  app.onError(errorHandler)
  app.route('/api/dashboard', dashboardRoutes)

  const t = await prisma.tenant.create({ data: { name: 'dt-test ' + Date.now() }, select: { id: true } })
  tenantId = t.id
  authTenantId = tenantId

  await mkTicket('2026-11-15T17:00:00Z') // 今天 01:00（UTC 还是昨天）→ 当前
  await mkTicket('2026-11-15T01:00:00Z') // 昨天 09:00 → 上一周期（today）
  await mkTicket('2026-11-15T03:00:00Z') // 昨天 11:00，晚于「同一时刻」→ today 两段都不算
  await mkTicket('2026-11-05T00:00:00Z') // 11-05 08:00 → 7 天档的上一周期
  await mkAlert('2026-11-16T00:00:00Z', 'CRITICAL') // 今天 08:00
  await mkAlert('2026-11-15T00:30:00Z', 'HIGH') // 昨天 08:30 → today 上一周期
  // 未来时间：容差（5 分钟）内的算，超出的两段都不算、图上也没有
  await mkAlert('2026-11-16T01:32:00Z', 'HIGH') // now + 2 分钟 → 当前周期
  await mkAlert('2026-11-15T01:32:00Z', 'LOW') // 上一周期截止 + 2 分钟 → 上一周期（对称）
  await mkAlert('2026-11-16T09:30:00Z', 'CRITICAL') // 裸时间被当 UTC 解析，+8h → 不算
  await mkAlert('2099-01-01T00:00:00Z', 'CRITICAL') // 脏数据 → 不算
})

afterEach(() => {
  vi.useRealTimers()
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  await prisma.alert.deleteMany({ where: { tenantId } })
  await prisma.ticket.deleteMany({ where: { tenantId } })
  await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('/trends 时间范围（真库）', () => {
  it('今天：按本地小时出图，对比昨天同一时刻之前', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const d = await trends(1)

    expect(d.period.today).toBe('2026-11-16')
    expect(d.period.hour).toBe(9)
    expect(d.period.current.start).toBe('2026-11-15T16:00:00.000Z')
    expect(d.period.previous.start).toBe('2026-11-14T16:00:00.000Z')
    expect(d.period.previous.end).toBe('2026-11-15T01:30:00.000Z')
    expect(d.period.current.ticketsCreated).toBe(1)
    expect(d.period.previous.ticketsCreated).toBe(1)
    expect(d.period.current.alertsReceived).toBe(2)
    expect(d.period.current.criticalAlerts).toBe(1)
    expect(d.period.previous.alertsReceived).toBe(2)
    expect(d.period.previous.criticalAlerts).toBe(0)

    expect(d.hourly.tickets).toEqual([{ hour: '2026-11-16T01', created: 1, resolved: 0 }])
    // 卡片 = 图：今天的告警日桶与当前周期同一个上界
    const alertsToday = d.alerts.find((p: any) => p.date === '2026-11-16')
    expect(alertsToday?.received).toBe(d.period.current.alertsReceived)
    expect(alertsToday?.critical).toBe(d.period.current.criticalAlerts)
    expect(d.alerts.some((p: any) => p.date > '2026-11-16')).toBe(false)

    // 日桶按东八区：今天 01:00 那张落在 11-16，不是 UTC 的 11-15
    const today = d.tickets.find((p: any) => p.date === '2026-11-16')
    expect(today?.created).toBe(1)
  })

  it('近 7 天：两段各 7 天，当前周期 = 最近 7 个日桶之和；不带小时序列', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const d = await trends(7)

    expect(d.hourly).toBeUndefined()
    expect(d.period.current.start).toBe('2026-11-09T16:00:00.000Z')
    expect(d.period.previous.start).toBe('2026-11-02T16:00:00.000Z')
    expect(d.period.previous.end).toBe('2026-11-09T01:30:00.000Z')
    expect(d.period.current.ticketsCreated).toBe(3)
    expect(d.period.previous.ticketsCreated).toBe(1)

    const lastSeven = d.tickets
      .filter((p: any) => p.date >= '2026-11-10' && p.date <= '2026-11-16')
      .reduce((n: number, p: any) => n + p.created, 0)
    expect(lastSeven).toBe(d.period.current.ticketsCreated)
    expect(d.tickets.find((p: any) => p.date === '2026-11-15')?.created).toBe(2)
  })
})
