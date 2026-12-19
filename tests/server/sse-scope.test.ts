// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { EventEmitter } from 'node:events'

/**
 * SSE 按可见范围下发（review H1）：非 TENANT 范围的连接默认拒绝，只下发白名单类型；
 * 工单 / SLA 事件只留 ticketId，且只推给看得到这张单的人。报单人收不到别人工单的 SLA 事件，
 * 收到的事件也不带标题。
 */
process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const bus = new EventEmitter()
vi.mock('../../server/lib/event-bus', () => ({
  eventBus: {
    emit: (tenantId: string, event: any) => bus.emit(tenantId, event),
    on: (tenantId: string, fn: any) => bus.on(tenantId, fn),
    off: (tenantId: string, fn: any) => bus.off(tenantId, fn),
  },
}))
let authUser: any = null
let authTenantId = ''
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', authTenantId)
    c.set('user', { ...authUser, tenantId: authTenantId })
    await next()
  },
}))

const { eventForScopedConnection } = await import('../../server/routes/sse')

describe('eventForScopedConnection（纯函数）', () => {
  const sla = { type: 'SLA_BREACHED', payload: { ticketId: 't1', ticketNumber: 'TKT-1', title: '某客户的勒索事件', priority: 'P1', status: 'NEW' } }

  it('工单 / SLA 事件只留 ticketId', () => {
    expect(eventForScopedConnection(sla, true)).toEqual({ type: 'SLA_BREACHED', payload: { ticketId: 't1', bulk: undefined, count: undefined } })
    expect(eventForScopedConnection({ type: 'TICKET_UPDATED', payload: { bulk: true, count: 3 } }, true)!.payload).toEqual({
      ticketId: undefined, bulk: true, count: 3,
    })
  })

  it('NOTIFICATION 清空 payload；审批等内部事件报单人不收、GROUP 分析师照收；未知类型一律不推', () => {
    expect(eventForScopedConnection({ type: 'NOTIFICATION', payload: { ticketId: 't1' } }, true)).toEqual({ type: 'NOTIFICATION', payload: {} })
    const approval = { type: 'APPROVAL_CREATED', payload: { id: 'a1' } }
    expect(eventForScopedConnection(approval, true)).toBeNull()
    expect(eventForScopedConnection(approval, false)).toEqual(approval)
    expect(eventForScopedConnection({ type: 'SOMETHING_NEW', payload: { title: 'x' } }, false)).toBeNull()
  })
})

// ============================ 真库：连接上实际收到什么 ============================

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

let prisma: any
let app: any
const ids: Record<string, string> = {}

async function collect(user: any, emit: () => void): Promise<any[]> {
  authUser = user
  const ac = new AbortController()
  const res = await app.request('/api/sse/events', { signal: ac.signal })
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  const readAll = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value)
      }
    } catch {
      /* 取消 */
    }
  })()
  await new Promise((r) => setTimeout(r, 50))
  emit()
  await new Promise((r) => setTimeout(r, 300))
  await reader.cancel().catch(() => {})
  ac.abort()
  await readAll
  return buf
    .split('\n\n')
    .filter((l) => l.startsWith('data: '))
    .map((l) => JSON.parse(l.slice(6)))
    .filter((e) => e.type !== 'CONNECTED')
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  const { Hono } = await import('hono')
  const { sseRoutes } = await import('../../server/routes/sse')
  app = new Hono()
  app.route('/api/sse', sseRoutes)
  authTenantId = (await prisma.tenant.create({ data: { name: 'sse-test ' + Date.now() }, select: { id: true } })).id
  const mk = async (key: string, role: string) =>
    (await prisma.user.create({
      data: { tenantId: authTenantId, username: `sse-${key}-${Date.now()}`, email: `sse-${key}-${Date.now()}@t.test`, password: 'x', name: key, role },
      select: { id: true },
    })).id
  ids.customer = await mk('customer', 'CUSTOMER_USER')
  ids.other = await mk('other', 'CUSTOMER_USER')
  ids.manager = await mk('manager', 'SOC_MANAGER')
  const mkTicket = async (createdById: string, title: string) =>
    (await prisma.ticket.create({
      data: { tenantId: authTenantId, ticketNumber: `TKT-SSE-${Math.random()}`, title, description: 'x', priority: 'P2', source: 'CUSTOMER', status: 'NEW', createdById },
      select: { id: true },
    })).id
  ids.mine = await mkTicket(ids.customer, '我的打印机')
  ids.theirs = await mkTicket(ids.other, '别家客户的勒索事件')
})

afterAll(async () => {
  if (!hasDb || !authTenantId) return
  await prisma.ticket.deleteMany({ where: { tenantId: authTenantId } })
  await prisma.user.deleteMany({ where: { tenantId: authTenantId } })
  await prisma.tenant.delete({ where: { id: authTenantId } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('SSE 连接实际收到的事件（真库）', () => {
  const emitAll = () => {
    const t = authTenantId
    bus.emit(t, { type: 'SLA_BREACHED', payload: { ticketId: ids.theirs, ticketNumber: 'TKT-X', title: '别家客户的勒索事件', priority: 'P1' } })
    bus.emit(t, { type: 'SLA_WARNING', payload: { ticketId: ids.mine, ticketNumber: 'TKT-M', title: '我的打印机', priority: 'P3' } })
    bus.emit(t, { type: 'TICKET_UPDATED', payload: { ticketId: ids.theirs } })
    bus.emit(t, { type: 'APPROVAL_CREATED', payload: { id: 'a1' } })
    bus.emit(t, { type: 'NOTIFICATION', payload: { ticketId: ids.theirs } })
  }

  it('报单人：收不到别人工单的事件；自己工单的 SLA 事件只有 ticketId、不带标题；审批不收', async () => {
    const got = await collect({ userId: ids.customer, name: 'customer', role: 'CUSTOMER_USER' }, emitAll)
    // 带 ticketId 的要先查可见性，顺序可能晚于不带的，按集合比
    expect(got).toHaveLength(2)
    expect(got).toEqual(
      expect.arrayContaining([
        { type: 'SLA_WARNING', payload: { ticketId: ids.mine } },
        { type: 'NOTIFICATION', payload: {} },
      ])
    )
    const raw = JSON.stringify(got)
    expect(raw).not.toContain('勒索')
    expect(raw).not.toContain(ids.theirs)
  })

  it('TENANT 范围的主管：原样收到全部事件', async () => {
    const got = await collect({ userId: ids.manager, name: 'manager', role: 'SOC_MANAGER' }, emitAll)
    expect(got.map((e) => e.type)).toEqual(['SLA_BREACHED', 'SLA_WARNING', 'TICKET_UPDATED', 'APPROVAL_CREATED', 'NOTIFICATION'])
    expect(got[0].payload.title).toBe('别家客户的勒索事件')
  })
})
