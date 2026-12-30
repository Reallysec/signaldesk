// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { type Context, type Next } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { createHash, timingSafeEqual } from 'crypto'
import { prisma } from '../lib/prisma'
import { apiKeyFailuresExceeded, getClientIp, recordApiKeyFailure } from './rate-limit'
import {
  checkApiKeyUsable,
  hashApiKey,
  hasScope,
  LEGACY_WEBHOOK_SCOPES,
  safeHashEqual,
  type ApiKeyScope,
} from '../services/api-key'

/** sha256(secret) 的 hex，与 WebhookConfig.secretHash 一致 */
export function hashWebhookSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex')
}

/** 有效凭据快照的最短刷新间隔 */
const SNAPSHOT_TTL_MS = 5_000

let snapshot: { at: number; data: ReturnType<typeof loadUsableKeys> } | null = null

async function loadUsableKeys() {
  const [keys, webhooks] = await Promise.all([
    prisma.apiKey.findMany({
      where: { status: 'ACTIVE', isDeleted: false },
      select: { id: true, key: true, status: true, expiresAt: true, allowedIps: true, isDeleted: true },
    }),
    prisma.webhookConfig.findMany({
      where: { status: 'ACTIVE', isDeleted: false },
      select: { secretHash: true },
    }),
  ])
  return {
    apiKeys: new Map(keys.map((k) => [k.key, k])),
    webhookHashes: new Set(webhooks.map((w) => w.secretHash)),
  }
}

/**
 * 某个 IP 认证失败次数用完后，判断这把 key 还值不值得查库。
 *
 * why 不直接按 IP 拒绝：NAT / 反向代理后面多个来源共用一个 IP（TRUSTED_PROXY_HOPS 没配时
 * 所有请求都是同一个 IP），一个配错密钥的采集器或攻击者会让别人的正常告警也被拒掉。
 * why 用快照：无效 key 不再触发逐请求查库，不管打多快，每个进程每 5 秒最多刷新一次。
 * 代价：该 IP 超限期间，刚创建不到 5 秒的 key 可能先收到 429，重试即可。
 * 快照只决定要不要继续，放行的请求仍走下面的完整认证，吊销照样立即生效。
 */
async function isKnownKey(keyHash: string, clientIp: string | null): Promise<boolean> {
  const now = Date.now()
  if (!snapshot || now - snapshot.at >= SNAPSHOT_TTL_MS) snapshot = { at: now, data: loadUsableKeys() }
  const current = snapshot
  try {
    const { apiKeys, webhookHashes } = await current.data
    const record = apiKeys.get(keyHash)
    if (record) return checkApiKeyUsable(record, new Date(), clientIp) === null
    return webhookHashes.has(keyHash)
  } catch (err) {
    // 加载失败不缓存，下个请求重试
    if (snapshot === current) snapshot = null
    throw err
  }
}

/**
 * 机器身份认证中间件（两种来源，按优先级）：
 *
 * 1. **ApiKey 表**（2-1 新体系）—— 有作用域、有过期、可吊销、按 key 审计。
 * 2. **WebhookConfig.secret**（历史路径）—— 向后兼容，已接入的 SIEM 不能断线。
 *    隐式作用域见 LEGACY_WEBHOOK_SCOPES：就是这条路径当前实际能做的事，一项不多。
 *
 * 认证方式：
 *   Authorization: Bearer <key> 或 X-API-Key: <key>
 *
 * 认证成功后：
 * - c.set('tenantId', ...)      租户 ID
 * - c.set('apiKeyScopes', ...)  本次请求持有的作用域（requireScope 据此判定）
 * - c.set('apiKeyId', ...)      新体系 key 的 id（旧路径为 undefined）
 * - c.set('webhookConfig', ...) 仅旧路径设置，告警入口的签名校验仍依赖它
 */
export const apiKeyAuth = () => {
  return async (c: Context, next: Next) => {
    const rawKey = extractApiKey(c)

    if (!rawKey) {
      throw new HTTPException(401, {
        message: '缺少 API Key。请通过 Authorization: Bearer <key> 或 X-API-Key 请求头传递。',
      })
    }

    const keyHash = hashApiKey(rawKey)
    const clientIp = getClientIp(c)
    const knownIp = clientIp === 'unknown' ? null : clientIp

    // 告警接入与 SCIM 不走全站按 IP 限流（见 hasOwnRateLimit），无效 key 由这里拦
    if ((await apiKeyFailuresExceeded(clientIp)) && !(await isKnownKey(keyHash, knownIp))) {
      // 直接返回而不是抛 HTTPException：errorHandler 会给 429 记带堆栈的 error，被刷时日志会爆
      return c.json(
        {
          success: false,
          error: { code: 'RATE_LIMIT', message: 'API Key 认证失败次数过多，请检查 Key 是否正确，稍后再试' },
        },
        429
      )
    }

    // ---- 1) 新体系:ApiKey 表 ----------------------------------------------
    // why 这里**不判**商业特征:签发入口(routes/api-keys.ts)已经由 requireFeature
    // 挡住,降级后无法再签新 key。而在校验侧判特征意味着「许可证一到期,已接入的
    // SIEM 全部 401 断线」—— 这些 key 当初是合法签发的,让告警链路随许可证一起断
    // 是把商业门禁变成生产事故。要收回权限,管理员吊销即可(立即生效)。
    {
      const record = await prisma.apiKey.findUnique({
        where: { key: keyHash },
        select: {
          id: true,
          key: true,
          tenantId: true,
          name: true,
          status: true,
          permissions: true,
          expiresAt: true,
          allowedIps: true,
          isDeleted: true,
        },
      })

      // safeHashEqual 兜住哈希碰撞(理论上不存在)与将来可能出现的历史明文数据
      if (record && safeHashEqual(record.key, keyHash)) {
        const rejection = checkApiKeyUsable(record, new Date(), knownIp)
        if (rejection) {
          await recordApiKeyFailure(clientIp)
          // 过期只在这里顺手回写状态,让界面能显示 EXPIRED;判定本身不依赖这次写入,
          // 所以写失败也不影响「过期立即生效」。
          if (rejection === 'EXPIRED' && record.status === 'ACTIVE') {
            prisma.apiKey
              .update({ where: { id: record.id }, data: { status: 'EXPIRED' } })
              .catch(() => {})
          }
          throw new HTTPException(401, { message: apiKeyRejectionMessage(rejection) })
        }

        // 按 key 审计:最后使用时间/来源 IP/调用次数。fire-and-forget,不拖慢接入。
        prisma.apiKey
          .update({
            where: { id: record.id },
            data: { lastUsedAt: new Date(), lastUsedIp: clientIp, requestCount: { increment: 1 } },
          })
          .catch(() => {})

        c.set('tenantId', record.tenantId)
        c.set('apiKeyId', record.id)
        c.set('apiKeyName', record.name)
        c.set('apiKeyScopes', record.permissions)
        await next()
        return
      }
    }

    // ---- 2) 历史路径:WebhookConfig.secret ---------------------------------
    // 按 sha256(secret) 走唯一索引做等值查询。
    //
    // why(取代旧的全表扫描):旧实现为了 timing-safe 把**全库所有租户**的活跃
    // WebhookConfig 拉进内存逐条比对,而且这一步发生在 key 校验**之前** ——
    // 任何人随便发一个错误 key 就能触发一次全表扫描,是未认证的放大式 DoS,
    // 租户数上去后正常告警接入也会线性劣化。
    //
    // timing 性质并没有变差:哈希查询的耗时与 key 内容无关,命中后再做一次
    // timingSafeEqual 兜住哈希碰撞(理论上不存在)与列未回填的历史数据。
    const candidate = await prisma.webhookConfig.findFirst({
      where: { secretHash: hashWebhookSecret(rawKey), status: 'ACTIVE', isDeleted: false },
      select: {
        id: true,
        tenantId: true,
        name: true,
        secret: true,
        verifySignature: true,
        signatureAlgorithm: true,
        signatureHeader: true,
        eventTypes: true,
      },
    })

    const matched = candidate && safeCompare(candidate.secret, rawKey) ? candidate : null

    if (!matched) {
      await recordApiKeyFailure(clientIp)
      throw new HTTPException(401, { message: 'API Key 无效或已停用' })
    }

    // 更新最后请求时间
    prisma.webhookConfig.update({
      where: { id: matched.id },
      data: {
        lastRequestAt: new Date(),
        requestCount: { increment: 1 },
      },
    }).catch(() => {}) // fire-and-forget

    c.set('tenantId', matched.tenantId)
    c.set('webhookConfig', matched)
    c.set('apiKeyScopes', [...LEGACY_WEBHOOK_SCOPES])

    await next()
  }
}

function apiKeyRejectionMessage(rejection: NonNullable<ReturnType<typeof checkApiKeyUsable>>): string {
  switch (rejection) {
    case 'EXPIRED':
      return 'API Key 已过期'
    case 'IP_NOT_ALLOWED':
      return '来源 IP 不在该 API Key 的白名单内'
    default:
      return 'API Key 无效或已停用'
  }
}

/**
 * 作用域门禁。必须挂在 apiKeyAuth() **之后**。
 *
 * why 403 而不是 401:key 是真的、身份认下来了,只是不该碰这个端点。客户端拿到
 * 401 会去换 key 重试,拿到 403 才知道是要去管理页加勾一个作用域。
 */
export const requireScope = (scope: ApiKeyScope) => {
  return async (c: Context, next: Next) => {
    const granted = (c.get('apiKeyScopes') as string[] | undefined) ?? []
    if (!hasScope(granted, scope)) {
      throw new HTTPException(403, {
        message: `该 API Key 缺少 ${scope} 作用域`,
      })
    }
    await next()
  }
}

/**
 * 从请求中提取 API Key
 */
function extractApiKey(c: Context): string | null {
  // 1. Authorization: Bearer <secret>
  const authHeader = c.req.header('authorization')
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice(7).trim()
  }

  // 2. X-API-Key header
  const xApiKey = c.req.header('x-api-key')
  if (xApiKey) return xApiKey.trim()

  // 不再支持 ?apiKey= 查询参数(why):query string 会进反向代理 access log、
  // 浏览器历史与 Referer 头,等于把长期有效的凭据到处抄送。请求头是唯一去处。
  return null
}

/**
 * Timing-safe 字符串比较，防止 timing attack
 */
function safeCompare(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  try {
    return timingSafeEqual(Buffer.from(a), Buffer.from(b))
  } catch {
    return false
  }
}
