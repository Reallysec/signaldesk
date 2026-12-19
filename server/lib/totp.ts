// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 自研 TOTP(RFC 6238)+ Base32 —— SuperTokens 免费版不支持 MFA,自己实现。
 *
 * 登录流程(/api/auth/2fa/challenge)与账户管理(/api/account/2fa/*)共用同一套
 * 校验逻辑,故抽到这里,避免两处实现漂移(否则登录门禁与设置页可能对同一个码
 * 给出不同结论)。
 */
import { createHmac } from 'crypto'

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function base32Encode(buf: Buffer): string {
  let bits = 0,
    val = 0,
    out = ''
  for (const b of buf) {
    val = (val << 8) | b
    bits += 8
    while (bits >= 5) {
      out += B32[(val >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31]
  return out
}

export function base32Decode(s: string): Buffer {
  const m = new Map(Array.from(B32).map((c, i) => [c, i]))
  let bits = 0,
    val = 0
  const out: number[] = []
  for (const c of s.toUpperCase()) {
    const v = m.get(c)
    if (v === undefined) continue
    val = (val << 5) | v
    bits += 5
    if (bits >= 8) {
      out.push((val >>> (bits - 8)) & 255)
      bits -= 8
    }
  }
  return Buffer.from(out)
}

export function generateTotpCode(secret: string, step = 0): string {
  const key = base32Decode(secret)
  const t = Math.floor(Date.now() / 1000 / 30) + step
  const buf = Buffer.alloc(8)
  buf.writeBigUInt64BE(BigInt(t))
  const h = createHmac('sha1', key).update(buf).digest()
  const o = h[h.length - 1] & 0x0f
  const c =
    (((h[o] & 0x7f) << 24) |
      ((h[o + 1] & 0xff) << 16) |
      ((h[o + 2] & 0xff) << 8) |
      (h[o + 3] & 0xff)) %
    1000000
  return c.toString().padStart(6, '0')
}

/** 校验 6 位 TOTP。窗口 [-1,0,1]=±30s,容忍时钟漂移与输入延迟。 */
export function verifyTotpCode(secret: string, code: string): boolean {
  return [-1, 0, 1].some((s) => generateTotpCode(secret, s) === code)
}

// ========== 一次性防重放 ==========

/** 内存降级用的已用码集合(Redis 不可用时) */
const memUsed = new Map<string, number>()

/**
 * 标记一个 TOTP 码为「已用」。返回 false 表示该码此前已被用过(重放)。
 *
 * why:RFC 6238 §5.2 要求每个码只接受一次。verifyTotpCode 的 ±1 窗口意味着同一个
 * 6 位码在 90 秒内一直有效 —— 肩窥/中间人抓到一次就能在窗口内复用。这里用
 * Redis SETNX 做跨实例的一次性消费,TTL 覆盖整个容忍窗口。
 *
 * fail-open 的取舍:Redis 挂掉时退化为进程内 Map(单实例仍有效,多实例退化)。
 * 绝不因为防重放存储不可用就拒绝合法登录 —— 那是把可用性事故升级成全员锁死。
 */
export async function consumeTotpCode(userId: string, code: string): Promise<boolean> {
  const key = `totp:used:${userId}:${code}`
  const TTL_SEC = 90 // 覆盖 [-1,0,1] 共三个 30s 步长

  try {
    const { getRedisConnection } = await import('./redis')
    const redis = getRedisConnection()
    // 只认 ready：连接中发命令会一直等到 Redis 恢复，登录卡住（同 middleware/rate-limit.ts）
    if (redis.status === 'ready') {
      const ok = await redis.set(key, '1', 'EX', TTL_SEC, 'NX')
      return ok === 'OK'
    }
  } catch {
    // 落到内存降级
  }

  const now = Date.now()
  for (const [k, expiresAt] of memUsed) {
    if (expiresAt <= now) memUsed.delete(k)
  }
  if (memUsed.has(key)) return false
  memUsed.set(key, now + TTL_SEC * 1000)
  return true
}
