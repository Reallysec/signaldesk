// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * requireRoles 角色门禁回归 —— 修复 users/configs/tenants 越权漏洞。
 *
 * 断言:角色命中放行、角色不命中 403、无 user(未认证)403。
 */
import { describe, it, expect } from 'vitest'
import { HTTPException } from 'hono/http-exception'
import type { Context, Next } from 'hono'

import { requireRoles } from '../../server/middleware/auth'

// 最小 Context 桩:requireRoles 只用到 c.get('user')。
function fakeCtx(user: unknown) {
  const store: Record<string, unknown> = { user }
  return {
    get: (k: string) => store[k],
  } as unknown as Context
}

async function run(roles: string[], user: unknown) {
  const c = fakeCtx(user)
  let nextCalled = false
  const next: Next = async () => {
    nextCalled = true
  }
  let thrown: unknown
  try {
    await requireRoles(...roles)(c, next)
  } catch (e) {
    thrown = e
  }
  return { nextCalled, thrown }
}

describe('requireRoles 角色门禁', () => {
  it('角色命中 → 放行', async () => {
    const { nextCalled, thrown } = await run(
      ['SOC_MANAGER', 'OPS_ADMIN'],
      { userId: 'u1', role: 'OPS_ADMIN' }
    )
    expect(thrown).toBeUndefined()
    expect(nextCalled).toBe(true)
  })

  it('角色不命中 → 403 权限不足', async () => {
    const { nextCalled, thrown } = await run(
      ['SOC_MANAGER', 'OPS_ADMIN'],
      { userId: 'u2', role: 'L1_ANALYST' }
    )
    expect(nextCalled).toBe(false)
    expect(thrown).toBeInstanceOf(HTTPException)
    expect((thrown as HTTPException).status).toBe(403)
  })

  it('无 user(未认证) → 403', async () => {
    const { nextCalled, thrown } = await run(['OPS_ADMIN'], undefined)
    expect(nextCalled).toBe(false)
    expect((thrown as HTTPException).status).toBe(403)
  })
})
