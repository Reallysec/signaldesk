// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// 告警状态变更的字段计算（纯函数，PATCH 单条与 /bulk 批量共用，避免两处各写一份时间戳逻辑）

export type AlertStatusValue =
  | 'NEW'
  | 'ACKNOWLEDGED'
  | 'IN_PROGRESS'
  | 'RESOLVED'
  | 'CLOSED'
  | 'FALSE_POSITIVE'

// 终态：进入其一即视为已处置，盖 resolvedAt/By
const RESOLVED_STATES: readonly AlertStatusValue[] = ['RESOLVED', 'CLOSED', 'FALSE_POSITIVE']

/** 活跃态：与 Alert_active_fingerprint_key 部分唯一索引的 WHERE 条件互补（同租户同指纹最多一条） */
export const ACTIVE_ALERT_STATUSES = ['NEW', 'ACKNOWLEDGED', 'IN_PROGRESS'] as const satisfies readonly AlertStatusValue[]

/**
 * 工单结案时由系统连带处置的告警，resolvedBy 记这个标记而不是用户 id。
 *
 * why 要能区分：
 *  - 工单重开时只把「随工单一起结掉的」告警翻回活跃，分析员亲手标的 RESOLVED/CLOSED 不动；
 *  - ES 回写的 disposition 只能来自分析员手动标的告警状态（siem-sync.ts 第 3 条保护），
 *    连带处置不是分析员的结论，不能借它写 disposition。
 */
export const TICKET_CASCADE_RESOLVER = 'system:ticket-closed'

/**
 * 来源发来恢复事件（status=resolved / event_type=recovery）自动解决的告警，resolvedBy 记这个标记。
 *
 * why 单独一个标记：「全部恢复则自动解决工单」只认来源确认恢复的告警，不能把分析员手动标的
 * RESOLVED 当恢复；工单重开也不会把它翻回活跃（重开只翻 TICKET_CASCADE_RESOLVER 那批）。
 */
export const ALERT_RECOVERY_RESOLVER = 'system:recovered'

/** resolvedBy 是不是系统标记（system: 开头）—— 系统处置的不算分析员的结论 */
export function isSystemResolver(resolvedBy: string | null | undefined): boolean {
  return typeof resolvedBy === 'string' && resolvedBy.startsWith('system:')
}

/**
 * 计算告警状态变更要写入的字段。
 * - NEW → ACKNOWLEDGED：盖 acknowledgedAt/acknowledgedBy（仅首次确认，非 NEW 不重复盖）
 * - 进入终态（RESOLVED/CLOSED/FALSE_POSITIVE）：盖 resolvedAt/resolvedBy
 *
 * why 传入 now：批量场景下同一次操作共用一个时间戳，便于测试与审计对齐。
 */
export function buildAlertStatusUpdate(
  current: string,
  next: AlertStatusValue,
  userId: string,
  now: Date = new Date()
): Record<string, unknown> {
  const data: Record<string, unknown> = { status: next }

  if (next === 'ACKNOWLEDGED' && current === 'NEW') {
    data.acknowledgedAt = now
    data.acknowledgedBy = userId
  }

  if (RESOLVED_STATES.includes(next)) {
    data.resolvedAt = now
    data.resolvedBy = userId
  }

  // 重新打开（终态 → NEW）：清掉处置戳。不清的话列表里「已处置时间」挂在一条活跃告警上，
  // 再次处置前 MTTR 统计也会拿旧的 resolvedAt 算
  if (next === 'NEW' && RESOLVED_STATES.includes(current as AlertStatusValue)) {
    data.resolvedAt = null
    data.resolvedBy = null
  }

  return data
}

// ========== 状态机 ==========

/**
 * 告警状态的合法流转。
 *
 * why 补这个：工单侧有 VALID_TRANSITIONS 严格把关，告警侧却完全没有校验 ——
 * 任何状态都能跳到任何状态。实测「已关闭 → 新建」被原样接受，等于分析师
 * 可以把一条已处置的告警退回未处置，还会重新盖一次 resolvedAt，审计链失真。
 * 同一个产品里两套告警/工单规则不一致，本身就是规则分叉。
 *
 * 与工单状态机同构：终态只能通过「重新打开」回到活跃态，且只允许回到 NEW。
 */
export const VALID_ALERT_TRANSITIONS: Readonly<
  Record<AlertStatusValue, readonly AlertStatusValue[]>
> = Object.freeze({
  NEW: ['ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED', 'FALSE_POSITIVE'],
  ACKNOWLEDGED: ['IN_PROGRESS', 'RESOLVED', 'CLOSED', 'FALSE_POSITIVE'],
  IN_PROGRESS: ['ACKNOWLEDGED', 'RESOLVED', 'CLOSED', 'FALSE_POSITIVE'],
  // 终态：只能重新打开回 NEW，不能在终态之间横跳（那会覆盖 resolvedAt）
  RESOLVED: ['NEW'],
  CLOSED: ['NEW'],
  FALSE_POSITIVE: ['NEW'],
})

export function isAlertStatus(v: unknown): v is AlertStatusValue {
  return (
    typeof v === 'string' &&
    Object.prototype.hasOwnProperty.call(VALID_ALERT_TRANSITIONS, v)
  )
}

export function canTransitionAlert(from: string, to: string): boolean {
  if (!isAlertStatus(from) || !isAlertStatus(to)) return false
  return VALID_ALERT_TRANSITIONS[from].includes(to)
}
