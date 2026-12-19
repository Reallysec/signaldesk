// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from 'vitest'

/** 头像只给同租户的人看：文件名是 <userId>.<ext>，别的租户的成员 id 取不到 */
process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const users = [{ id: 'u-same', tenantId: 't1' }, { id: 'u-other', tenantId: 't2' }]
vi.mock('../../server/lib/prisma', () => ({
  prisma: {
    user: {
      count: vi.fn(async ({ where }: any) => users.filter((u) => u.id === where.id && u.tenantId === where.tenantId).length),
    },
  },
}))
vi.mock('../../server/lib/storage', () => ({
  saveObject: vi.fn(),
  readObject: vi.fn(async () => Buffer.from([0x89, 0x50, 0x4e, 0x47])),
}))
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', 't1')
    c.set('user', { userId: 'u-viewer', role: 'L1_ANALYST', tenantId: 't1' })
    await next()
  },
  tenantUsable: vi.fn(),
}))

const { Hono } = await import('hono')
const { authRoutes } = await import('../../server/routes/auth')
const { errorHandler } = await import('../../server/middleware/error-handler')
const app = new Hono()
app.onError(errorHandler)
app.route('/api/auth', authRoutes)

describe('GET /api/auth/avatars/:filename', () => {
  it('同租户成员的头像：200', async () => {
    const res = await app.request('/api/auth/avatars/u-same.png')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
  })

  it('别的租户成员 / 不存在的 id：404', async () => {
    expect((await app.request('/api/auth/avatars/u-other.png')).status).toBe(404)
    expect((await app.request('/api/auth/avatars/ghost.png')).status).toBe(404)
  })
})
