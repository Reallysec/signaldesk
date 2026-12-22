// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import bcrypt from 'bcryptjs'
import { SignJWT, jwtVerify } from 'jose'
import { createHash, randomBytes, randomUUID } from 'crypto'
import { isPlainHttpSite } from './env'

// 正常启动路径下 validateEnv()（index.ts 最先执行）已把校验/铸出的密钥写回
// process.env.JWT_SECRET，这里读到的即那个单一真源。fallback 只兜「绕过 validateEnv
// 的独立导入」（脚本/测试），铸随机值而非硬编码公开默认——绝不用一个已知的稳定密钥签 token。
const JWT_SECRET = new TextEncoder().encode(
  process.env.JWT_SECRET || randomBytes(48).toString('hex')
)
const ACCESS_TOKEN_EXPIRATION = '15m'
/** refresh token 有效期（秒）；作废名单按同样的时长保留（session-revocation.ts） */
export const REFRESH_TOKEN_TTL_SEC = 7 * 24 * 3600
const REFRESH_TOKEN_EXPIRATION = `${REFRESH_TOKEN_TTL_SEC}s`
const COOKIE_NAME = 'session'
const REFRESH_COOKIE_NAME = 'refresh_token'

// ========== 密码 ==========

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12)
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash)
}

// ========== JWT ==========

export interface JwtPayload {
  sub: string       // Prisma User ID
  /** 当前作用域租户。OPS_ADMIN 切换租户后与 homeTenantId 不同，其他角色两者恒等 */
  tenantId: string
  /**
   * 归属租户（= User.tenantId）。auth() 用它与库里的行比对，不用 tenantId ——
   * 否则切换租户后每个请求都会被判「会话已失效」。旧 token 无此字段时按 tenantId 处理。
   */
  homeTenantId?: string
  email: string
  name: string
  role: string
  permissions: string[]
  /**
   * 会话令牌版本，对应 User.tokenVersion。改密/重置密码后该值自增，
   * 中间件校验 token 内版本与 DB 一致，不一致即判定会话已作废。
   * 兼容旧 token(无此字段)时按 0 处理。
   */
  tokenVersion?: number
  /**
   * 已通过密码、但尚未通过 2FA 的"半会话"标记。中间件 auth() 默认拒绝带此标记的
   * token(仅 /2fa/challenge 放行),防止开启 2FA 的账户仅凭密码就拿到可用会话。
   */
  mfaPending?: boolean
  /**
   * 租户强制 2FA 而本人尚未绑定：半会话(mfaPending)之上再打这个标记，
   * 只放行 /api/account/2fa/setup 与 /2fa/enable，绑定成功后 enable 重签完整会话。
   */
  mfaSetup?: boolean
  /** 只有 refresh token 带：type 固定为 refresh；sid 是会话编号，轮转时不变，退出登录按它作废 */
  type?: 'refresh'
  sid?: string
  /** 只有 refresh token 带：这次登录发生的时间（秒），轮转时不变。没有这一项（升级前签发）按不是刚登录算 */
  authTime?: number
}

const PREAUTH_TOKEN_EXPIRATION = '10m'

export async function signJwt(payload: JwtPayload): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(ACCESS_TOKEN_EXPIRATION)
    .sign(JWT_SECRET)
}

/**
 * 签发 2FA 待验证的半会话 token(mfaPending=true,短过期,无 refresh)。
 * 用户须在 /api/auth/2fa/challenge 通过 TOTP 后才换取完整会话。
 */
export async function signPreAuthJwt(payload: JwtPayload, opts?: { setup?: boolean }): Promise<string> {
  return new SignJWT({ ...payload, mfaPending: true, ...(opts?.setup ? { mfaSetup: true } : {}) })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(PREAUTH_TOKEN_EXPIRATION)
    .sign(JWT_SECRET)
}

/** @param session 续期 / 切换租户时传原会话的编号与登录时间，新登录不传（生成新的） */
export async function signRefreshToken(
  payload: JwtPayload,
  session: { sid: string; authTime?: number } = { sid: randomUUID(), authTime: Math.floor(Date.now() / 1000) }
): Promise<string> {
  // tenantId 带的是当前作用域：/refresh 重签时要保住切换后的租户，不能悄悄切回原租户
  return new SignJWT({ sub: payload.sub, tenantId: payload.tenantId, homeTenantId: payload.homeTenantId ?? payload.tenantId, tokenVersion: payload.tokenVersion ?? 0, type: 'refresh', sid: session.sid, authTime: session.authTime })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(REFRESH_TOKEN_EXPIRATION)
    .sign(JWT_SECRET)
}

export async function verifyJwt(token: string): Promise<JwtPayload | null> {
  try {
    const { payload } = await jwtVerify(token, JWT_SECRET)
    return payload as unknown as JwtPayload
  } catch {
    return null
  }
}

// ========== Cookie ==========

/**
 * 会话 Cookie 带不带 Secure：生产环境默认带，只有 WEBSITE_DOMAIN 明确配成非本机的 http:// 地址时不带。
 *
 * why 跟着配置的地址走：浏览器会丢弃 http 页面收到的 Secure Cookie，写死 Secure 等于没有 HTTPS
 * 就登录不了。why 本机地址不算：那是编排文件的默认值，表示「没配过」；已经挂在 HTTPS 反代后面、
 * 但没填这一项的老部署，升级后不该悄悄丢掉 Secure。
 */
export function cookieSecure(): boolean {
  return process.env.NODE_ENV === 'production' && !isPlainHttpSite(process.env.WEBSITE_DOMAIN)
}

export function sessionCookieString(token: string): string {
  const isProduction = process.env.NODE_ENV === 'production'
  const parts = [
    `${COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    isProduction ? 'SameSite=Strict' : 'SameSite=Lax',
    `Max-Age=${15 * 60}`, // 15 分钟，与 access token 一致
  ]
  if (cookieSecure()) parts.push('Secure')
  return parts.join('; ')
}

/**
 * refresh cookie 的 Path 是 `/`，不再限死 /api/auth/refresh。
 * why：前端 SSR 在整页加载（如直接打开 /tickets）遇到 401 时要拿 refresh_token 去换新会话，
 * 而浏览器只会把 cookie 发给 Path 匹配的路径，限在 /api/auth/refresh 下那趟 SSR 请求根本拿不到它。
 * 旧 Path 的残留 cookie 7 天后自然过期；getRefreshToken 按名字取，取到哪个都能用。
 */
export function refreshCookieString(token: string): string {
  const isProduction = process.env.NODE_ENV === 'production'
  const parts = [
    `${REFRESH_COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    isProduction ? 'SameSite=Strict' : 'SameSite=Lax',
    `Max-Age=${REFRESH_TOKEN_TTL_SEC}`, // 7 天
  ]
  if (cookieSecure()) parts.push('Secure')
  return parts.join('; ')
}

export function clearSessionCookieString(): string {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
}

/**
 * 两条：refresh cookie 曾经限在 Path=/api/auth/refresh，浏览器按 name+path 认 cookie，
 * 只清 Path=/ 那条的话老 cookie 还在，客户端 401 → /api/auth/refresh 又把会话续回来，
 * 表现为「退出登录后刷新还在线」。
 */
export function clearRefreshCookieStrings(): string[] {
  return [
    `${REFRESH_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
    `${REFRESH_COOKIE_NAME}=; Path=/api/auth/refresh; HttpOnly; SameSite=Lax; Max-Age=0`,
  ]
}

export function getRefreshToken(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${REFRESH_COOKIE_NAME}=([^;]+)`))
  return match?.[1] || null
}

export function getSessionToken(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]+)`))
  return match?.[1] || null
}

// ========== 密码重置 Token ==========

export function generateResetToken(): { token: string; expiresAt: Date } {
  return {
    token: randomBytes(32).toString('hex'),
    expiresAt: new Date(Date.now() + 3600_000), // 1 小时过期
  }
}

/**
 * 重置 token 落库前的哈希。
 *
 * why:token 是 256 位随机值,不存在爆破空间,所以不需要 bcrypt/加盐 —— 单轮
 * SHA-256 足够,且保持 O(1) 等值查询(带唯一索引)。存哈希的目的只有一个:
 * 让「读到数据库」不等于「能重置任何人的密码」。
 */
export function hashResetToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export { COOKIE_NAME, REFRESH_COOKIE_NAME }

// ========== 2FA 备份码 ==========

/**
 * 原子消费一枚备份码。返回 false 表示这枚码不存在或已被用掉。
 *
 * why 必须是单条 SQL：原实现是「读 backupCodes → 过滤掉这枚 → 写回」，
 * 读与写之间没有互斥。实测同一枚码并发提交两次，两边都读到它还在、
 * 两边都判定通过，于是一枚一次性备份码被花了两次 —— 对 2FA 来说这是
 * 直接的绕过窗口（攻击者只要与合法用户同时提交同一枚码即可）。
 *
 * array_remove + `WHERE $2 = ANY(backupCodes)` 让「检查」与「移除」发生在同一条
 * 语句里，由行锁串行化：并发时只有第一条 UPDATE 会命中，其余影响 0 行。
 */
export async function consumeBackupCode(
  userId: string,
  code: string
): Promise<boolean> {
  const { prisma } = await import('./prisma')
  const affected = await prisma.$executeRaw`
    UPDATE "User"
    SET "backupCodes" = array_remove("backupCodes", ${code})
    WHERE "id" = ${userId} AND ${code} = ANY("backupCodes")
  `
  return affected > 0
}
