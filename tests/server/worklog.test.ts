// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { purgeAuditLogs } from '../helpers/audit-log'

/**
 * 工单工时记录的回归测试。
 *
 * 钉住四条会真出事的性质：
 *   1. 上限：一条不超过 1440 分钟 —— 手滑输错会把整期报表打歪；
 *   2. 归属：只能改/删自己登记的，除非 SOC_MANAGER / OPS_ADMIN；
 *   3. 跨租户：别的租户的工时既查不到也改不动；
 *   4. 报表聚合按 workedAt 落窗（允许补录是这张表的前提），且同一个人改过名
 *      不会在报表里分裂成两行。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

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

let authTenantId = ''
let authUserId = ''
let authName = 'Analyst A'
let authRole = 'L2_ANALYST'
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', authTenantId)
    c.set('user', {
      userId: authUserId, stUserId: authUserId, name: authName,
      role: authRole, tenantId: authTenantId,
    })
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let app: any
let summarizeWorklog: any
let computeReportMetrics: any
let tenantId = ''
let otherTenantId = ''
let ticketId = ''
let otherTicketId = ''
/** userId 上有指向 User 的外键，所以工时的归属人必须是真实用户 */
const users: Record<string, string> = {}

async function mkUser(tid: string, name: string) {
  const n = `${name}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  const u = await prisma.user.create({
    data: {
      tenantId: tid, username: n, email: `${n}@wl.test`,
      password: 'x', name, role: 'L2_ANALYST',
    },
    select: { id: true },
  })
  return u.id
}

async function mkTicket(tid: string) {
  const t = await prisma.ticket.create({
    data: {
      tenantId: tid,
      ticketNumber: `TKT-WL-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      title: 'worklog test',
      description: 'x',
      priority: 'P3',
      source: 'API',
    },
    select: { id: true },
  })
  return t.id
}

/** 直接建工时行 —— 路由只能以「当前登录人」身份写，构造多人/多时间点的数据要绕开它 */
async function mkWorklog(tid: string, tkt: string, extra: any = {}) {
  const w = await prisma.ticketWorklog.create({
    data: {
      tenantId: tid,
      ticketId: tkt,
      userId: users.a,
      userName: 'Analyst A',
      minutes: 30,
      workedAt: new Date(),
      ...extra,
    },
    select: { id: true },
  })
  return w.id
}

const post = (path: string, body: unknown) =>
  app.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ summarizeWorklog } = await import('../../server/services/worklog'))
  ;({ computeReportMetrics } = await import('../../server/services/report-metrics'))
  const { ticketRoutes } = await import('../../server/routes/tickets')
  const { errorHandler } = await import('../../server/middleware/error-handler')
  // 套一层带 errorHandler 的 app：zod 校验失败靠它翻成 400，裸子路由会 500
  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/', ticketRoutes)
  app.onError(errorHandler)

  const t = await prisma.tenant.create({ data: { name: 'wl-test ' + Date.now() }, select: { id: true } })
  tenantId = t.id
  authTenantId = tenantId
  const o = await prisma.tenant.create({ data: { name: 'wl-other ' + Date.now() }, select: { id: true } })
  otherTenantId = o.id

  users.a = await mkUser(tenantId, 'Analyst A')
  users.b = await mkUser(tenantId, 'Analyst B')
  users.u1 = await mkUser(tenantId, '张三')
  users.u2 = await mkUser(tenantId, '李四')
  users.other = await mkUser(otherTenantId, 'Outsider')
  authUserId = users.a

  ticketId = await mkTicket(tenantId)
  otherTicketId = await mkTicket(otherTenantId)
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  for (const tid of [tenantId, otherTenantId]) {
    await prisma.ticketWorklog.deleteMany({ where: { tenantId: tid } })
    await prisma.user.deleteMany({ where: { tenantId: tid } })
    await prisma.ticketTimeline.deleteMany({ where: { ticket: { tenantId: tid } } })
    await prisma.ticket.deleteMany({ where: { tenantId: tid } })
    await purgeAuditLogs(prisma, { tenantId: tid })
    await prisma.tenant.delete({ where: { id: tid } }).catch(() => {})
  }
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('工时 API', () => {
  it('登记后能读回明细与合计', async () => {
    authUserId = users.a
    authName = 'Analyst A'
    authRole = 'L2_ANALYST'

    expect((await post(`/${ticketId}/worklogs`, { minutes: 45, note: '取证' })).status).toBe(201)
    expect((await post(`/${ticketId}/worklogs`, { minutes: 15 })).status).toBe(201)

    const body = await (await app.request(`/${ticketId}/worklogs`)).json()
    expect(body.data.totalMinutes).toBe(60)
    expect(body.data.items).toHaveLength(2)
  })

  it('分钟数必须是 1–1440 的正整数', async () => {
    for (const minutes of [0, -30, 1441, 12.5]) {
      const res = await post(`/${ticketId}/worklogs`, { minutes })
      expect(res.status, `minutes=${minutes}`).toBe(400)
    }
  })

  it('补录：workedAt 按传入的时间存，不是录入时间', async () => {
    const workedAt = new Date('2026-01-02T03:04:00.000Z')
    const res = await post(`/${ticketId}/worklogs`, { minutes: 10, workedAt: workedAt.toISOString() })
    const { data } = await res.json()
    expect(new Date(data.workedAt).toISOString()).toBe(workedAt.toISOString())
    await prisma.ticketWorklog.delete({ where: { id: data.id } })
  })

  it('别人登记的工时改不动、删不掉（403）', async () => {
    const id = await mkWorklog(tenantId, ticketId, { userId: users.b, userName: 'Analyst B' })

    authUserId = users.a
    authRole = 'L2_ANALYST'
    const patch = await app.request(`/${ticketId}/worklogs/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minutes: 999 }),
    })
    expect(patch.status).toBe(403)
    expect(
      (await app.request(`/${ticketId}/worklogs/${id}`, { method: 'DELETE' })).status
    ).toBe(403)

    // 管理角色可以（人离职后要能修历史工时）
    authRole = 'SOC_MANAGER'
    expect(
      (await app.request(`/${ticketId}/worklogs/${id}`, { method: 'DELETE' })).status
    ).toBe(200)
    authRole = 'L2_ANALYST'
    expect(await prisma.ticketWorklog.count({ where: { id } })).toBe(0)
  })

  it('自己登记的可以改', async () => {
    const id = await mkWorklog(tenantId, ticketId)
    authUserId = users.a
    const res = await app.request(`/${ticketId}/worklogs/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minutes: 90, note: '改过' }),
    })
    expect(res.status).toBe(200)
    const row = await prisma.ticketWorklog.findFirst({ where: { id } })
    expect(row.minutes).toBe(90)
    expect(row.note).toBe('改过')
    await prisma.ticketWorklog.delete({ where: { id } })
  })

  it('跨租户：别人的工单 404，别人的工时改不到', async () => {
    const foreign = await mkWorklog(otherTenantId, otherTicketId, { userId: users.other })

    expect((await app.request(`/${otherTicketId}/worklogs`)).status).toBe(404)
    expect((await post(`/${otherTicketId}/worklogs`, { minutes: 30 })).status).toBe(404)
    expect(
      (await app.request(`/${ticketId}/worklogs/${foreign}`, { method: 'DELETE' })).status
    ).toBe(404)
    expect(await prisma.ticketWorklog.count({ where: { id: foreign } })).toBe(1)
  })
})

describe.skipIf(!hasDb)('工时聚合', () => {
  it('按 workedAt 落窗；同一个人改过名合并成一行', async () => {
    const t2 = await mkTicket(tenantId)
    await mkWorklog(tenantId, t2, { userId: users.u1, userName: '张三', minutes: 60, workedAt: new Date('2026-03-10') })
    // 同一个人，改名后又登记了一笔
    await mkWorklog(tenantId, t2, { userId: users.u1, userName: 'Zhang San', minutes: 30, workedAt: new Date('2026-03-11') })
    await mkWorklog(tenantId, t2, { userId: users.u2, userName: '李四', minutes: 120, workedAt: new Date('2026-03-12') })
    // 窗口外的不算
    await mkWorklog(tenantId, t2, { userId: users.u2, userName: '李四', minutes: 999, workedAt: new Date('2026-05-01') })

    const start = new Date('2026-03-01')
    const end = new Date('2026-04-01')
    const sum = await summarizeWorklog(tenantId, start, end)

    expect(sum.totalMinutes).toBe(210)
    expect(sum.byUser).toHaveLength(2)
    expect(sum.byUser[0]).toMatchObject({ userId: users.u2, minutes: 120 })
    expect(sum.byUser[1]).toMatchObject({ userId: users.u1, minutes: 90 })

    // 报表口径就是同一个函数，不另算一份
    const metrics = await computeReportMetrics(tenantId, start, end)
    expect(metrics.worklog).toEqual(sum)
  })

  it('别的租户的工时不进本租户的聚合', async () => {
    await mkWorklog(otherTenantId, otherTicketId, { userId: users.other, minutes: 500, workedAt: new Date('2026-03-15') })
    const sum = await summarizeWorklog(tenantId, new Date('2026-03-01'), new Date('2026-04-01'))
    expect(sum.byUser.every((u: any) => u.userId !== users.other)).toBe(true)
    expect(sum.totalMinutes).toBe(210)
  })
})
