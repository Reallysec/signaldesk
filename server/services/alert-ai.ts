// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 告警报文里的结构化 AI 结论（顶层 `ai` 字段）。
 *
 * 场景：客户的 SIEM 侧（例如 Splunk + 自建 AI 分析）推告警时顺带推它的 AI 研判，
 * Telegram 工单卡片要显示「AI 结论 / 疑似误报 / 建议」（services/soc/telegram/format.ts renderTicketCard）。
 * 约定是结构化字段，不解析 Markdown 报告。
 *
 * 宽松校验：每个字段都可选，类型对不上的那个字段丢掉，其余照收；超长的截断，不整单拒收 ——
 * AI 结论只是附带信息，不能因为对方 AI 输出格式漂了就丢告警、不建单。
 * 整个 `ai` 不是对象、或者一个能用的字段都没有，返回 null。
 */
import { z } from 'zod'

export const AI_SUMMARY_MAX = 1000
export const AI_ACTIONS_MAX = 10
export const AI_ACTION_LEN_MAX = 300
export const AI_ASSETS_MAX = 20
export const AI_ASSET_LEN_MAX = 200
export const AI_ANALYSIS_ID_MAX = 200

const AI_SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'] as const
/** 文字置信度：RST Splunk AI Copilot 给的是 high / medium / low */
const AI_CONFIDENCE_LEVELS = ['HIGH', 'MEDIUM', 'LOW'] as const

export interface AlertAiInsight {
  summary?: string
  is_likely_false_positive?: boolean
  recommended_actions?: string[]
  affected_assets?: string[]
  severity?: (typeof AI_SEVERITIES)[number]
  /** 数字（0–1 或 0–100）或文字档位 HIGH / MEDIUM / LOW；卡片上不显示 */
  confidence?: number | (typeof AI_CONFIDENCE_LEVELS)[number]
  analysis_id?: string
}

const clip = (max: number) => (s: string) => (s.length <= max ? s : s.slice(0, max - 1) + '…')

/** 非空字符串（去首尾空白后）并截断；空串视为没给 */
const text = (max: number) =>
  z
    .string()
    .transform((s) => s.trim())
    .refine((s) => s.length > 0)
    .transform(clip(max))

/** 字符串数组：非字符串、空串的元素逐个丢掉，不连累整个数组；截条数与每条长度 */
const textList = (maxItems: number, maxLen: number) =>
  z
    .array(z.unknown())
    .transform((xs) =>
      xs
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .slice(0, maxItems)
        .map((x) => clip(maxLen)(x.trim()))
    )
    .refine((xs) => xs.length > 0)

const FIELDS = {
  summary: text(AI_SUMMARY_MAX),
  is_likely_false_positive: z.boolean(),
  recommended_actions: textList(AI_ACTIONS_MAX, AI_ACTION_LEN_MAX),
  affected_assets: textList(AI_ASSETS_MAX, AI_ASSET_LEN_MAX),
  severity: z
    .string()
    .transform((s) => s.trim().toUpperCase())
    .pipe(z.enum(AI_SEVERITIES)),
  // 数字：0–1 的小数或 0–100 的百分数都原样存，两种写法对方 AI 都常见，这里不替它换算；
  // 文字：HIGH / MEDIUM / LOW 大小写不敏感，规整成大写，别的字符串丢掉
  confidence: z.union([
    z.number().finite().min(0).max(100),
    z
      .string()
      .transform((s) => s.trim().toUpperCase())
      .pipe(z.enum(AI_CONFIDENCE_LEVELS)),
  ]),
  analysis_id: text(AI_ANALYSIS_ID_MAX),
} as const

/** 从告警报文里取 `ai`；没有、不是对象、或没有一个可用字段时为 null */
export function parseAlertAi(payload: unknown): AlertAiInsight | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const raw = (payload as Record<string, unknown>).ai
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const src = raw as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, schema] of Object.entries(FIELDS)) {
    if (!(key in src)) continue
    const r = (schema as z.ZodType).safeParse(src[key])
    if (r.success) out[key] = r.data
  }
  return Object.keys(out).length ? (out as AlertAiInsight) : null
}

/** 库里读出来的 Json 再过一遍：老数据、手工改过的行也不会把畸形内容带进卡片 */
export function readAlertAi(stored: unknown): AlertAiInsight | null {
  return parseAlertAi({ ai: stored })
}
