// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { Hono } from 'hono'

/**
 * GET /api/admin/license 的回归护栏。
 *
 * 这个端点存在的理由是排错：许可证进 GRACE / EXPIRED / REVOKED 时，管理员在产品里
 * 得看得见原因，而不是只看到「自动分派突然不干活了」。
 *
 * 排错字段（指纹、上次校验时间）由企业版许可证实现给出，读模型字段白名单的护栏在
 * tests/ee/license-details.test.ts。社区版构建没有许可证实现：licensing=false，字段为空。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

// auth() / requireRoles() 是本用例的前置条件，不是被测对象（角色门禁本身由
// require-roles.test.ts 覆盖）。这里放行，专测响应体。
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (_c: unknown, next: () => Promise<void>) => next(),
  requireRoles: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))

const lic = vi.hoisted(() => ({
  details: null as null | { fingerprint: string | null; lastValidatedAt: Date | null; tokenFromEnv: boolean },
  licensing: true,
}))

vi.mock('../../server/services/license', () => ({
  getEdition: () => 'ENTERPRISE',
  getLicenseDetails: async () => lic.details,
  isLicensingAvailable: () => lic.licensing,
  getLicenseState: () => ({
    status: 'GRACE',
    mode: 'online',
    licenseId: 'LIC-TEST-ROUTE',
    licenseType: 'professional',
    expiryDate: '2027-01-01T00:00:00.000Z',
    features: ['ai_triage', 'auto_assignment'],
    reason: '心跳失败，宽限期内',
  }),
}))
vi.mock('../../server/services/instance-heartbeat', () => ({
  getInstanceStatus: () => ({ count: 1, needsLicense: false }),
}))

/* eslint-disable @typescript-eslint/no-explicit-any */
let app: Hono

beforeAll(async () => {
  const { licenseRoutes } = await import('../../server/routes/license')
  app = new Hono()
  app.route('/admin/license', licenseRoutes)
})

beforeEach(() => {
  lic.licensing = true
  lic.details = { fingerprint: 'fp-abc', lastValidatedAt: new Date('2026-08-31T00:00:00Z'), tokenFromEnv: true }
})

describe('GET /admin/license', () => {
  it('返回状态、到期、绑机指纹与已开通特征', async () => {
    const res = await app.request('/admin/license')
    expect(res.status).toBe(200)
    const body = (await res.json()) as any
    expect(body.success).toBe(true)
    expect(body.data).toMatchObject({
      status: 'GRACE',
      edition: 'ENTERPRISE',
      licenseId: 'LIC-TEST-ROUTE',
      fingerprint: 'fp-abc',
      reason: '心跳失败，宽限期内',
      tokenFromEnv: true,
      licensing: true,
      instances: { count: 1, needsLicense: false },
    })
    expect(body.data.features).toEqual(['ai_triage', 'auto_assignment'])
    // 剩余天数在服务端算 —— 客户端渲染期读当前时间是不纯操作，且宽限期以服务端时钟为准
    expect(typeof body.data.daysLeft).toBe('number')
    expect(body.data.lastValidatedAt).toBeTruthy()
  })

  it('社区版构建（没有许可证实现）：licensing=false，排错字段为空', async () => {
    lic.licensing = false
    lic.details = null
    const body = (await (await app.request('/admin/license')).json()) as any
    expect(body.data).toMatchObject({ licensing: false, fingerprint: null, lastValidatedAt: null, tokenFromEnv: false })
  })

  it('核心只有只读视图：激活 / 解绑在企业版', async () => {
    expect((await app.request('/admin/license', { method: 'POST' })).status).toBe(404)
    expect((await app.request('/admin/license', { method: 'DELETE' })).status).toBe(404)
  })
})
