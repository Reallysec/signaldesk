// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { purgeAuditLogs } from '../helpers/audit-log'

/**
 * 真库集成：转派写明「从谁转给谁」（联调 GAP ASSIGN-TIMELINE-NO-NAMES）。
 * PATCH 与批量指派的时间线都记 ASSIGNED / UNASSIGNED，description 带人名 / 组名，
 * metadata 带 fromAssigneeId / toAssigneeId / fromGroup / toGroup 与当时的名字。
 *
 * 需要可达的 Postgres（TEST_DATABASE_URL 或 DATABASE_URL），否则整组跳过。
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
vi.mock('../../server/services/notification', () => ({ triggerNotification: vi.fn() }))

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

let prisma: any
let app: any
let tenantId = ''
let alice = ''
let bob = ''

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
      ticketNumber: `TKT-AS-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      title: 'assign timeline', description: 'x', priority: 'P3', source: 'API',
      ...extra,
    },
    select: { id: true },
  })
  return t.id as string
}

const ownershipEntries = (ticketId: string) =>
  prisma.ticketTimeline.findMany({
    where: { ticketId, action: { in: ['ASSIGNED', 'UNASSIGNED', 'GROUP_CHANGED'] } },
    orderBy: { createdAt: 'asc' },
  })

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

  tenantId = (await prisma.tenant.create({ data: { name: 'assign-tl ' + Date.now() }, select: { id: true } })).id
  authTenantId = tenantId
  const mkUser = async (tag: string, name: string) => {
    const n = `as-${tag}-${Date.now()}`
    return (await prisma.user.create({
      data: { tenantId, username: n, email: `${n}@as.test`, password: 'x', name, role: 'OPS_ADMIN' },
      select: { id: true },
    })).id as string
  }
  authUserId = await mkUser('admin', 'Admin')
  alice = await mkUser('alice', '张三')
  bob = await mkUser('bob', '李四')
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  await prisma.ticketTimeline.deleteMany({ where: { ticket: { tenantId } } })
  await prisma.ticket.deleteMany({ where: { tenantId } })
  await prisma.notification.deleteMany({ where: { tenantId } }).catch(() => {})
  await purgeAuditLogs(prisma, { tenantId })
  await prisma.user.deleteMany({ where: { tenantId } })
  await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('转派时间线写明从谁转给谁', () => {
  it('PATCH：指派 → 转派 → 改组 → 取消指派，每步一条，人名与 metadata 齐全', async () => {
    const id = await mkTicket({ assignmentGroup: 'L1' })
    expect((await req(`/${id}`, 'PATCH', { assigneeId: alice })).status).toBe(200)
    expect((await req(`/${id}`, 'PATCH', { assigneeId: bob, priority: 'P2' })).status).toBe(200)
    expect((await req(`/${id}`, 'PATCH', { assignmentGroup: 'L2' })).status).toBe(200)
    expect((await req(`/${id}`, 'PATCH', { assigneeId: null })).status).toBe(200)
    // 没变的不记
    expect((await req(`/${id}`, 'PATCH', { assignmentGroup: 'L2' })).status).toBe(200)

    const tl = await ownershipEntries(id)
    expect(tl.map((t: any) => [t.action, t.description])).toEqual([
      ['ASSIGNED', '负责人 未指派 → 张三'],
      ['ASSIGNED', '负责人 张三 → 李四'],
      // 只改组记 GROUP_CHANGED（不重置升级策略的未认领计时）
      ['GROUP_CHANGED', '负责组 L1 → L2'],
      ['UNASSIGNED', '负责人 李四 → 未指派'],
    ])
    expect(tl[1].metadata).toEqual({
      fromAssigneeId: alice, fromAssigneeName: '张三', toAssigneeId: bob, toAssigneeName: '李四', fromGroup: 'L1', toGroup: 'L1',
    })
    expect(tl[1].performedByName).toBe('Admin')
    // 优先级变更仍在 UPDATED 里，不再混一句「负责人已变更」
    const upd = await prisma.ticketTimeline.findMany({ where: { ticketId: id, action: 'UPDATED' } })
    expect(upd.map((t: any) => t.description)).toEqual(['优先级: P3 → P2'])
  })

  it('批量指派：每张单写明各自的原负责人', async () => {
    const a = await mkTicket({ assigneeId: alice })
    const b = await mkTicket()
    const res = await (await req('/bulk', 'POST', { ids: [a, b], action: 'assign', assigneeId: bob })).json()
    expect(res.data.updated).toBe(2)
    expect((await ownershipEntries(a)).map((t: any) => t.description)).toEqual(['批量指派：负责人 张三 → 李四'])
    expect((await ownershipEntries(b)).map((t: any) => t.description)).toEqual(['批量指派：负责人 未指派 → 李四'])
    expect((await ownershipEntries(a))[0].metadata).toMatchObject({ fromAssigneeId: alice, toAssigneeId: bob })

    await req('/bulk', 'POST', { ids: [a], action: 'assign', assigneeId: null })
    expect((await ownershipEntries(a)).at(-1)).toMatchObject({ action: 'UNASSIGNED', description: '批量取消指派：负责人 李四 → 未指派' })
  })
})
