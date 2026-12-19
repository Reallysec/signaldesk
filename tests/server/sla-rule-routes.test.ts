// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any -- 假 Prisma / Hono 上下文只实现用到的形状 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * /api/configs/sla-rules 的 businessHours 校验与 PATCH 不重置未传字段。
 */
process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const h = vi.hoisted(() => ({ rows: [] as any[], created: [] as any[] }))

vi.mock('../../server/lib/prisma', () => ({
  prisma: {
    slaRule: {
      findFirst: vi.fn(async ({ where }: any) => h.rows.find((r) => r.id === where.id && r.tenantId === where.tenantId) ?? null),
      create: vi.fn(async ({ data }: any) => {
        h.created.push(data)
        return { id: 'new', ...data }
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const row = h.rows.find((r) => r.id === where.id)
        for (const [k, v] of Object.entries(data)) if (v !== undefined) row[k] = v
        return row
      }),
    },
  },
}))
vi.mock('../../server/lib/logger', () => {
  const noop = () => {}
  return { logger: { info: noop, warn: noop, error: noop, debug: noop } }
})
vi.mock('../../server/lib/queue', () => ({ notificationQueue: { add: vi.fn() } }))
vi.mock('../../server/services/audit', () => ({ writeAuditLog: vi.fn() }))
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', 't1')
    c.set('user', { userId: 'u-admin', name: '管理员', role: 'OPS_ADMIN', tenantId: 't1' })
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const { configRoutes } = await import('../../server/routes/configs')

const TIMING = { firstResponseMinutes: 15, firstHandleMinutes: 30, resolveMinutes: 240, closeMinutes: 480 }
const BH = { workDays: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00', timezone: 'Asia/Shanghai', holidays: [] }

function req(method: string, path: string, body: unknown) {
  return configRoutes.request(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const base = { name: 'P1', ticketPriority: 'P1', businessHoursConfig: TIMING, nonBusinessHoursConfig: TIMING }

beforeEach(() => {
  h.created = []
  h.rows = [{
    id: 'r1', tenantId: 't1', isDeleted: false, name: 'P1', isDefault: true, isActive: true,
    notifyOnBreach: false, notifyBeforeBreach: false, notifyBeforeBreachMinutes: 30, businessHours: BH,
  }]
})

describe('SLA 规则 businessHours', () => {
  it('创建 7x24 规则：原样保存 mode', async () => {
    const res = await req('POST', '/sla-rules', { ...base, businessHours: { ...BH, mode: '24x7' } })
    expect(res.status).toBe(201)
    expect(h.created[0].businessHours.mode).toBe('24x7')
  })

  it('不传 businessHours 的新规则默认 7x24（工作时段只作切回时的初始值）', async () => {
    const res = await req('POST', '/sla-rules', base)
    expect(res.status).toBe(201)
    expect(h.created[0].businessHours).toMatchObject({ mode: '24x7', workDays: [1, 2, 3, 4, 5] })
  })

  it('不传 mode 的工作时间按 business 存', async () => {
    const res = await req('POST', '/sla-rules', { ...base, businessHours: BH })
    expect(res.status).toBe(201)
    expect(h.created[0].businessHours.mode).toBe('business')
  })

  it('跨午夜 / 空工作日 / 非法时区 400', async () => {
    for (const bad of [
      { ...BH, startTime: '22:00', endTime: '06:00' },
      { ...BH, workDays: [] },
      { ...BH, timezone: 'Mars/Olympus' },
    ]) {
      const res = await req('POST', '/sla-rules', { ...base, businessHours: bad })
      expect(res.status).toBe(400)
    }
    const res = await req('PATCH', '/sla-rules/r1', { businessHours: { ...BH, workDays: [] } })
    expect(res.status).toBe(400)
    expect(h.created).toHaveLength(0)
  })

  it('PATCH 只改启停时不重置 isDefault 与通知设置，也不动 businessHours', async () => {
    const res = await req('PATCH', '/sla-rules/r1', { isActive: false })
    expect(res.status).toBe(200)
    expect(h.rows[0]).toMatchObject({
      isActive: false,
      isDefault: true,
      notifyOnBreach: false,
      notifyBeforeBreach: false,
      notifyBeforeBreachMinutes: 30,
      businessHours: BH,
    })
  })
})
