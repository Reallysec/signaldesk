// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 结案码规则（纯函数）。changeTicketStatus 与运营指标都从这里取口径。
 */
import {
  CLOSURE_CODES,
  HUMAN_CLOSURE_CODES,
  type ClosureCodeValue,
} from '../domain/enums'
import { TERMINAL_STATUSES, isTicketStatus } from './ticket-state-machine'

export const CLOSURE_NOTE_MAX = 2000

export function isClosureCode(v: unknown): v is ClosureCodeValue {
  return typeof v === 'string' && (CLOSURE_CODES as readonly string[]).includes(v)
}

export function isHumanClosureCode(v: unknown): boolean {
  return typeof v === 'string' && (HUMAN_CLOSURE_CODES as readonly string[]).includes(v)
}

export const CLOSURE_REQUIRED_MSG = '关闭工单必须选择结案码'
export const SYSTEM_CODE_FORBIDDEN_MSG = '系统结案码不能人工选择'

export type ClosureDecision =
  /** 不涉及结案码（去非终态）：clear=true 表示要清空（重开） */
  | { ok: true; kind: 'none'; clear: boolean }
  | { ok: true; kind: 'set'; code: ClosureCodeValue; note: string | null }
  | { ok: false; reason: string }

/**
 * 决定这次状态流转要写什么结案码。
 *
 * - 去终态（RESOLVED / CLOSED）：
 *   - 调用方给了码 → 用它（人工不能给 AUTO_*）
 *   - 没给但工单已有码（RESOLVED → CLOSED）→ 沿用，不逼人再选一次
 *   - 都没有：人工 → 拒绝；系统（actor.userId 为空）→ AUTO_CLOSED。
 *     why 系统路径兜底而不报错：自动化 / 告警恢复连带关闭没人可问，因为必填而失败等于工单永远关不掉
 * - 去 REOPENED：清空，再次结案重新判定（旧判定已经被「重开」这件事推翻了）
 * - 其他：不动
 */
export function decideClosure(input: {
  to: string
  isSystem: boolean
  existingCode?: string | null
  existingNote?: string | null
  code?: string | null
  note?: string | null
}): ClosureDecision {
  const { to } = input
  if (to === 'REOPENED') return { ok: true, kind: 'none', clear: true }
  if (!isTicketStatus(to) || !TERMINAL_STATUSES.includes(to)) return { ok: true, kind: 'none', clear: false }

  const note = input.note?.trim() ? input.note.trim().slice(0, CLOSURE_NOTE_MAX) : null
  if (input.code) {
    if (!isClosureCode(input.code)) return { ok: false, reason: CLOSURE_REQUIRED_MSG }
    if (!input.isSystem && !isHumanClosureCode(input.code)) return { ok: false, reason: SYSTEM_CODE_FORBIDDEN_MSG }
    return { ok: true, kind: 'set', code: input.code, note }
  }
  if (isClosureCode(input.existingCode)) {
    return { ok: true, kind: 'set', code: input.existingCode, note: note ?? input.existingNote ?? null }
  }
  if (input.isSystem) return { ok: true, kind: 'set', code: 'AUTO_CLOSED', note }
  return { ok: false, reason: CLOSURE_REQUIRED_MSG }
}

// ========== AI 与人工判定对比 ==========

/**
 * 结案码归到「恶意 / 非恶意」两类，才能和 AI 的 TRUE_POSITIVE / FALSE_POSITIVE 比。
 *
 * - BENIGN_TRUE_POSITIVE（真实但授权/无害）归非恶意：AI 判「误报 / 放行」时的正确处置就是不动它，
 *   算 AI 判对；反过来 AI 判「真实攻击」会触发处置提议，等于误封风险，算判错。
 * - DUPLICATE / OPS_RESOLVED / NO_ACTION_NEEDED / AUTO_*：不表达「是不是攻击」，不参与对比，
 *   否则一张运维故障单就能把准确率拉低或抬高。
 */
export function closureVerdictClass(code: string | null | undefined): 'MALICIOUS' | 'BENIGN' | null {
  if (code === 'TRUE_POSITIVE') return 'MALICIOUS'
  if (code === 'FALSE_POSITIVE' || code === 'BENIGN_TRUE_POSITIVE') return 'BENIGN'
  return null
}

/**
 * AI 结论与人工判定是否一致。
 * 返回 null = 不可比（人工码不表达真假，或缺数据）；
 * AI 给 UNDETERMINED 时返回 'undetermined'，单独计数 —— 它既不是判对也不是判错，
 * 但不能从分母里悄悄消失，否则 AI 只要多说「无法判定」一致率就会虚高。
 */
export function compareVerdict(
  aiVerdict: string | null | undefined,
  humanCode: string | null | undefined
): 'agree' | 'disagree' | 'undetermined' | null {
  const human = closureVerdictClass(humanCode)
  if (!human || !aiVerdict) return null
  if (aiVerdict === 'UNDETERMINED') return 'undetermined'
  const ai = aiVerdict === 'TRUE_POSITIVE' ? 'MALICIOUS' : aiVerdict === 'FALSE_POSITIVE' ? 'BENIGN' : null
  if (!ai) return null
  return ai === human ? 'agree' : 'disagree'
}
