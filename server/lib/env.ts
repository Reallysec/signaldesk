// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { randomBytes } from 'node:crypto'
import { logger } from './logger'

interface EnvConfig {
  DATABASE_URL: string
  REDIS_URL: string
  JWT_SECRET: string
  PORT: number
  NODE_ENV: string
  API_DOMAIN: string
  WEBSITE_DOMAIN: string
  CORS_ORIGIN: string
}

/**
 * 开发环境的 Redis 兜底地址。
 *
 * why 导出而不是各写各的：lib/redis.ts 曾经自己写死一份带口令的默认值，
 * 与这里的默认值不一致 ——
 * 同一个变量两套默认，谁生效取决于哪个模块先读，而且口令进了源码。
 * 默认值只留这一份，真实口令一律由 REDIS_URL 环境变量给（见 .env.example）。
 */
export const DEV_REDIS_URL = 'redis://localhost:6379'

const MIN_SECRET_LENGTH = 32

const INSECURE_DEFAULTS = new Set<string>([
  // Historical dev defaults we actively reject in production.
  'signaldesk-dev-jwt-secret-change-in-production',
  'your-jwt-secret-at-least-32-chars',
  'change-in-production',
  'changeme',
  'secret',
])

function fail(msg: string): never {
  logger.error(msg)
  process.exit(1)
  // Safety net: if something mocks process.exit (e.g. in tests), still abort
  // so the caller doesn't continue with partially-validated config.
  throw new Error(msg)
}

function looksLocal(url: string | undefined): boolean {
  if (!url) return false
  return /localhost|127\.0\.0\.1|::1/i.test(url)
}

/** 配置的访问地址是非本机的 http://（没有 TLS）。会话 Cookie 据此决定带不带 Secure，见 lib/auth.ts */
export function isPlainHttpSite(url: string | undefined): boolean {
  return /^http:\/\//i.test(url?.trim() ?? '') && !looksLocal(url)
}

export function validateEnv(): EnvConfig {
  const nodeEnv = process.env.NODE_ENV || 'development'
  const isProd = nodeEnv === 'production'

  // ---------- DATABASE_URL ----------
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl) {
    if (isProd) fail('CRITICAL: DATABASE_URL is required in production')
    logger.warn('DATABASE_URL not set — Prisma will fail to connect')
  }

  if (isProd && looksLocal(databaseUrl)) {
    logger.warn({ hint: databaseUrl?.replace(/\/\/[^@]*@/, '//***@') }, 'DATABASE_URL points at a local host in production — is this intentional?')
  }

  // ---------- REDIS_URL ----------
  const redisUrl = process.env.REDIS_URL
  if (isProd && !redisUrl) fail('CRITICAL: REDIS_URL is required in production')

  // ---------- JWT_SECRET ----------
  let jwtSecret = process.env.JWT_SECRET

  if (isProd) {
    if (!jwtSecret) fail('CRITICAL: JWT_SECRET is required in production')
    if (INSECURE_DEFAULTS.has(jwtSecret)) {
      fail('CRITICAL: JWT_SECRET is a known insecure default. Generate a strong value (32+ bytes).')
    }
    if (jwtSecret.length < MIN_SECRET_LENGTH) {
      fail(`CRITICAL: JWT_SECRET must be at least ${MIN_SECRET_LENGTH} characters in production (got ${jwtSecret.length})`)
    }
  } else {
    if (!jwtSecret || INSECURE_DEFAULTS.has(jwtSecret) || jwtSecret.length < MIN_SECRET_LENGTH) {
      // In dev, mint a random per-process secret so dev tokens don't survive restarts
      // and developers never accidentally ship a stable default.
      jwtSecret = randomBytes(48).toString('hex')
      logger.warn(
        'JWT_SECRET missing, weak, or set to a known default — using a random per-process value for development. Tokens will invalidate on server restart.'
      )
    }
  }

  // why：lib/auth.ts 等模块在加载时直接读 process.env.JWT_SECRET 来签发/验证 token。
  // 这里校验/铸出的值必须写回环境变量，否则 dev 铸的随机密钥被丢弃、实际用的是各模块
  // 自己的 fallback，令本函数的校验形同虚设。validateEnv() 在 index.ts 最先调用（早于
  // 任何路由/auth 导入），写回后 auth.ts 顶层 const 求值即可拿到这个单一真源。
  process.env.JWT_SECRET = jwtSecret

  // ---------- PORT ----------
  const port = parseInt(process.env.PORT || '3000', 10)
  if (!Number.isFinite(port) || port <= 0 || port > 65535) {
    fail(`CRITICAL: invalid PORT=${process.env.PORT}`)
  }

  // ---------- CORS ----------
  const corsOrigin = process.env.CORS_ORIGIN || 'http://localhost:5173'

  // ---------- 访问地址 ----------
  const websiteDomain = process.env.WEBSITE_DOMAIN || 'http://localhost:5173'
  if (isProd && isPlainHttpSite(websiteDomain)) {
    logger.warn({ websiteDomain }, 'WEBSITE_DOMAIN uses http:// — session cookies are sent without Secure and can be read on the network. Put HTTPS in front and change it to https:// when you can.')
  } else if (isProd && looksLocal(websiteDomain)) {
    logger.warn({ websiteDomain }, 'WEBSITE_DOMAIN is still a local address — set it to the address users open in the browser. Until then, sign-in over plain http:// from another machine will not work, and links in emails point to localhost.')
  }

  return {
    DATABASE_URL: databaseUrl || '',
    REDIS_URL: redisUrl || DEV_REDIS_URL,
    JWT_SECRET: jwtSecret!,
    PORT: port,
    NODE_ENV: nodeEnv,
    API_DOMAIN: process.env.API_DOMAIN || 'http://localhost:3000',
    WEBSITE_DOMAIN: websiteDomain,
    CORS_ORIGIN: corsOrigin,
  }
}
