// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 自动分派的社区版部分：规则条件匹配 + 轮询 / 最小负载 / 手动选人。零依赖纯函数，
 * 前端（策略下拉的付费标记）也从这里引 PREMIUM_STRATEGIES。
 *
 * why 这部分是明文：EDITIONS.md 承诺社区版有「手动、轮询、最小负载分派」，此前这三种
 * 策略只存在于 auto_assignment 密封核里，没许可证时整个自动分派停摆，与文档不符。
 * 付费的只有技能匹配与客户归属两种策略，仍走密封核（assignment.ts 的 getCore）。
 */

/** 需要 auto_assignment 特征的策略；其余策略社区版可用。 */
export const PREMIUM_STRATEGIES = ['SKILL_MATCH', 'CUSTOMER_OWNER'] as const

export function isPremiumStrategy(strategy: string): boolean {
  return (PREMIUM_STRATEGIES as readonly string[]).includes(strategy)
}

/**
 * 技能名列表：去空白、去空项、按不分大小写去重。规则的 skillRequirements 与 User.skills 都是 JSON 列，
 * 旧数据里有 { name } / { skill } 对象，而密封核按字符串比较，不先统一成字符串就永远匹配不上。
 */
export function skillNames(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Map<string, string>()
  for (const item of value) {
    const raw = typeof item === 'string' ? item : (item?.name ?? item?.skill)
    const name = typeof raw === 'string' ? raw.trim() : ''
    if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name)
  }
  return [...seen.values()]
}

/** 输入框文本 → 技能名列表。只按逗号切：技能名可以带空格（incident response） */
export function parseSkillInput(text: string): string[] {
  return skillNames(text.split(/[,，、]/))
}

export interface AssignCandidate {
  id: string
  name: string
  currentWip: number
  maxWip: number
  lastAssignedAt: Date | null
}

interface RuleCondition {
  field: string
  operator: string
  value: unknown
}

function evaluateCondition(condition: RuleCondition, ticketData: Record<string, unknown>): boolean {
  const fieldValue = ticketData[condition.field]
  if (fieldValue === undefined || fieldValue === null) return false
  const fieldStr = String(fieldValue)
  switch (condition.operator) {
    case 'eq':
      return fieldStr === String(condition.value)
    case 'neq':
      return fieldStr !== String(condition.value)
    case 'in': {
      const values = Array.isArray(condition.value) ? condition.value : [condition.value]
      return values.map(String).includes(fieldStr)
    }
    case 'contains':
      if (Array.isArray(fieldValue)) {
        return fieldValue.some((v) => String(v) === String(condition.value))
      }
      return fieldStr.includes(String(condition.value))
    default:
      return false
  }
}

/**
 * 规则匹配：rules 已按 priority desc 排序。先试非默认规则，首个条件全满足的生效；
 * 都不命中则回退默认规则。
 */
export function matchRule<R extends { isDefault: boolean; conditions: unknown }>(
  rules: R[],
  ticketData: Record<string, unknown>
): R | null {
  for (const rule of rules) {
    if (rule.isDefault) continue
    const conditions = Array.isArray(rule.conditions) ? (rule.conditions as RuleCondition[]) : []
    if (conditions.every((c) => evaluateCondition(c, ticketData))) return rule
  }
  return rules.find((r) => r.isDefault) ?? null
}

/**
 * 社区版选人。ROUND_ROBIN 取从未分派过的人，否则取最久未分派的；LEAST_LOADED 与
 * MANUAL 取在手量最少的（MANUAL 与密封核原行为一致）。付费策略不在这里处理。
 */
export function selectBasicCandidate(
  strategy: string,
  respectMaxWip: boolean,
  candidates: AssignCandidate[]
): { id: string; name: string } | null {
  const pool = respectMaxWip ? candidates.filter((u) => u.currentWip < u.maxWip) : candidates.slice()
  if (pool.length === 0) return null

  if (strategy === 'ROUND_ROBIN') {
    const ts = (u: AssignCandidate) => (u.lastAssignedAt ? new Date(u.lastAssignedAt).getTime() : -1)
    pool.sort((a, b) => ts(a) - ts(b))
  } else {
    pool.sort((a, b) => a.currentWip - b.currentWip)
  }
  return { id: pool[0].id, name: pool[0].name }
}
