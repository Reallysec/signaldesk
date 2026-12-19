// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { afterEach, describe, it, expect, vi } from 'vitest'
import {
  hashPassword,
  verifyPassword,
  signJwt,
  signRefreshToken,
  verifyJwt,
  sessionCookieString,
  refreshCookieString,
  getSessionToken,
  type JwtPayload,
} from '../../server/lib/auth'

const samplePayload: JwtPayload = {
  sub: 'user-123',
  tenantId: 'tenant-456',
  email: 'test@example.com',
  name: 'Test User',
  role: 'analyst',
  permissions: ['read', 'write'],
}

describe('Password hashing', () => {
  it('hashPassword + verifyPassword round trip succeeds', async () => {
    const hash = await hashPassword('MyP@ssw0rd!')
    expect(hash).not.toBe('MyP@ssw0rd!')
    const valid = await verifyPassword('MyP@ssw0rd!', hash)
    expect(valid).toBe(true)
  })

  it('verifyPassword returns false for wrong password', async () => {
    const hash = await hashPassword('MyP@ssw0rd!')
    const valid = await verifyPassword('WrongPass1!', hash)
    expect(valid).toBe(false)
  })
})

describe('JWT signing and verification', () => {
  it('signJwt + verifyJwt round trip returns the payload', async () => {
    const token = await signJwt(samplePayload)
    expect(typeof token).toBe('string')

    const decoded = await verifyJwt(token)
    expect(decoded).not.toBeNull()
    expect(decoded!.sub).toBe('user-123')
    expect(decoded!.tenantId).toBe('tenant-456')
    expect(decoded!.email).toBe('test@example.com')
    expect(decoded!.role).toBe('analyst')
  })

  it('verifyJwt returns null for an invalid token', async () => {
    const result = await verifyJwt('not-a-valid-jwt-token')
    expect(result).toBeNull()
  })

  it('verifyJwt returns null for a tampered token', async () => {
    const token = await signJwt(samplePayload)

    // 改载荷段，而不是签名的最后一个字符。
    //
    // why：HS256 签名是 32 字节 = 43 个 base64url 字符，最后一个字符只承载 2 个有效位，
    // 低 4 位是解码时直接丢弃的填充 —— 每 4 个字符解出同一个字节。原实现把末位换成 'A'，
    // 当原末位恰好落在同一组里时，解码出的签名字节**完全没变**，验签照样通过，
    // 断言随即失败。实测碰撞概率 4/64 ≈ 6.3%，是一条会随机把 CI 染红、
    // 而且那 6.3% 的运行里根本没在测「篡改被拒」的假测试。
    const [header, payload, signature] = token.split('.')
    const tamperedPayload = Buffer.from(
      JSON.stringify({ ...samplePayload, role: 'OPS_ADMIN' })
    ).toString('base64url')
    expect(tamperedPayload).not.toBe(payload) // 确保确实改了内容

    const result = await verifyJwt(`${header}.${tamperedPayload}.${signature}`)
    expect(result).toBeNull()
  })

  it('verifyJwt returns null when the signature bytes are altered', async () => {
    const token = await signJwt(samplePayload)
    const [header, payload, signature] = token.split('.')
    // 改签名的**首**字符：它的 6 位全部有效，一定会改变解码后的字节
    const flipped = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1)
    expect(flipped).not.toBe(signature)

    const result = await verifyJwt(`${header}.${payload}.${flipped}`)
    expect(result).toBeNull()
  })

  it('signRefreshToken produces a token with type "refresh"', async () => {
    const token = await signRefreshToken(samplePayload)
    expect(typeof token).toBe('string')

    const decoded = await verifyJwt(token)
    expect(decoded).not.toBeNull()
    expect((decoded as any).type).toBe('refresh')
    expect(decoded!.sub).toBe('user-123')
    expect(decoded!.tenantId).toBe('tenant-456')
  })
})

describe('Cookie utilities', () => {
  it('sessionCookieString includes HttpOnly', () => {
    const cookie = sessionCookieString('some-token-value')
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('session=some-token-value')
    expect(cookie).toContain('SameSite=Lax')
    expect(cookie).toContain('Path=/')
  })

  describe('生产环境的 Secure 跟着 WEBSITE_DOMAIN 走', () => {
    afterEach(() => vi.unstubAllEnvs())
    it.each([
      ['https://sd.example.com', true],
      ['http://192.0.2.10:3000', false],
      ['HTTP://sd.example.com', false],
      // 没配过（编排文件默认的本机地址）维持 Secure：老的 HTTPS 部署升级后不能悄悄丢掉
      ['http://localhost:3000', true],
      ['', true],
    ])('%s → %s', (url, secure) => {
      vi.stubEnv('NODE_ENV', 'production')
      vi.stubEnv('WEBSITE_DOMAIN', url)
      for (const cookie of [sessionCookieString('t'), refreshCookieString('t')]) {
        expect(cookie.includes('; Secure')).toBe(secure)
        expect(cookie).toContain('SameSite=Strict')
      }
    })
  })

  it('getSessionToken extracts token from cookie header', () => {
    const token = getSessionToken('session=abc123; other=xyz')
    expect(token).toBe('abc123')
  })

  it('getSessionToken returns null for missing cookie', () => {
    const token = getSessionToken(undefined)
    expect(token).toBeNull()
  })

  it('getSessionToken returns null when session cookie is absent', () => {
    const token = getSessionToken('other=xyz; another=123')
    expect(token).toBeNull()
  })
})
