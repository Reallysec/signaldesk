// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'

/**
 * 演示模式白名单的守护测试：放行表里的每一条都必须是真实存在的接口（改了路径这里先红），
 * 会影响其他访客或让演示机往外发请求的接口必须拦住。
 */
process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

vi.mock('../../server/lib/queue', () => {
  const fake = { add: vi.fn(), upsertJobScheduler: vi.fn(), removeJobScheduler: vi.fn() }
  const names = [
    'slaAttachQueue', 'slaCheckQueue', 'escalationCheckQueue', 'notificationQueue', 'aiTriageQueue', 'ldapSyncQueue',
    'retentionQueue', 'automationQueue', 'reportQueue', 'inboundMailQueue', 'recurringTicketQueue',
  ]
  return Object.fromEntries(names.map((n) => [n, fake]))
})

const { DEMO_ALLOWED_WRITES, demoAllows, demoGuard } = await import('../../server/middleware/demo-guard')
const { demoLogin } = await import('../../server/lib/demo')
const { CORE_ROUTES } = await import('../../server/route-table')

afterEach(() => vi.unstubAllEnvs())

describe('演示模式白名单', () => {
  it('放行表里没有失效的接口', () => {
    const real = new Set(
      CORE_ROUTES.flatMap(([prefix, app]) =>
        (app as any).routes.map(
          (r: { method: string; path: string }) => `${r.method} /api${prefix}${r.path === '/' ? '' : r.path}`
        )
      )
    )
    expect(DEMO_ALLOWED_WRITES.filter((entry) => !real.has(entry))).toEqual([])
  })

  it.each([
    ['PATCH', '/api/auth/me'],
    ['POST', '/api/auth/me/avatar'],
    ['POST', '/api/auth/signup'],
    ['POST', '/api/auth/forgot-password'],
    ['POST', '/api/account/change-password'],
    ['POST', '/api/account/2fa/setup'],
    ['POST', '/api/account/2fa/enable'],
    ['POST', '/api/users'],
    ['PATCH', '/api/users/u1'],
    ['POST', '/api/api-keys'],
    ['POST', '/api/inbound-mailboxes'],
    ['PATCH', '/api/tenants/current/settings'],
    ['POST', '/api/tenants/switch'],
    ['POST', '/api/admin/release/install'],
    ['POST', '/api/sso'],
    ['POST', '/api/soc/connectors'],
    ['POST', '/api/soc/actions/a1/approve'],
    ['POST', '/api/alerts/webhook/splunk'],
    ['POST', '/api/tickets/t1/attachments'],
    ['DELETE', '/api/tickets/t1'],
    ['DELETE', '/api/alerts/a1'],
    ['DELETE', '/api/knowledge/k1'],
    ['PUT', '/api/tickets/t1/status'],
  ])('拦住 %s %s', (method, path) => {
    expect(demoAllows(method, path)).toBe(false)
  })

  it('读请求与工单处置放行，路径参数不能跨段', () => {
    expect(demoAllows('GET', '/api/configs')).toBe(true)
    expect(demoAllows('PATCH', '/api/tickets/t1/status')).toBe(true)
    expect(demoAllows('PATCH', '/api/tickets/t1/x/status')).toBe(false)
  })
})

describe('demoGuard', () => {
  const app = new Hono().basePath('/api')
  app.use('*', demoGuard())
  app.all('*', (c) => c.text('ok'))

  it('默认关闭：不拦任何写请求', async () => {
    vi.stubEnv('DEMO_MODE', '')
    expect((await app.request('/api/account/change-password', { method: 'POST' })).status).toBe(200)
  })

  it('开启后拦住白名单外的写请求', async () => {
    vi.stubEnv('DEMO_MODE', 'true')
    expect((await app.request('/api/account/change-password', { method: 'POST' })).status).toBe(403)
    expect((await app.request('/api/tickets', { method: 'POST' })).status).toBe(200)
    expect((await app.request('/api/users')).status).toBe(200)
  })
})

describe('demoLogin', () => {
  it('只在演示模式下下发账号', () => {
    vi.stubEnv('DEMO_LOGIN_EMAIL', 'demo@example.com')
    vi.stubEnv('DEMO_LOGIN_PASSWORD', 'demo-password')
    vi.stubEnv('DEMO_MODE', 'false')
    expect(demoLogin()).toBeNull()
    vi.stubEnv('DEMO_MODE', 'true')
    expect(demoLogin()).toEqual({ email: 'demo@example.com', password: 'demo-password' })
    vi.stubEnv('DEMO_LOGIN_PASSWORD', '')
    expect(demoLogin()).toBeNull()
  })
})
