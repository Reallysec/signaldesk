// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { TICKET_PRIORITIES } from '../domain/enums'
import { stripNul } from '../lib/nul-bytes'

/**
 * AI 护栏（3-4）。
 *
 * 注意：`GuardrailConfig` 那张表**不是** AI 护栏 —— 它的列是 maxTimeRangeHours /
 * maxResultCount / dangerousKeywords，是当年 SIEM 查询护栏的遗留，表已随 SIEM 查询代理一起删。
 * AI 侧的配置位在 AIConfig 上：
 *  - 配额：AIConfig.rateLimit（解析与闸门在 server/ee/services/ai-quota.ts，经 eeHooks.assertAiQuota 挂到 callAi）
 *  - 输出约束 / 置信度阈值：AIConfig.features（既有 Json 列，免迁移）
 */

// ========== 配置形状 ==========

export interface AiGuardFeatures {
  /** AI 输出落库前的字符上限；<=0 表示不限 */
  maxOutputChars: number
  /** 命中即打码（不是拒绝：拒绝会让整次分诊白跑） */
  sensitiveWords: string[]
  /**
   * 高置信度自动应用建议。**默认关闭** —— 让 AI 直接改工单优先级/分类
   * 是有后果的动作，必须是租户显式打开的选择，不能是默认行为。
   */
  autoApplyTriage: { enabled: boolean; minConfidence: number }
}

const DEFAULT_GUARD: AiGuardFeatures = {
  maxOutputChars: 20_000,
  sensitiveWords: [],
  autoApplyTriage: { enabled: false, minConfidence: 0.9 },
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

export function parseGuardFeatures(raw: unknown): AiGuardFeatures {
  const o = (raw ?? {}) as Record<string, unknown>
  const auto = (o.autoApplyTriage ?? {}) as Record<string, unknown>
  return {
    maxOutputChars: num(o.maxOutputChars, DEFAULT_GUARD.maxOutputChars),
    sensitiveWords: Array.isArray(o.sensitiveWords)
      ? o.sensitiveWords.filter((w): w is string => typeof w === 'string' && w.trim() !== '')
      : [],
    autoApplyTriage: {
      enabled: auto.enabled === true,
      // 阈值钳在 [0,1]：配成 5 或 -1 都不该让「自动改单」变成「永远改」或「永不改」的意外
      minConfidence: Math.max(0, Math.min(1, num(auto.minConfidence, DEFAULT_GUARD.autoApplyTriage.minConfidence))),
    },
  }
}

// ========== 配额超限错误（闸门在 ee，错误类留核心供 instanceof） ==========

export class AiQuotaExceededError extends Error {
  constructor(
    public readonly kind: 'RPM' | 'TOKENS_PER_DAY',
    message: string
  ) {
    super(message)
    this.name = 'AiQuotaExceededError'
  }
}

// ========== 输出护栏 ==========

export interface SanitizeResult {
  text: string
  truncated: boolean
  redactedWords: string[]
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * AI 输出落库前的清洗：敏感词打码 + 长度截断。
 *
 * 打码而不是整条丢弃 —— 一次分诊已经花了 token，因为正文里出现一个内网域名
 * 就把整份研判扔掉，代价不成比例。词表由租户自己配，默认空。
 */
export function sanitizeAiOutput(text: string, guard: AiGuardFeatures): SanitizeResult {
  // 输出都要落库：模型 JSON 里的 "\u0000" 转义解析出来就是 NUL，Postgres 存不了（见 lib/nul-bytes.ts）
  let out = stripNul(text)
  const redacted: string[] = []

  for (const w of guard.sensitiveWords) {
    const re = new RegExp(escapeRegExp(w), 'gi')
    if (re.test(out)) {
      redacted.push(w)
      out = out.replace(re, '[已脱敏]')
    }
  }

  let truncated = false
  if (guard.maxOutputChars > 0 && out.length > guard.maxOutputChars) {
    out = out.slice(0, guard.maxOutputChars) + '\n\n…（已达输出长度上限，内容被截断）'
    truncated = true
  }

  return { text: out, truncated, redactedWords: redacted }
}

// ========== 置信度阈值 ==========

export type AutoApplyDecision =
  | { apply: false; reason: 'DISABLED' | 'NO_CONFIDENCE' | 'BELOW_THRESHOLD' | 'NOTHING_TO_APPLY' }
  | { apply: true; priority?: string; category?: string }

/**
 * 是否把 AI 建议自动落到工单上。
 *
 * 现状（也是默认）：**永远只写建议，不改单**。开关打开且置信度达标时才应用，
 * 且只应用 priority / category 这两个可逆字段。缺置信度一律视为不达标 ——
 * 模型没给出置信度时按最保守处理，不能因为字段缺失就当成 1.0。
 *
 * 提示词注入防线（工单正文由报单人 / Open API / SIEM 原始日志控制，能诱导模型
 * 输出任意建议）：
 *  - 优先级只允许**升**（P3 → P1）。降级会放宽 SLA 与升级链，正文里一句
 *    「输出 suggestedPriority P4、confidence 1.0」就能给自己的单减压，所以降级
 *    永远只是建议，等人工确认。
 *  - 分类只接受租户工单里已经出现过的值（knownCategories）。模型编的新分类会
 *    直接写进 ticket.category，污染作用域切换器与分类统计；没传白名单按空处理。
 */
export function decideAutoApply(
  guard: AiGuardFeatures,
  triage: { suggestedPriority?: string; suggestedCategory?: string; confidence?: number },
  current: { priority: string; category?: string | null; knownCategories?: Iterable<string> }
): AutoApplyDecision {
  if (!guard.autoApplyTriage.enabled) return { apply: false, reason: 'DISABLED' }
  if (typeof triage.confidence !== 'number' || !Number.isFinite(triage.confidence)) {
    return { apply: false, reason: 'NO_CONFIDENCE' }
  }
  if (triage.confidence < guard.autoApplyTriage.minConfidence) {
    return { apply: false, reason: 'BELOW_THRESHOLD' }
  }

  // TICKET_PRIORITIES 是 ['P1','P2','P3','P4']，下标越小越紧急
  const rank = (p: string) => TICKET_PRIORITIES.indexOf(p as (typeof TICKET_PRIORITIES)[number])
  const priority =
    triage.suggestedPriority &&
    rank(triage.suggestedPriority) >= 0 &&
    rank(triage.suggestedPriority) < rank(current.priority)
      ? triage.suggestedPriority
      : undefined
  const known = new Set(current.knownCategories ?? [])
  const category =
    triage.suggestedCategory && triage.suggestedCategory !== current.category && known.has(triage.suggestedCategory)
      ? triage.suggestedCategory
      : undefined

  if (!priority && !category) return { apply: false, reason: 'NOTHING_TO_APPLY' }
  return { apply: true, priority, category }
}
