// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createHash } from 'node:crypto'
import { getRefreshToken, REFRESH_TOKEN_TTL_SEC, verifyJwt } from './auth'
import { logger } from './logger'
import { getRedisConnection } from './redis'

/**
 * 退出登录后作废 refresh token。
 *
 * why：refresh token 是自包含的 JWT，有效 7 天。退出只清浏览器里的 Cookie 的话，
 * 之前被抄走的那份还能继续换新会话。按会话编号（sid，轮转时不变）记黑名单，
 * 同一次登录轮转出来的所有 refresh token 一起失效，其他设备不受影响。
 *
 * why 不自增 tokenVersion：那会把这个人的所有设备都踢下线。
 *
 * 存 Redis，跨实例生效；Redis 不可用时只记在本进程里，与 TOTP 防重放同一取舍：
 * 不因为它不可用就拒绝续期，否则 Redis 一断所有人都会掉线。
 */
const memRevoked = new Map<string, number>()

/** 会话编号；升级前签发的 token 没有 sid，用 token 自身的哈希顶替。重签时要传这个值，原 token 才能一起作废 */
export function sessionIdOf(token: string, sid: unknown): string {
  return typeof sid === 'string' && sid ? sid : createHash('sha256').update(token).digest('hex')
}

function readyRedis() {
  try {
    const redis = getRedisConnection()
    // 只认 ready：连接中发命令会一直等到 Redis 恢复（同 middleware/rate-limit.ts）
    return redis.status === 'ready' ? redis : null
  } catch {
    return null
  }
}

const keyOf = (id: string) => `session:revoked:${id}`

/** 作废请求里带的 refresh token。没有、过期或伪造的直接忽略 */
export async function revokeRefreshSession(cookieHeader: string | undefined): Promise<void> {
  const token = getRefreshToken(cookieHeader)
  const payload = token ? await verifyJwt(token) : null
  if (!token || payload?.type !== 'refresh') return
  const key = keyOf(sessionIdOf(token, payload.sid))

  const now = Date.now()
  for (const [k, expiresAt] of memRevoked) if (expiresAt <= now) memRevoked.delete(k)
  memRevoked.set(key, now + REFRESH_TOKEN_TTL_SEC * 1000)
  try {
    const redis = readyRedis()
    if (redis) await redis.set(key, '1', 'EX', REFRESH_TOKEN_TTL_SEC)
    else logger.warn('[Auth] Redis 不可用，退出登录只在本实例作废 refresh token')
  } catch (err) {
    logger.warn({ err }, '[Auth] 退出登录写入 Redis 失败，只在本实例作废 refresh token')
  }
}

export async function isRefreshSessionRevoked(token: string, sid: unknown): Promise<boolean> {
  const key = keyOf(sessionIdOf(token, sid))
  if ((memRevoked.get(key) ?? 0) > Date.now()) return true
  try {
    return (await readyRedis()?.exists(key)) === 1
  } catch {
    return false
  }
}

/**
 * 请求里 refresh token 对应的会话；没有、不是本人的、已退出的返回 null。
 * why 重签前必须有它：access token 在退出后还能用到自然过期，只凭它换发新会话，退出就白退了。
 */
export async function currentSession(
  cookieHeader: string | undefined,
  userId: string
): Promise<{ sid: string; authTime?: number } | null> {
  const token = getRefreshToken(cookieHeader)
  const payload = token ? await verifyJwt(token) : null
  if (!token || payload?.type !== 'refresh' || payload.sub !== userId) return null
  if (await isRefreshSessionRevoked(token, payload.sid)) return null
  return { sid: sessionIdOf(token, payload.sid), authTime: payload.authTime }
}
