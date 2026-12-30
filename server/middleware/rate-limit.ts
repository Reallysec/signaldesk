// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { Context, Next } from 'hono'
import { createHash } from 'node:crypto'
import { getSessionToken, verifyJwt } from '../lib/auth'
import { getRedisConnection } from '../lib/redis'

// ---------------------------------------------------------------------------
// 类型定义
// ---------------------------------------------------------------------------

interface RateLimiterOptions {
  /**
   * 限流器名称，用于计数键的命名空间。**每个限流器必须唯一。**
   *
   * why 是必填(踩过的坑)：原实现的键是 `ratelimit:${ip}`，不含任何限流器标识 ——
   * 全站 200/min、登录 10/min、注册 5/min、忘记密码 3/min **全部共用同一个计数器**。
   * 后果是效果等于「所有接口都按最严的那条限」：随便打开一次仪表盘（几十个请求）
   * 就把自己锁在登录之外整整一分钟。实测 12 次 GET /api/health 之后首次登录即 429。
   */
  name: string
  /** 时间窗口（毫秒） */
  windowMs: number
  /** 窗口内最大请求数 */
  max: number
  /** 自定义 key 生成器，默认取 IP */
  keyGenerator?: (c: Context) => string | Promise<string>
  /** 超限时返回的消息 */
  message?: string
}

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

/**
 * 受信任的反向代理跳数。
 *
 * 0(默认)= 应用直接面向客户端,完全忽略 X-Forwarded-For / X-Real-IP。
 * N > 0  = 前面有 N 层自己控制的代理(如 nginx → app 就填 1)。
 *
 * why 必须显式配置:X-Forwarded-For 是**客户端可以自己写的请求头**。此前的实现
 * 无条件取最左一跳,于是攻击者每个请求换一个伪造 IP,全局 200/min、登录 10/min、
 * 注册 5/min、忘记密码 3/min 的配额就全部形同虚设。取「倒数第 N 跳」才是安全的:
 * 代理只会往右追加,攻击者伪造的值永远被挤在左边。
 */
const TRUSTED_PROXY_HOPS = Math.max(0, Number(process.env.TRUSTED_PROXY_HOPS ?? '0') || 0)

/** 从请求中提取客户端 IP */
export function getClientIp(c: Context): string {
  if (TRUSTED_PROXY_HOPS > 0) {
    const chain = (c.req.header('x-forwarded-for') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    // 倒数第 TRUSTED_PROXY_HOPS 跳即最靠近应用的那层代理所记录的真实客户端。
    const ip = chain[chain.length - TRUSTED_PROXY_HOPS]
    if (ip) return ip
    const realIp = c.req.header('x-real-ip')?.trim()
    if (realIp) return realIp
  }

  // 直连:用 TCP 层的对端地址,这是唯一不可伪造的来源。
  const conn = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
  return conn?.incoming?.socket?.remoteAddress || 'unknown'
}

/**
 * 有效会话按会话计数，其余按 IP。
 * why 要验签：只看有没有 Cookie 的话，每个请求换一个假 session 值就各拿一份新配额，限流等于没有。
 * why 还要看内容：SSO 跳转状态也用同一把密钥签，没登录就能领到，不能当会话用。
 */
export async function sessionOrIpKey(c: Context): Promise<string> {
  const session = getSessionToken(c.req.header('cookie'))
  const payload = session ? await verifyJwt(session) : null
  if (session && payload?.sub && !payload.type && !payload.mfaPending) {
    return `sess:${createHash('sha256').update(session).digest('hex').slice(0, 32)}`
  }
  return getClientIp(c)
}

/**
 * 这些接口按 API Key 计数、有自己的配额，不走全站「每 IP 200 次/分钟」。
 *  - 告警接入（routes/alerts.ts）：一台 SIEM 的告警全部来自同一个 IP，全站限流会先于
 *    WEBHOOK_RATE_LIMIT_PER_MIN 生效，管理员调高配额也没用，告警风暴时照样被拒
 *  - SCIM（ee/routes/scim.ts）：Azure AD 首轮全量同步会从同一个 IP 连续打上千次请求
 */
const OWN_RATE_LIMIT_PREFIXES = ['/api/alerts/webhook/', '/api/scim/']

export const hasOwnRateLimit = (path: string) => OWN_RATE_LIMIT_PREFIXES.some((p) => path.startsWith(p))

/**
 * 尝试获取 Redis 连接，如果连接不可用则返回 null。
 * 不可用时自动降级为内存计数。
 */
function tryRedis() {
  try {
    const conn = getRedisConnection()
    // 只认 ready：断连期间状态在 reconnecting / connecting 之间来回，此时发命令会进离线队列
    // 一直等到 Redis 恢复，所有请求都卡在限流这一步，内存降级形同虚设
    if (conn.status === 'ready') {
      return conn
    }
    return null
  } catch {
    return null
  }
}

// 内存降级用的简单计数器
const memStore = new Map<string, { count: number; resetAt: number }>()

/**
 * 惰性清理过期条目。
 *
 * why:Map 只写不删的话,每个不同的 key 都是一条永久驻留的记录 —— 配合可伪造的
 * 客户端 IP,攻击者能用「每请求一个新 IP」把进程内存撑爆。这是 Redis 不可用时的
 * 降级路径,本来就是保命用的,不能自己变成第二个故障点。
 *
 * 用「每 N 次写入扫一遍」而不是 setInterval:不占后台定时器,进程空闲时零开销。
 */
const MEM_SWEEP_EVERY = 500
const MEM_MAX_ENTRIES = 50_000
let memWriteCount = 0

function sweepMemStore(store: Map<string, { resetAt: number }>, now: number) {
  if (++memWriteCount % MEM_SWEEP_EVERY !== 0 && store.size < MEM_MAX_ENTRIES) return
  for (const [k, entry] of store) {
    if (entry.resetAt <= now) store.delete(k)
  }
  // 清完仍然超上限说明正在被打:直接清空重来,宁可放过一轮限流也不能 OOM。
  if (store.size >= MEM_MAX_ENTRIES) store.clear()
}

/** 固定窗口计数 +1，返回当前计数与窗口重置时间（Unix 秒） */
async function hitCounter(key: string, windowMs: number): Promise<{ current: number; resetAt: number }> {
  const windowSec = Math.ceil(windowMs / 1000)
  const redis = tryRedis()

  if (redis) {
    // ---- Redis 计数 ----
    // 一次 MULTI 拿齐,避免 incr 与 expire 之间进程挂掉留下**永不过期**的计数键
    // (那个 key 会把对应 IP 永久锁在限流之外)。EXPIRE ... NX 只在无 TTL 时设置,
    // 所以重复调用不会把窗口滑动延长。
    const res = await redis.multi().incr(key).expire(key, windowSec, 'NX').ttl(key).exec()
    const ttl = (res?.[2]?.[1] as number) ?? windowSec
    return {
      current: (res?.[0]?.[1] as number) ?? 1,
      resetAt: Math.floor(Date.now() / 1000) + (ttl > 0 ? ttl : windowSec),
    }
  }

  // ---- 内存降级 ----
  const now = Date.now()
  sweepMemStore(memStore, now)
  const entry = memStore.get(key)
  if (!entry || now >= entry.resetAt) {
    memStore.set(key, { count: 1, resetAt: now + windowMs })
    return { current: 1, resetAt: Math.ceil((now + windowMs) / 1000) }
  }
  entry.count += 1
  return { current: entry.count, resetAt: Math.ceil(entry.resetAt / 1000) }
}

// ---------------------------------------------------------------------------
// API Key 认证失败计数（按 IP）
// ---------------------------------------------------------------------------

/** 每 IP 每分钟允许的认证失败次数，与这些接口豁免掉的全站限流同一档 */
export const API_KEY_FAILURE_MAX = 200
const API_KEY_FAILURE_WINDOW_MS = 60_000

const apiKeyFailureKey = (ip: string) => `ratelimit:api-key-fail:${ip}`

/** 只在认证失败后调用，成功的请求不计数 */
export async function recordApiKeyFailure(ip: string): Promise<void> {
  await hitCounter(apiKeyFailureKey(ip), API_KEY_FAILURE_WINDOW_MS)
}

/** 该 IP 本窗口的认证失败次数是否已用完。只读，不计数 */
export async function apiKeyFailuresExceeded(ip: string): Promise<boolean> {
  const key = apiKeyFailureKey(ip)
  const redis = tryRedis()
  if (redis) return Number(await redis.get(key)) >= API_KEY_FAILURE_MAX

  const entry = memStore.get(key)
  return !!entry && Date.now() < entry.resetAt && entry.count >= API_KEY_FAILURE_MAX
}

// ---------------------------------------------------------------------------
// rateLimiter — 通用请求速率限制中间件
// ---------------------------------------------------------------------------

export function rateLimiter(opts: RateLimiterOptions) {
  const {
    name,
    windowMs,
    max,
    keyGenerator = getClientIp,
    message = '请求过于频繁，请稍后再试',
  } = opts

  return async (c: Context, next: Next) => {
    const key = `ratelimit:${name}:${await keyGenerator(c)}`
    const { current, resetAt } = await hitCounter(key, windowMs)

    // 设置速率限制响应头
    const remaining = Math.max(0, max - current)
    c.header('X-RateLimit-Limit', String(max))
    c.header('X-RateLimit-Remaining', String(remaining))
    c.header('X-RateLimit-Reset', String(resetAt))

    if (current > max) {
      return c.json(
        {
          success: false,
          error: {
            code: 'RATE_LIMIT',
            message,
          },
        },
        429
      )
    }

    await next()
  }
}

// ---------------------------------------------------------------------------
// accountLockout — 登录失败锁定
// ---------------------------------------------------------------------------

const LOCKOUT_MAX_ATTEMPTS = 5
const LOCKOUT_WINDOW_SEC = 15 * 60 // 15 分钟

/** 内存降级用的锁定计数器 */
const memLockout = new Map<string, { count: number; resetAt: number }>()

/**
 * 锁定计数按「邮箱 + 来源 IP」分桶。
 * why：只按邮箱计数时，未认证者对任意邮箱连打 5 次错密码就能把受害人锁 15 分钟，
 * 循环下去等于永久锁死 admin，而每 IP 限流挡不住换 IP。带上 IP 后攻击者只能锁住
 * 自己这个来源，受害人从自己的网络登录不受影响。ip 可省略（2FA 挑战路径已持有
 * 半会话，不存在无认证锁人的问题）。
 */
function lockoutKey(email: string, ip?: string) {
  return `lockout:${email.toLowerCase()}${ip ? `@${ip}` : ''}`
}

/**
 * 记录一次登录失败，使用 Redis MULTI/EXEC 保证原子性。
 * 返回当前连续失败次数。
 */
export async function recordFailedAttempt(email: string, ip?: string): Promise<number> {
  const key = lockoutKey(email, ip)
  const redis = tryRedis()

  if (redis) {
    const results = await redis
      .multi()
      .incr(key)
      .expire(key, LOCKOUT_WINDOW_SEC)
      .exec()

    // results: [[err, incrResult], [err, expireResult]]
    const count = (results?.[0]?.[1] as number) ?? 1
    return count
  }

  // 内存降级
  const now = Date.now()
  sweepMemStore(memLockout, now)
  const entry = memLockout.get(key)
  if (!entry || now >= entry.resetAt) {
    memLockout.set(key, { count: 1, resetAt: now + LOCKOUT_WINDOW_SEC * 1000 })
    return 1
  }
  entry.count += 1
  return entry.count
}

/**
 * 登录成功后清除失败计数
 */
export async function clearFailedAttempts(email: string, ip?: string): Promise<void> {
  const key = lockoutKey(email, ip)
  const redis = tryRedis()

  if (redis) {
    await redis.del(key)
  } else {
    memLockout.delete(key)
  }
}

/**
 * 检查账户是否已被锁定（可独立调用）
 * 返回 true 表示已锁定
 */
export async function checkAccountLocked(email: string, ip?: string): Promise<boolean> {
  const key = lockoutKey(email, ip)
  const redis = tryRedis()

  if (redis) {
    const val = await redis.get(key)
    return val !== null && Number(val) >= LOCKOUT_MAX_ATTEMPTS
  }

  const now = Date.now()
  const entry = memLockout.get(key)
  if (!entry || now >= entry.resetAt) return false
  return entry.count >= LOCKOUT_MAX_ATTEMPTS
}

/**
 * 账户锁定检查中间件
 *
 * 用于登录路由：在验证密码之前先检查是否已被锁定。
 * 需要请求 body 中包含 email 字段。
 */
export function accountLockout() {
  return async (c: Context, next: Next) => {
    // 克隆 body 以免消耗流（Hono 支持多次 json()）
    let email: string | undefined
    try {
      const body = await c.req.json()
      email = body?.email
    } catch {
      // body 解析失败则跳过检查
    }

    if (email) {
      const locked = await checkAccountLocked(email)
      if (locked) {
        return c.json(
          {
            success: false,
            error: {
              code: 'ACCOUNT_LOCKED',
              message: '账户已被临时锁定，请15分钟后重试',
            },
          },
          423
        )
      }
    }

    await next()
  }
}
