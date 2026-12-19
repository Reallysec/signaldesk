// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 2FA 强制门禁回归 —— 修复"开了 2FA 仅凭密码即得可用会话"漏洞。
 *
 * 断言半会话(mfaPending)token 被 auth() 默认拒绝、仅 /2fa/challenge 放行,
 * 且完整会话 token 不带 mfaPending。
 */
import { describe, it, expect, vi } from 'vitest'

// auth() 现在每请求查一次账号状态（停用/tokenVersion 立即生效，见 middleware/auth.ts）。
// 这组测试只验 2FA 门禁的形状，不需要真库：把账号查询桩成「u1 在职、tokenVersion=0」。
vi.mock('../../server/lib/prisma', () => ({
  prisma: {
    user: {
      // role/permissions 与 tenant 状态也在 auth() 那次查询里取（审计 #7 #13）
      findUnique: async ({ where }: { where: { id: string } }) => {
        const base = {
          tenantId: 't1', tokenVersion: 0, isActive: true, status: 'ACTIVE', isDeleted: false,
          assignmentGroups: [], role: 'L1_ANALYST', permissions: ['db-perm'],
          tenant: { status: 'ACTIVE', isDeleted: false },
        }
        if (where.id === 'u1') return base
        if (where.id === 'u-suspended-tenant') return { ...base, tenant: { status: 'SUSPENDED', isDeleted: false } }
        if (where.id === 'u-deleted-tenant') return { ...base, tenant: { status: 'ACTIVE', isDeleted: true } }
        return null
      },
    },
  },
}))
import { HTTPException } from 'hono/http-exception'
import type { Context, Next } from 'hono'

import {
  signJwt,
  signPreAuthJwt,
  signRefreshToken,
  verifyJwt,
  sessionCookieString,
  getSessionToken,
  type JwtPayload,
} from '../../server/lib/auth'
import { auth } from '../../server/middleware/auth'

const payload: JwtPayload = {
  sub: 'u1',
  tenantId: 't1',
  email: 'a@b.com',
  name: 'A',
  role: 'OPS_ADMIN',
  permissions: [],
}

// 最小 Hono Context 桩:只实现 auth() 中间件用到的面。
function fakeCtx(token: string) {
  const store: Record<string, unknown> = {}
  const cookie = sessionCookieString(token).split(';')[0] // "session=<token>"
  const c = {
    req: { header: (k: string) => (k.toLowerCase() === 'cookie' ? cookie : undefined) },
    set: (k: string, v: unknown) => {
      store[k] = v
    },
    get: (k: string) => store[k],
    header: () => {},
  } as unknown as Context
  return { c, store }
}

async function run(mw: ReturnType<typeof auth>, token: string) {
  const { c, store } = fakeCtx(token)
  let nextCalled = false
  const next: Next = async () => {
    nextCalled = true
  }
  let thrown: unknown
  try {
    await mw(c, next)
  } catch (e) {
    thrown = e
  }
  return { nextCalled, store, thrown }
}

describe('2FA 半会话 token 形状', () => {
  it('signPreAuthJwt 带 mfaPending=true', async () => {
    const p = await verifyJwt(await signPreAuthJwt(payload))
    expect(p?.mfaPending).toBe(true)
  })

  it('完整会话 signJwt 不带 mfaPending', async () => {
    const p = await verifyJwt(await signJwt(payload))
    expect(p?.mfaPending).toBeUndefined()
  })

  it('cookie 里能取回 token', async () => {
    const tok = await signPreAuthJwt(payload)
    expect(getSessionToken(sessionCookieString(tok).split(';')[0])).toBe(tok)
  })
})

describe('auth() 中间件 2FA 门禁', () => {
  it('半会话 token → 默认拒绝(403 mfaRequired)', async () => {
    const { nextCalled, thrown } = await run(auth(), await signPreAuthJwt(payload))
    expect(nextCalled).toBe(false)
    expect(thrown).toBeInstanceOf(HTTPException)
    expect((thrown as HTTPException).status).toBe(403)
    expect((thrown as HTTPException).message).toBe('mfaRequired')
  })

  it('半会话 token + allowMfaPending → 放行(challenge 端点)', async () => {
    const { nextCalled, store, thrown } = await run(
      auth({ allowMfaPending: true }),
      await signPreAuthJwt(payload)
    )
    expect(thrown).toBeUndefined()
    expect(nextCalled).toBe(true)
    expect((store.user as { userId: string }).userId).toBe('u1')
  })

  it('refresh token 放进 session cookie → 401，只能拿去 /refresh 换', async () => {
    const { nextCalled, thrown } = await run(auth(), await signRefreshToken(payload))
    expect(nextCalled).toBe(false)
    expect((thrown as HTTPException).status).toBe(401)
  })

  it('完整会话 token → 正常放行', async () => {
    const { nextCalled, thrown } = await run(auth(), await signJwt(payload))
    expect(thrown).toBeUndefined()
    expect(nextCalled).toBe(true)
  })
})

describe('auth() 中间件 mfaSetup 半会话(租户强制 2FA 未绑定)', () => {
  it('signPreAuthJwt({ setup }) 同时带 mfaPending 与 mfaSetup', async () => {
    const p = await verifyJwt(await signPreAuthJwt(payload, { setup: true }))
    expect(p?.mfaPending).toBe(true)
    expect(p?.mfaSetup).toBe(true)
  })

  it('默认拒绝(403 mfaSetupRequired)', async () => {
    const { nextCalled, thrown } = await run(auth(), await signPreAuthJwt(payload, { setup: true }))
    expect(nextCalled).toBe(false)
    expect((thrown as HTTPException).status).toBe(403)
    expect((thrown as HTTPException).message).toBe('mfaSetupRequired')
  })

  it('allowMfaSetup 放行 mfaSetup 半会话', async () => {
    const { nextCalled, thrown } = await run(
      auth({ allowMfaSetup: true }),
      await signPreAuthJwt(payload, { setup: true })
    )
    expect(thrown).toBeUndefined()
    expect(nextCalled).toBe(true)
  })

  it('allowMfaSetup 不放行普通 mfaPending 半会话', async () => {
    const { nextCalled, thrown } = await run(auth({ allowMfaSetup: true }), await signPreAuthJwt(payload))
    expect(nextCalled).toBe(false)
    expect((thrown as HTTPException).message).toBe('mfaRequired')
  })
})

describe('auth() 用库里的角色与租户状态(审计 #7 #13)', () => {
  it('role/permissions 以库为准，覆盖 JWT', async () => {
    const { store } = await run(auth(), await signJwt(payload))
    const user = store.user as { role: string; permissions: string[] }
    expect(user.role).toBe('L1_ANALYST')
    expect(user.permissions).toEqual(['db-perm'])
  })

  it('租户 SUSPENDED / 软删 → 401', async () => {
    for (const sub of ['u-suspended-tenant', 'u-deleted-tenant']) {
      const { nextCalled, thrown } = await run(auth(), await signJwt({ ...payload, sub }))
      expect(nextCalled).toBe(false)
      expect((thrown as HTTPException).status).toBe(401)
    }
  })
})
