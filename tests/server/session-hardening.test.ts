// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/** 退出登录作废 refresh token；绑定 2FA 先核对当前密码或要求刚登录过。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const h = vi.hoisted(() => ({ user: null as Record<string, unknown> | null, updates: 0 }))
vi.mock('../../server/lib/prisma', () => ({
  prisma: {
    user: {
      findFirst: async () => h.user,
      findUnique: async () => h.user,
      update: async () => { h.updates++; return h.user },
    },
    tenant: { findUnique: async () => ({ status: 'ACTIVE', isDeleted: false }) },
  },
}))
vi.mock('../../server/services/audit', () => ({ writeAuditLog: vi.fn() }))
vi.mock('../../server/lib/redis', () => ({ getRedisConnection: () => { throw new Error('no redis') } }))

const { SignJWT } = await import('jose')
const { Hono } = await import('hono')
const { errorHandler } = await import('../../server/middleware/error-handler')
const { authRoutes } = await import('../../server/routes/auth')
const { accountRoutes } = await import('../../server/routes/account')
const { hashPassword, signJwt, signPreAuthJwt, signRefreshToken } = await import('../../server/lib/auth')

const app = new Hono()
app.onError(errorHandler)
app.route('/api/auth', authRoutes)
app.route('/api/account', accountRoutes)

const payload = { sub: 'u1', tenantId: 't1', email: 'a@b.c', name: 'A', role: 'L1_ANALYST', permissions: [] }
const password = await hashPassword('Right#Passw0rd')

beforeEach(() => {
  h.updates = 0
  h.user = {
    id: 'u1', tenantId: 't1', email: 'a@b.c', name: 'A', role: 'L1_ANALYST', permissions: [], tokenVersion: 0,
    isActive: true, isDeleted: false, status: 'ACTIVE', assignmentGroups: [], totpEnabled: false,
    password, ssoProvider: null, tenant: { status: 'ACTIVE', isDeleted: false },
  }
})

const post = (path: string, cookie: string, body?: unknown) =>
  app.request(path, {
    method: 'POST',
    headers: { cookie, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
const refreshOf = (res: Response) =>
  res.headers.getSetCookie().find((s) => s.startsWith('refresh_token='))!.split(';')[0]

describe('退出登录', () => {
  it('退出后，之前的 refresh token 和轮转出来的都不能再续期', async () => {
    const first = `refresh_token=${await signRefreshToken(payload)}`
    const rotated = refreshOf(await post('/api/auth/refresh', first))
    expect((await post('/api/auth/refresh', first)).status).toBe(200)

    expect((await post('/api/auth/signout', rotated)).status).toBe(200)
    expect((await post('/api/auth/refresh', first)).status).toBe(401)
    expect((await post('/api/auth/refresh', rotated)).status).toBe(401)
  })

  it('升级前签发、没有 sid 的 refresh token：轮转后退出，原来那份也作废', async () => {
    const legacy = await new SignJWT({ tenantId: 't1', tokenVersion: 0, type: 'refresh' })
      .setProtectedHeader({ alg: 'HS256' }).setSubject('u1').setIssuedAt().setExpirationTime('7d')
      .sign(new TextEncoder().encode(process.env.JWT_SECRET))
    const first = `refresh_token=${legacy}`
    const rotated = refreshOf(await post('/api/auth/refresh', first))
    await post('/api/auth/signout', rotated)
    expect((await post('/api/auth/refresh', first)).status).toBe(401)
    expect((await post('/api/auth/refresh', rotated)).status).toBe(401)
  })

  it('不影响同一用户的其他登录', async () => {
    const here = `refresh_token=${await signRefreshToken(payload)}`
    const other = `refresh_token=${await signRefreshToken(payload)}`
    await post('/api/auth/signout', here)
    expect((await post('/api/auth/refresh', other)).status).toBe(200)
  })

  it('没有或伪造的 refresh token：照常退出', async () => {
    expect((await post('/api/auth/signout', 'refresh_token=junk')).status).toBe(200)
    expect((await post('/api/auth/signout', '')).status).toBe(200)
  })
})

describe('绑定 2FA 先核对当前密码', () => {
  const setup = async (body: unknown, token?: string, refresh?: string) => {
    const cookie = `session=${token ?? (await signJwt(payload))}${refresh ? `; refresh_token=${refresh}` : ''}`
    const res = await post('/api/account/2fa/setup', cookie, body)
    return { status: res.status, body: await res.json() }
  }

  it('没带密码：只说要密码，不给密钥也不写库', async () => {
    const r = await setup({})
    expect(r.body.data).toEqual({ passwordRequired: true })
    expect(h.updates).toBe(0)
  })

  it('密码错 400，密码对才给密钥', async () => {
    expect((await setup({ currentPassword: 'wrong' })).status).toBe(400)
    expect(h.updates).toBe(0)
    expect((await setup({ currentPassword: 'Right#Passw0rd' })).body.data.secret).toBeTruthy()
  })

  it('刚用密码登录、被要求绑定的半会话：不再问', async () => {
    expect((await setup({}, await signPreAuthJwt(payload, { setup: true }))).body.data.secret).toBeTruthy()
  })

  it('接了企业身份源的账号（含 LDAP）：10 分钟内登录过才给密钥', async () => {
    h.user!.ssoProvider = 'LDAP'
    const now = Math.floor(Date.now() / 1000)
    expect((await setup({})).status).toBe(403) // 只偷到 access token
    expect((await setup({}, undefined, await signRefreshToken(payload, { sid: 's1', authTime: now - 3600 }))).status).toBe(403)
    expect((await setup({}, undefined, await signRefreshToken(payload, { sid: 's2' }))).status).toBe(403) // 升级前签发
    expect((await setup({}, undefined, await signRefreshToken({ ...payload, sub: 'u2' }))).status).toBe(403) // 别人的
    expect(h.updates).toBe(0)
    expect((await setup({}, undefined, await signRefreshToken(payload))).body.data.secret).toBeTruthy()
  })

  it('续期不会把旧登录变成刚登录', async () => {
    h.user!.ssoProvider = 'OIDC'
    const old = await signRefreshToken(payload, { sid: 's3', authTime: Math.floor(Date.now() / 1000) - 3600 })
    const rotated = refreshOf(await post('/api/auth/refresh', `refresh_token=${old}`)).split('=')[1]
    expect((await setup({}, undefined, rotated)).status).toBe(403)
  })

  it('带密码的 setup 与改密码共用每分钟 5 次', async () => {
    h.user = { ...h.user!, id: 'u-limit' }
    const token = await signJwt({ ...payload, sub: 'u-limit' })
    const codes: number[] = []
    for (let i = 0; i < 6; i++) codes.push((await setup({ currentPassword: 'wrong' }, token)).status)
    expect(codes).toEqual([400, 400, 400, 400, 400, 429])
  })
})
