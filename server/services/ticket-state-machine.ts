// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 工单状态机 — 纯函数实现。
 * 单一事实来源：VALID_TRANSITIONS 定义了所有合法的状态跳转，
 * canTransition / nextStatesFrom / assertTransition 读取它。
 */

export const TICKET_STATUSES = [
  'NEW',
  'TRIAGE',
  'IN_PROGRESS',
  'PENDING',
  'RESOLVED',
  'CLOSED',
  'REOPENED',
] as const

export type TicketStatus = (typeof TICKET_STATUSES)[number]

export const VALID_TRANSITIONS: Readonly<Record<TicketStatus, readonly TicketStatus[]>> = Object.freeze({
  NEW: ['TRIAGE', 'IN_PROGRESS', 'CLOSED'],
  TRIAGE: ['IN_PROGRESS', 'PENDING', 'CLOSED'],
  IN_PROGRESS: ['PENDING', 'RESOLVED', 'CLOSED'],
  PENDING: ['IN_PROGRESS', 'RESOLVED', 'CLOSED'],
  RESOLVED: ['CLOSED', 'REOPENED'],
  CLOSED: ['REOPENED'],
  REOPENED: ['TRIAGE', 'IN_PROGRESS'],
})

/** 终态 —— 工单不再占用处理人的在手量 */
export const TERMINAL_STATUSES: readonly TicketStatus[] = Object.freeze(['RESOLVED', 'CLOSED'])

/**
 * 未结案状态 —— 终态的补集。在手量(WIP)、组/资产的未结案统计都按它算。
 *
 * why 派生而不手写列表：asset / assignment / user-group 原本各抄了一位，
 * 新增一个状态要改三处，漏一处就是统计对不上但不报错。
 */
export const OPEN_TICKET_STATUSES: readonly TicketStatus[] = Object.freeze(
  TICKET_STATUSES.filter((s) => !TERMINAL_STATUSES.includes(s))
)

/**
 * 是否「从非终态进入终态」—— 绩效计数的唯一触发点。
 *
 * why 不直接判断 to 是不是终态：正常流程是 IN_PROGRESS→RESOLVED→CLOSED，
 * 两步都会命中，同一张工单被计两次，人均处理量凭空翻倍。
 * REOPENED 之后再次结案会重新计数，那是有意的 —— 确实又处理了一遍。
 */
export function isEnteringTerminal(from: string, to: string): boolean {
  if (!isTicketStatus(to) || !TERMINAL_STATUSES.includes(to)) return false
  return !(isTicketStatus(from) && TERMINAL_STATUSES.includes(from))
}

export function isTicketStatus(value: unknown): value is TicketStatus {
  return typeof value === 'string' && (TICKET_STATUSES as readonly string[]).includes(value)
}

export function canTransition(from: string, to: string): boolean {
  if (!isTicketStatus(from) || !isTicketStatus(to)) return false
  return VALID_TRANSITIONS[from].includes(to)
}

export function nextStatesFrom(status: string): readonly TicketStatus[] {
  if (!isTicketStatus(status)) return []
  return VALID_TRANSITIONS[status]
}

export class InvalidTicketTransitionError extends Error {
  constructor(public readonly from: string, public readonly to: string) {
    super(`Invalid ticket status transition: ${from} -> ${to}`)
    this.name = 'InvalidTicketTransitionError'
  }
}

export function assertTransition(from: string, to: string): void {
  if (!canTransition(from, to)) {
    throw new InvalidTicketTransitionError(from, to)
  }
}
