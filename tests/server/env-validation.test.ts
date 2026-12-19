// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Mock the logger before importing validateEnv
vi.mock('../../server/lib/logger', () => ({
  logger: {
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}))

import { validateEnv } from '../../server/lib/env'
import { logger } from '../../server/lib/logger'

const STRONG_SECRET = 'x'.repeat(48)

describe('validateEnv', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    vi.restoreAllMocks()
    process.env = { ...originalEnv }
    delete process.env.DATABASE_URL
    delete process.env.REDIS_URL
    delete process.env.JWT_SECRET
    delete process.env.NODE_ENV
  })

  afterEach(() => {
    process.env = originalEnv
  })

  it('warns when DATABASE_URL is missing in development', () => {
    validateEnv()
    const warnCalls = (logger.warn as ReturnType<typeof vi.fn>).mock.calls
    const joined = warnCalls.map((c) => c.join(' ')).join(' | ')
    expect(joined).toMatch(/DATABASE_URL/i)
  })

  it('mints a random per-process JWT_SECRET in development when unset', () => {
    const cfg = validateEnv()
    expect(cfg.JWT_SECRET.length).toBeGreaterThanOrEqual(32)
    const warnCalls = (logger.warn as ReturnType<typeof vi.fn>).mock.calls
    const joined = warnCalls.map((c) => c.join(' ')).join(' | ')
    expect(joined).toMatch(/JWT_SECRET/i)
  })

  it.each([
    'signaldesk-dev-jwt-secret-change-in-production',
    'your-jwt-secret-at-least-32-chars', // 曾写在 .env.example 里，长度够但人人都知道
  ])('exits in production when JWT_SECRET is a known insecure default: %s', (secret) => {
    const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    process.env.NODE_ENV = 'production'
    process.env.DATABASE_URL = 'postgresql://db.prod/app'
    process.env.REDIS_URL = 'redis://cache.prod:6379'
    process.env.JWT_SECRET = secret

    expect(() => validateEnv()).toThrow()
    expect(mockExit).toHaveBeenCalledWith(1)
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('JWT_SECRET')
    )
  })

  it('exits in production when JWT_SECRET is too short', () => {
    const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    process.env.NODE_ENV = 'production'
    process.env.DATABASE_URL = 'postgresql://db.prod/app'
    process.env.REDIS_URL = 'redis://cache.prod:6379'
    process.env.JWT_SECRET = 'tooshort'

    expect(() => validateEnv()).toThrow()
    expect(mockExit).toHaveBeenCalledWith(1)
  })

  it('exits in production when DATABASE_URL is missing', () => {
    const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    process.env.NODE_ENV = 'production'
    process.env.REDIS_URL = 'redis://cache.prod:6379'
    process.env.JWT_SECRET = STRONG_SECRET

    expect(() => validateEnv()).toThrow()
    expect(mockExit).toHaveBeenCalledWith(1)
  })

  it('accepts a strong secret in production and returns correct config', () => {
    process.env.NODE_ENV = 'production'
    process.env.DATABASE_URL = 'postgresql://db.prod/app'
    process.env.REDIS_URL = 'redis://cache.prod:6379'
    process.env.JWT_SECRET = STRONG_SECRET
    process.env.PORT = '4000'
    process.env.CORS_ORIGIN = 'https://signaldesk.example.com'

    const config = validateEnv()

    expect(config.DATABASE_URL).toBe('postgresql://db.prod/app')
    expect(config.REDIS_URL).toBe('redis://cache.prod:6379')
    expect(config.JWT_SECRET).toBe(STRONG_SECRET)
    expect(config.PORT).toBe(4000)
    expect(config.NODE_ENV).toBe('production')
  })

  it.each([
    ['http://192.0.2.10:3000', /without Secure/],
    ['http://localhost:3000', /still a local address/],
    ['https://signaldesk.example.com', null],
  ])('生产环境访问地址 %s 的启动提示', (url, expected) => {
    process.env.NODE_ENV = 'production'
    process.env.DATABASE_URL = 'postgresql://db.prod/app'
    process.env.REDIS_URL = 'redis://cache.prod:6379'
    process.env.JWT_SECRET = STRONG_SECRET
    process.env.WEBSITE_DOMAIN = url
    const warn = logger.warn as ReturnType<typeof vi.fn>
    warn.mockClear()

    validateEnv()

    const joined = warn.mock.calls.map((c) => c.at(-1)).join(' | ')
    if (expected) expect(joined).toMatch(expected)
    else expect(joined).not.toMatch(/WEBSITE_DOMAIN/)
  })

  it('warns in dev but does not exit when JWT_SECRET is unset', () => {
    const mockExit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    process.env.NODE_ENV = 'development'
    process.env.DATABASE_URL = 'postgresql://localhost/test'
    process.env.REDIS_URL = 'redis://localhost:6379'

    validateEnv()

    expect(mockExit).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalled()
  })
})
