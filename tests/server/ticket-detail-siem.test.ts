// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from 'vitest'

/**
 * GET /api/tickets/:id 的 SIEM 回写字段（E2E D8c）：
 *  - 关联告警带出 closedInSiem / closedInSiemAt / siemCloseError，详情页「SIEM 同步」靠它们；
 *  - 回写状态只在告警级，工单本身不带 SIEM 字段（原工单级四列从未写入，已删）。
 * 不连库：prisma 换成只回答这条路由用到的几个查询。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const h = vi.hoisted(() => {
  const ticket = {
    id: 'tk1',
    tenantId: 't1',
    ticketNumber: 'TKT-1',
    isDeleted: false,
    relatedAlertIds: ['a1'],
  }
  const alert = {
    id: 'a1',
    alertId: 'ALT-1',
    sourcePlatform: 'SPLUNK',
    title: 'notable',
    severity: 'HIGH',
    rawPayload: {},
    alertTime: new Date('2026-10-01T00:00:00Z'),
    closedInSiem: true,
    closedInSiemAt: new Date('2026-10-02T00:00:00Z'),
    siemCloseError: null,
  }
  const alertFindMany = vi.fn(async ({ select }: any) => [
    Object.fromEntries(Object.entries(alert).filter(([k]) => select[k])),
  ])
  const prisma: any = new Proxy(
    {
      ticket: { findFirst: vi.fn(async () => ({ ...ticket })) },
      alert: { findMany: alertFindMany },
      tenant: { findUnique: vi.fn(async () => ({ settings: {} })), findFirst: vi.fn(async () => ({ settings: {} })) },
    },
    {
      get(target: any, key) {
        if (key in target) return target[key]
        // 其余模型的查询一律空结果
        return new Proxy({}, { get: () => vi.fn(async () => null) })
      },
    }
  )
  return { prisma, alertFindMany }
})

vi.mock('../../server/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('../../server/lib/queue', () => {
  const fake = { add: vi.fn(async () => ({ id: 'job' })) }
  return { slaAttachQueue: fake, aiTriageQueue: fake, notificationQueue: fake, automationQueue: fake }
})
vi.mock('../../server/services/survey', () => ({ getTicketSurvey: async () => null }))
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', 't1')
    c.set('user', { userId: 'u1', name: 'U', role: 'OPS_ADMIN', tenantId: 't1', assignmentGroups: [] })
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const { Hono } = await import('hono')
const { ticketRoutes } = await import('../../server/routes/tickets')
const app = new Hono()
app.route('/api/tickets', ticketRoutes)

describe('工单详情的 SIEM 回写字段', () => {
  it('关联告警带回写状态；工单本身不带 SIEM 字段', async () => {
    const res = await app.request('/api/tickets/tk1')
    expect(res.status).toBe(200)
    const { data } = (await res.json()) as any

    const select = h.alertFindMany.mock.calls[0][0].select
    expect(select).toMatchObject({ closedInSiem: true, closedInSiemAt: true, siemCloseError: true })
    expect(data.relatedAlerts[0]).toMatchObject({
      closedInSiem: true,
      closedInSiemAt: '2026-10-02T00:00:00.000Z',
      siemCloseError: null,
    })

    for (const legacy of ['siemAlertsClosed', 'siemClosedAt', 'siemCloseError', 'siemCloseRetryCount']) {
      expect(data).not.toHaveProperty(legacy)
    }
    expect(data.ticketNumber).toBe('TKT-1')
  })
})
