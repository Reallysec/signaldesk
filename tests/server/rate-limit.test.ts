// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeEach, vi } from 'vitest'

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

// Mock the redis module so we always use in-memory fallback
vi.mock('../../server/lib/redis', () => ({
  getRedisConnection: () => {
    throw new Error('Redis not available')
  },
}))

// Import after mocking
import { SignJWT } from 'jose'
import { signJwt, signPreAuthJwt, signRefreshToken, sessionCookieString } from '../../server/lib/auth'
import {
  sessionOrIpKey,
  hasOwnRateLimit,
  rateLimiter,
  recordFailedAttempt,
  checkAccountLocked,
  clearFailedAttempts,
} from '../../server/middleware/rate-limit'

describe('sessionOrIpKey', () => {
  const ctx = (cookie?: string) =>
    ({ req: { header: () => cookie }, env: { incoming: { socket: { remoteAddress: '203.0.113.9' } } } }) as never

  it('伪造的 session 仍按 IP 计数，换一个值拿不到新配额', async () => {
    expect(await sessionOrIpKey(ctx('session=a'))).toBe('203.0.113.9')
    expect(await sessionOrIpKey(ctx('session=b'))).toBe('203.0.113.9')
    expect(await sessionOrIpKey(ctx())).toBe('203.0.113.9')
  })

  it('有效会话按会话计数', async () => {
    const token = await signJwt({ sub: 'u', tenantId: 't', email: 'a@b.c', name: 'A', role: 'L1_ANALYST', permissions: [] })
    expect(await sessionOrIpKey(ctx(sessionCookieString(token).split(';')[0]))).toMatch(/^sess:/)
  })

  it('同一把密钥签的其他 token（SSO 跳转状态、refresh、半会话）不算会话，按 IP 计数', async () => {
    const user = { sub: 'u', tenantId: 't', email: 'a@b.c', name: 'A', role: 'L1_ANALYST', permissions: [] }
    const ssoState = await new SignJWT({ state: 'x' }).setProtectedHeader({ alg: 'HS256' })
      .sign(new TextEncoder().encode(process.env.JWT_SECRET))
    for (const t of [ssoState, await signRefreshToken(user), await signPreAuthJwt(user)]) {
      expect(await sessionOrIpKey(ctx(`session=${t}`))).toBe('203.0.113.9')
    }
  })
})

describe('hasOwnRateLimit', () => {
  it('告警接入与 SCIM 有自己的配额，不占全站按 IP 的那一份', () => {
    expect(hasOwnRateLimit('/api/alerts/webhook/wazuh')).toBe(true)
    expect(hasOwnRateLimit('/api/scim/v2/Users')).toBe(true)
  })

  it('其余接口照旧受全站限流', () => {
    for (const p of ['/api/alerts', '/api/alerts/webhooks', '/api/auth/signin', '/api/open/tickets']) {
      expect(hasOwnRateLimit(p)).toBe(false)
    }
  })
})

describe('Account lockout (in-memory fallback)', () => {
  const _testEmail = `test-${Date.now()}@example.com`

  // Use a unique email per test to avoid cross-test contamination
  let email: string
  beforeEach(() => {
    email = `test-${Date.now()}-${Math.random()}@example.com`
  })

  it('recordFailedAttempt increments counter and returns count', async () => {
    const count1 = await recordFailedAttempt(email)
    expect(count1).toBe(1)

    const count2 = await recordFailedAttempt(email)
    expect(count2).toBe(2)

    const count3 = await recordFailedAttempt(email)
    expect(count3).toBe(3)
  })

  it('checkAccountLocked returns false when under threshold', async () => {
    await recordFailedAttempt(email)
    await recordFailedAttempt(email)
    await recordFailedAttempt(email)
    await recordFailedAttempt(email)

    const locked = await checkAccountLocked(email)
    expect(locked).toBe(false) // 4 attempts, threshold is 5
  })

  it('checkAccountLocked returns true after 5 failures', async () => {
    for (let i = 0; i < 5; i++) {
      await recordFailedAttempt(email)
    }

    const locked = await checkAccountLocked(email)
    expect(locked).toBe(true)
  })

  it('clearFailedAttempts resets the counter', async () => {
    for (let i = 0; i < 5; i++) {
      await recordFailedAttempt(email)
    }
    expect(await checkAccountLocked(email)).toBe(true)

    await clearFailedAttempts(email)
    expect(await checkAccountLocked(email)).toBe(false)
  })

  it('account is not locked for a fresh email', async () => {
    const freshEmail = `fresh-${Date.now()}@example.com`
    const locked = await checkAccountLocked(freshEmail)
    expect(locked).toBe(false)
  })

  // 审计 #16：锁定按邮箱 + IP 分桶，攻击者从自己的 IP 打错 5 次不能锁住受害人从别的 IP 登录
  it('lockout is scoped to email + ip, other ips stay unlocked', async () => {
    for (let i = 0; i < 5; i++) {
      await recordFailedAttempt(email, '10.0.0.1')
    }
    expect(await checkAccountLocked(email, '10.0.0.1')).toBe(true)
    expect(await checkAccountLocked(email, '10.0.0.2')).toBe(false)
    expect(await checkAccountLocked(email)).toBe(false)

    await clearFailedAttempts(email, '10.0.0.1')
    expect(await checkAccountLocked(email, '10.0.0.1')).toBe(false)
  })
})

/**
 * 回归护栏：不同限流器的计数器必须互相隔离。
 *
 * 原实现的键是 `ratelimit:${ip}`，不含任何限流器标识 —— 全局 200/min、
 * 登录 10/min、注册 5/min、忘记密码 3/min 共用同一个计数器。效果等于
 * 「所有接口都按最严的那条限」：实测 12 次 GET /api/health 之后，
 * 第一次登录就被 429，正常打开一次仪表盘即可把自己锁在登录之外。
 */
describe('rateLimiter 计数器按限流器命名空间隔离', () => {
  const SAME_IP = '203.0.113.7'
  const ctx = () =>
    ({
      req: { header: (h: string) => (h === 'x-forwarded-for' ? SAME_IP : undefined) },
      header: () => {},
      json: (body: unknown, status: number) => ({ __status: status, body }),
    }) as never

  async function hit(mw: ReturnType<typeof rateLimiter>) {
    let passed = false
    const res = await mw(ctx(), async () => { passed = true })
    return passed ? 200 : (res as { __status: number }).__status
  }

  it('一个限流器耗尽配额，不影响另一个同 IP 的限流器', async () => {
    // 用同一个 keyGenerator（固定 key）确保两者只差在 name 上
    const key = () => 'shared-ip'
    const loose = rateLimiter({ name: 'ns-loose', windowMs: 60_000, max: 20, keyGenerator: key })
    const strict = rateLimiter({ name: 'ns-strict', windowMs: 60_000, max: 3, keyGenerator: key })

    // 把宽松的那个打满 15 次（远超严格限流器的 3 次配额）
    for (let i = 0; i < 15; i++) expect(await hit(loose)).toBe(200)

    // 严格限流器此前从未被调用过，它自己的 3 次配额必须完好
    expect(await hit(strict)).toBe(200)
    expect(await hit(strict)).toBe(200)
    expect(await hit(strict)).toBe(200)
    expect(await hit(strict)).toBe(429) // 第 4 次才该被拒
  })

  it('同名限流器仍然共享计数（命名空间不是按实例区分）', async () => {
    const key = () => 'shared-ip-2'
    const a = rateLimiter({ name: 'ns-same', windowMs: 60_000, max: 2, keyGenerator: key })
    const b = rateLimiter({ name: 'ns-same', windowMs: 60_000, max: 2, keyGenerator: key })
    expect(await hit(a)).toBe(200)
    expect(await hit(b)).toBe(200)
    expect(await hit(a)).toBe(429)
  })
})
