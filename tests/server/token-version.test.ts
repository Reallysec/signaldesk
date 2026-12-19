// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 会话作废机制回归 —— 改密自增 tokenVersion,旧 token 失效。
 *
 * 中间件/refresh 路由靠「token 内 tokenVersion 与 DB 一致」判定会话是否有效,
 * 因此 access 与 refresh token 都必须携带 tokenVersion。此处只验证「携带」这层
 * 纯逻辑(不连 DB);跨版本拒绝的查库校验在 middleware/refresh 路由中执行。
 */
import { describe, it, expect } from 'vitest'
import {
  signJwt,
  signRefreshToken,
  verifyJwt,
  type JwtPayload,
} from '../../server/lib/auth'

const base: JwtPayload = {
  sub: 'u1',
  tenantId: 't1',
  email: 'a@b.com',
  name: 'A',
  role: 'OPS_ADMIN',
  permissions: [],
  tokenVersion: 3,
}

describe('token-version — 会话作废载体', () => {
  it('access token 携带 tokenVersion', async () => {
    const payload = await verifyJwt(await signJwt(base))
    expect(payload?.tokenVersion).toBe(3)
  })

  it('refresh token 携带 tokenVersion(供 refresh 时比对)', async () => {
    const payload = await verifyJwt(await signRefreshToken(base))
    expect((payload as any)?.tokenVersion).toBe(3)
    expect((payload as any)?.type).toBe('refresh')
  })

  it('未设置时 refresh token 回退为 0(兼容旧 token 语义)', async () => {
    const { tokenVersion, ...noVersion } = base
    const payload = await verifyJwt(await signRefreshToken(noVersion))
    expect((payload as any)?.tokenVersion).toBe(0)
  })
})
