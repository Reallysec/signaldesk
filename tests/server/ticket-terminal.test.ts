// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { purgeAuditLogs } from '../helpers/audit-log'

/**
 * 审计 Medium #10 / #12 / #19 的回归：
 *   - 终态（RESOLVED / CLOSED）工单只能改 tags / customFields，工时不能再记，
 *     批量指派 / 改优先级跳过终态单；
 *   - workedAt 不能是未来时间；
 *   - 详情里的 relations 不带已软删的对端；
 *   - 批量改状态每张单都写一条 TICKET_STATUS 审计（与单条入口同口径）。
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
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', authTenantId)
    c.set('user', { userId: authUserId, stUserId: authUserId, name: 'Admin', role: 'OPS_ADMIN', tenantId: authTenantId })
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let app: any
let tenantId = ''

const req = (path: string, method: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

async function mkTicket(extra: any = {}) {
  const t = await prisma.ticket.create({
    data: {
      tenantId,
      ticketNumber: `TKT-TT-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      title: 'terminal test', description: 'x', priority: 'P3', source: 'API',
      ...extra,
    },
    select: { id: true },
  })
  return t.id as string
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  const { ticketRoutes } = await import('../../server/routes/tickets')
  const { errorHandler } = await import('../../server/middleware/error-handler')
  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/', ticketRoutes)
  app.onError(errorHandler)

  tenantId = (await prisma.tenant.create({ data: { name: 'tt-test ' + Date.now() }, select: { id: true } })).id
  authTenantId = tenantId
  const n = `tt-${Date.now()}`
  authUserId = (await prisma.user.create({
    data: { tenantId, username: n, email: `${n}@tt.test`, password: 'x', name: 'Admin', role: 'OPS_ADMIN' },
    select: { id: true },
  })).id
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  await prisma.ticketWorklog.deleteMany({ where: { tenantId } })
  await prisma.ticketRelation.deleteMany({ where: { sourceTicket: { tenantId } } })
  await prisma.ticketTimeline.deleteMany({ where: { ticket: { tenantId } } })
  await prisma.ticket.deleteMany({ where: { tenantId } })
  await purgeAuditLogs(prisma, { tenantId })
  await prisma.user.deleteMany({ where: { tenantId } })
  await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('终态工单与关联软删', () => {
  it('CLOSED 工单只能改 tags / customFields，工时与批量指派被拒', async () => {
    const id = await mkTicket({ status: 'CLOSED' })
    expect((await req(`/${id}`, 'PATCH', { title: 'x' })).status).toBe(409)
    expect((await req(`/${id}`, 'PATCH', { assigneeId: authUserId })).status).toBe(409)
    expect((await req(`/${id}`, 'PATCH', { tags: ['a'], customFields: { k: 1 } })).status).toBe(200)
    expect((await req(`/${id}/worklogs`, 'POST', { minutes: 10 })).status).toBe(409)

    const bulk = await (await req('/bulk', 'POST', { ids: [id], action: 'assign', assigneeId: authUserId })).json()
    expect(bulk.data.updated).toBe(0)
    expect(bulk.data.skipped).toHaveLength(1)
    const prio = await (await req('/bulk', 'POST', { ids: [id], action: 'priority', priority: 'P1' })).json()
    expect(prio.data.updated).toBe(0)
  })

  it('workedAt 不能是未来时间', async () => {
    const id = await mkTicket()
    expect((await req(`/${id}/worklogs`, 'POST', { minutes: 10, workedAt: '2099-01-01T00:00:00Z' })).status).toBe(400)
    expect((await req(`/${id}/worklogs`, 'POST', { minutes: 10, workedAt: '2026-01-01T00:00:00Z' })).status).toBe(201)
  })

  it('详情 relations 不带已软删的对端', async () => {
    const a = await mkTicket()
    const b = await mkTicket()
    expect((await req(`/${a}/relations`, 'POST', { targetTicketId: b, relationType: 'RELATES_TO' })).status).toBe(201)
    expect((await (await req(`/${a}`, 'GET')).json()).data.relations).toHaveLength(1)
    expect((await req(`/${b}`, 'DELETE')).status).toBe(200)
    expect((await (await req(`/${a}`, 'GET')).json()).data.relations).toHaveLength(0)
  })

  it('批量改状态每张单写一条状态审计', async () => {
    const ids = [await mkTicket(), await mkTicket()]
    const res = await (await req('/bulk', 'POST', { ids, action: 'status', status: 'TRIAGE' })).json()
    expect(res.data.updated).toBe(2)
    // writeAuditLog 是 fire-and-forget，给它一拍落库
    await new Promise((r) => setTimeout(r, 300))
    const rows = await prisma.auditLog.findMany({ where: { tenantId, type: 'TICKET_STATUS', resourceId: { in: ids } } })
    expect(rows).toHaveLength(2)
  })
})
