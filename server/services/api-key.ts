// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 独立 API Key 体系 —— 生成 / 哈希 / 作用域与可用性判定（纯函数，无 IO）。
 *
 * why 独立于 WebhookConfig.secret：旧实现把「告警上报凭据」当成通用 API Key 用，
 * 一个 secret 通吃 /api/open 全部端点，没有作用域、没有过期、没有按 key 的审计。
 * 一个 SIEM 的上报凭据泄露就等于把工单读写权一起交出去。
 *
 * why 哈希而不是 secret-box 加密：API Key 永远不需要读回明文（校验时把来的 key
 * 哈希一遍比对即可）。用可逆加密存等于给一次库泄露附赠全部 key 的明文。
 * 与 WebhookConfig.secretHash 同一形状：sha256 hex + 唯一索引等值查询。
 */
import { createHash, randomBytes, timingSafeEqual } from 'crypto'

/**
 * 作用域清单。落在 ApiKey.permissions 里。
 *
 * why 用 `资源:动作` 而不是旧注释里的 CREATE_TICKET/READ_TICKET：SCIM（2-2）也要
 * 复用这套作用域，动词枚举扩不动；前缀形式便于以后按资源分组展示。
 */
export const API_KEY_SCOPES = {
  TICKETS_READ: 'tickets:read',
  TICKETS_WRITE: 'tickets:write',
  /**
   * 批量增量拉取（GET /api/open/tickets，SIEM 回拉）。
   * why 不并进 tickets:read：tickets:read 是按 id 查一张单，新建 Key 默认就勾着、旧 WebhookConfig.secret
   * 也隐式带着；并进去等于让所有存量凭据悄悄多出「一次拉走全租户工单与对外评论」的能力。
   * 批量读要管理员单独勾选，不进 LEGACY_WEBHOOK_SCOPES，也不是前端默认值。
   */
  TICKETS_SYNC: 'tickets:sync',
  /**
   * 往工单上写评论、回写 / 报失败 AI 追问（POST /api/open/tickets/:id/comments、/api/open/followups/:id/fail）。
   * why 单独一项：写进去的评论可以是对外的（报单人在门户里能看到），也会推进 Telegram 群；
   * 与 tickets:sync 一样不进 LEGACY_WEBHOOK_SCOPES、不是前端默认值，要管理员单独勾选
   */
  TICKETS_COMMENT: 'tickets:comment',
  /**
   * 改工单状态（POST /api/open/tickets/:id/status，只能转 IN_PROGRESS / RESOLVED）。
   * why 单独一项、收得最紧：一把这样的 Key 能批量受理、结案整个租户的工单，结案还会连带处置名下告警、
   * 发结案通知与满意度评价。不进 LEGACY_WEBHOOK_SCOPES、不是前端默认值；关单、重开、改处理人、删单都不开放
   */
  TICKETS_UPDATE: 'tickets:update',
  ALERTS_INGEST: 'alerts:ingest',
  SCIM: 'scim',
} as const

export type ApiKeyScope = (typeof API_KEY_SCOPES)[keyof typeof API_KEY_SCOPES]

export const ALL_API_KEY_SCOPES: readonly ApiKeyScope[] = Object.values(API_KEY_SCOPES)

/**
 * 旧 WebhookConfig.secret 认证时隐式拥有的作用域 —— 就是这条路径**当前实际能做**
 * 的事，一项不多。已接入的 SIEM 不能因为 2-1 断线，但也不该借向后兼容白捡新能力：
 * 尤其 scim 不在内，用告警凭据推不了人员账号。
 */
export const LEGACY_WEBHOOK_SCOPES: readonly ApiKeyScope[] = [
  API_KEY_SCOPES.TICKETS_READ,
  API_KEY_SCOPES.TICKETS_WRITE,
  API_KEY_SCOPES.ALERTS_INGEST,
]

/** 明文 key 的前缀，便于在日志/工单里一眼认出这是什么凭据 */
export const API_KEY_PREFIX = 'sk_sd_'

/** keyPrefix 列保存的可见片段长度（前缀 + 6 字符），仅用于界面辨识，不足以爆破 */
const VISIBLE_PREFIX_LEN = API_KEY_PREFIX.length + 6

export interface GeneratedApiKey {
  /** 明文，只在创建响应里出现一次，不入库 */
  plaintext: string
  /** sha256(plaintext) hex，入 ApiKey.key（唯一索引） */
  hash: string
  /** 明文的可见片段，入 ApiKey.keyPrefix */
  prefix: string
}

export function hashApiKey(plaintext: string): string {
  return createHash('sha256').update(plaintext).digest('hex')
}

export function generateApiKey(): GeneratedApiKey {
  // 32 字节 = 256 bit 熵，base64url 后 43 字符。够抗离线爆破，也短得能塞进请求头。
  const plaintext = API_KEY_PREFIX + randomBytes(32).toString('base64url')
  return {
    plaintext,
    hash: hashApiKey(plaintext),
    prefix: plaintext.slice(0, VISIBLE_PREFIX_LEN),
  }
}

/** 定长 hex 摘要的常量时间比对（长度不等直接判假，摘要长度本就是公开常量） */
export function safeHashEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  try {
    return timingSafeEqual(Buffer.from(a), Buffer.from(b))
  } catch {
    return false
  }
}

export interface ApiKeyUsability {
  id: string
  status: string
  expiresAt: Date | null
  isDeleted: boolean
  allowedIps: string[]
}

export type ApiKeyRejection = 'REVOKED' | 'EXPIRED' | 'DELETED' | 'IP_NOT_ALLOWED' | null

/**
 * key 本身是否可用。返回拒绝原因，null 表示放行。
 *
 * why 纯函数：过期/吊销「立即生效」是验收项，做成纯函数才好用测试把边界钉死
 * （恰好等于 expiresAt 的那一刻、状态刚翻成 REVOKED 的那一刻）。
 */
export function checkApiKeyUsable(
  key: ApiKeyUsability,
  now: Date,
  clientIp: string | null
): ApiKeyRejection {
  if (key.isDeleted) return 'DELETED'
  if (key.status !== 'ACTIVE') return 'REVOKED'
  // 到点即失效:expiresAt 是「有效期截止」,等于该时刻已经不能用
  if (key.expiresAt && key.expiresAt.getTime() <= now.getTime()) return 'EXPIRED'
  // allowedIps 为空 = 不限制。非空时必须命中,取不到来源 IP 也算不命中 ——
  // 明确配了白名单却因为反代没透传 IP 就放行,等于白名单形同虚设。
  if (key.allowedIps.length > 0 && (!clientIp || !key.allowedIps.includes(clientIp))) {
    return 'IP_NOT_ALLOWED'
  }
  return null
}

/**
 * `*` 不兜底、必须逐项勾选的作用域。
 * why：`*` 是「省事全勾」，签发的人多半没逐项想过它意味着什么；tickets:update 能批量结案整个租户的工单，
 * 不能让一把早先签的 `*` Key 在升级后悄悄多出这个能力
 */
export const EXPLICIT_ONLY_SCOPES: readonly string[] = [API_KEY_SCOPES.TICKETS_UPDATE]

/** 作用域判定。`*` 表示全量（仅供管理员显式勾选，不是默认值），但不含 EXPLICIT_ONLY_SCOPES */
export function hasScope(granted: readonly string[], required: string): boolean {
  if (granted.includes(required)) return true
  return granted.includes('*') && !EXPLICIT_ONLY_SCOPES.includes(required)
}

export function isValidScope(scope: string): scope is ApiKeyScope {
  return scope === '*' || (ALL_API_KEY_SCOPES as readonly string[]).includes(scope)
}
