// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * POST /api/tickets/:id/escalate 的显式负责人校验（D4）：
 * 报单人、别的租户的人、不存在 / 停用的人都 400，且不会真的升级。
 */
const h = vi.hoisted(() => ({
  users: [] as any[],
  escalate: vi.fn(async () => ({ escalated: true, fromLevel: 'L1', toLevel: 'L2' })),
}))

vi.mock('../../server/lib/prisma', () => ({
  prisma: {
    ticket: { findFirst: vi.fn(async (a: any) => (a.where.tenantId === 't1' && a.where.id === 'tk-1' ? { id: 'tk-1' } : null)) },
    user: {
      findFirst: vi.fn(async (a: any) => {
        const w = a.where
        return (
          h.users.find(
            (u) => u.id === w.id && u.tenantId === w.tenantId && u.status === w.status && u.isActive === w.isActive && u.isDeleted === w.isDeleted
          ) ?? null
        )
      }),
    },
  },
}))
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', 't1')
    c.set('user', { userId: 'u-mgr', name: '主管', role: 'SOC_MANAGER', tenantId: 't1' })
    await next()
  },
}))
vi.mock('../../server/services/access-scope', () => ({ ticketScopeWhereFor: async () => ({}) }))
vi.mock('../../server/services/audit', () => ({ writeAuditLog: vi.fn() }))
vi.mock('../../server/lib/event-bus', () => ({ eventBus: { emit: vi.fn(), on: vi.fn() } }))
vi.mock('../../server/services/escalation', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return { ...actual, escalateTicket: h.escalate }
})

const { Hono } = await import('hono')
const { ticketEscalationRoutes } = await import('../../server/routes/ticket-escalation')
const { errorHandler } = await import('../../server/middleware/error-handler')

const app = new Hono()
app.onError(errorHandler)
app.route('/', ticketEscalationRoutes)

const escalate = (body: Record<string, unknown>) =>
  app.request('/tk-1/escalate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

const staff = (over: Record<string, unknown> = {}) => ({
  id: 'u-l3', tenantId: 't1', name: 'L3 专家', role: 'L3_EXPERT', status: 'ACTIVE', isActive: true, isDeleted: false, ...over,
})

beforeEach(() => {
  h.users = []
  h.escalate.mockClear()
})

describe('POST /:id/escalate 指定负责人', () => {
  it('报单人：400，不升级', async () => {
    h.users = [staff({ id: 'u-cust', role: 'CUSTOMER_USER' })]
    const res = await escalate({ toLevel: 'L3', reason: '升级', assigneeId: 'u-cust' })
    expect(res.status).toBe(400)
    expect(((await res.json()) as any).error?.message ?? '').toContain('客户联系人')
    expect(h.escalate).not.toHaveBeenCalled()
  })

  it('别的租户的用户：400，不升级', async () => {
    h.users = [staff({ id: 'u-other', tenantId: 't2' })]
    const res = await escalate({ toLevel: 'L3', reason: '升级', assigneeId: 'u-other' })
    expect(res.status).toBe(400)
    expect(h.escalate).not.toHaveBeenCalled()
  })

  it('停用的用户 / 不存在的 id：400', async () => {
    h.users = [staff({ status: 'INACTIVE' })]
    expect((await escalate({ reason: '升级', assigneeId: 'u-l3' })).status).toBe(400)
    expect((await escalate({ reason: '升级', assigneeId: 'ghost' })).status).toBe(400)
    expect(h.escalate).not.toHaveBeenCalled()
  })

  it('本租户在职内部用户：带着指定的负责人升级', async () => {
    h.users = [staff()]
    const res = await escalate({ toLevel: 'L3', reason: '升级', assigneeId: 'u-l3' })
    expect(res.status).toBe(200)
    expect(h.escalate).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 't1', ticketId: 'tk-1', assignee: { id: 'u-l3', name: 'L3 专家' } })
    )
  })
})
