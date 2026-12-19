// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { HTTPException } from 'hono/http-exception'
/**
 * 问题管理与变更管理（5-4，ITIL Problem / Change）。
 *
 * 这一项能做得不像「又一套 CRUD」，靠的是前面几项已经建好的东西：
 *  - 变更的审批**直接挂 5-2 的 Approval**（那边的 ApprovalType 里本来就有
 *    CHANGE_AUTHORIZATION），不自己实现第二套审批；
 *  - 受影响资产**直接用 5-1 的资产台账**（assetIds + GIN），不自己维护一份清单；
 *  - 状态流转沿用 ticket-state-machine 的做法：VALID_TRANSITIONS 表 + 纯函数，
 *    而不是在路由里写一串 if。
 *
 * 商业门禁：与 5-2 同一判断 —— FEATURES 里没有对应键，新增键必须同步改
 * license server 的 set-tiers（本仓库改不到那一侧），只在这边声明的键发证侧不认，
 * 等于永远关闭。按社区版基线做，用角色门槛控制。
 */

import { prisma } from '../lib/prisma'
// 领域枚举在 domain/enums 一处定义，前端直接 import 同一份
export {
  PROBLEM_STATUSES,
  CHANGE_STATUSES,
  CHANGE_TYPES,
  CHANGE_RISKS,
  type ProblemStatus,
  type ChangeStatus,
  type ChangeType,
} from '../domain/enums'
import {
  PROBLEM_STATUSES,
  CHANGE_STATUSES,
  type ProblemStatus,
  type ChangeStatus,
} from '../domain/enums'

// ========== 问题 ==========

/**
 * 问题的合法流转。
 *
 * KNOWN_ERROR 是 ITIL 里最有用的一档：根因查明、根治方案还没落地。
 * 它可以直接回到 INVESTIGATING（根因判错了要重查），也可以在变更完成后进 RESOLVED。
 * CLOSED 是终点，不设回路 —— 同一个根因又出现应该开新问题，
 * 否则一个问题记录会横跨几年，谁也说不清「上次是怎么解决的」。
 */
export const PROBLEM_TRANSITIONS: Record<ProblemStatus, ProblemStatus[]> = {
  NEW: ['INVESTIGATING', 'CLOSED'],
  INVESTIGATING: ['KNOWN_ERROR', 'RESOLVED', 'CLOSED'],
  KNOWN_ERROR: ['INVESTIGATING', 'RESOLVED', 'CLOSED'],
  RESOLVED: ['CLOSED', 'INVESTIGATING'],
  CLOSED: [],
}

export function canTransitionProblem(from: string, to: string): boolean {
  if (!(PROBLEM_STATUSES as readonly string[]).includes(from)) return false
  if (!(PROBLEM_STATUSES as readonly string[]).includes(to)) return false
  return PROBLEM_TRANSITIONS[from as ProblemStatus].includes(to as ProblemStatus)
}

/** CLOSED 是终点。变更终态已经拒绝再改计划，问题关闭后同样只留作复盘记录。 */
export function isProblemTerminal(status: string): boolean {
  return status === 'CLOSED'
}

/**
 * 进 KNOWN_ERROR 必须已经写了根因 —— 这一档的**定义**就是「根因已查明」。
 * 允许空着进去的话，服务台看到 KNOWN_ERROR 却找不到任何可用信息，
 * 这个状态就退化成一个没有含义的标签。
 */
export function checkProblemStatusPayload(
  to: string,
  fields: { rootCause?: string | null }
): string | null {
  if (to === 'KNOWN_ERROR' && !fields.rootCause?.trim()) {
    return '标记为「已知错误」前必须填写根因'
  }
  return null
}

// ========== 变更 ==========

/**
 * 变更的合法流转。
 *
 * 两条刻意保留的「难看」边：
 *  - IN_PROGRESS -> FAILED -> ROLLED_BACK：失败和回退是两件事。变更失败了但没能
 *    回退（回退脚本也炸了）是真实存在的最坏情况，把它压成一个状态就再也查不出
 *    「有多少次失败后系统是留在半截状态的」。
 *  - APPROVED -> CANCELLED：批完了也可能因为窗口取消。不留这条边，
 *    运维只能把它硬推成 FAILED，污染变更成功率统计。
 */
export const CHANGE_TRANSITIONS: Record<ChangeStatus, ChangeStatus[]> = {
  DRAFT: ['PENDING_APPROVAL', 'CANCELLED'],
  PENDING_APPROVAL: ['APPROVED', 'DRAFT', 'CANCELLED'],
  APPROVED: ['SCHEDULED', 'IN_PROGRESS', 'CANCELLED'],
  SCHEDULED: ['IN_PROGRESS', 'CANCELLED'],
  IN_PROGRESS: ['COMPLETED', 'FAILED'],
  FAILED: ['ROLLED_BACK', 'IN_PROGRESS'],
  ROLLED_BACK: [],
  COMPLETED: [],
  CANCELLED: [],
}

export function canTransitionChange(from: string, to: string): boolean {
  if (!(CHANGE_STATUSES as readonly string[]).includes(from)) return false
  if (!(CHANGE_STATUSES as readonly string[]).includes(to)) return false
  return CHANGE_TRANSITIONS[from as ChangeStatus].includes(to as ChangeStatus)
}

/** 变更进入执行阶段（用来决定是否记录 actualStart） */
export function isEnteringExecution(from: string, to: string): boolean {
  return to === 'IN_PROGRESS' && from !== 'IN_PROGRESS'
}

/** 变更进入终态（COMPLETED / FAILED / ROLLED_BACK / CANCELLED） */
export const CHANGE_TERMINAL: readonly ChangeStatus[] = [
  'COMPLETED', 'FAILED', 'ROLLED_BACK', 'CANCELLED',
]

export function isChangeTerminal(status: string): boolean {
  return (CHANGE_TERMINAL as readonly string[]).includes(status)
}

export type ChangeGateReason =
  | 'NO_ROLLBACK_PLAN'
  | 'NO_IMPLEMENTATION_PLAN'
  | 'APPROVAL_NOT_PASSED'
  | 'OUTCOME_REQUIRED'
  | null

/**
 * 变更状态流转的闸门（纯函数，边界全钉在测试里）。
 *
 * 三条规则各有各的事故来源：
 *  - **送审前必须有实施与回退计划**。没有回退方案的变更，在出事那一刻只剩下
 *    「再往前冲」一个选项；而这恰恰是最需要有人在批准前看一眼的东西。
 *    EMERGENCY 不豁免 —— 应急变更才是最可能需要回退的那一类。
 *  - **进入执行前审批必须已通过**。这里只看 Approval 的实际状态，不看变更上
 *    抄来的副本 —— 状态的真源在 Approval 上（所以这张表根本没存审批状态）。
 *    STANDARD（预授权的标准变更）豁免：它的定义就是「事先批过一次，之后照做」。
 *  - **失败 / 回退必须写结果**。这是复盘唯一的输入；允许空着的话，
 *    三个月后没有人说得清那次变更到底发生了什么。
 */
export function checkChangeGate(
  change: {
    type: string
    implementationPlan?: string | null
    rollbackPlan?: string | null
  },
  to: string,
  ctx: { approvalStatus?: string | null; outcome?: string | null }
): ChangeGateReason {
  if (to === 'PENDING_APPROVAL') {
    if (!change.implementationPlan?.trim()) return 'NO_IMPLEMENTATION_PLAN'
    if (!change.rollbackPlan?.trim()) return 'NO_ROLLBACK_PLAN'
  }

  if (to === 'IN_PROGRESS' && change.type !== 'STANDARD') {
    if (ctx.approvalStatus !== 'APPROVED') return 'APPROVAL_NOT_PASSED'
  }

  if ((to === 'FAILED' || to === 'ROLLED_BACK') && !ctx.outcome?.trim()) {
    return 'OUTCOME_REQUIRED'
  }

  return null
}

export const CHANGE_GATE_MESSAGE: Record<string, string> = {
  NO_IMPLEMENTATION_PLAN: '送审前必须填写实施计划',
  NO_ROLLBACK_PLAN: '送审前必须填写回退计划',
  APPROVAL_NOT_PASSED: '变更授权尚未通过，不能开始实施',
  OUTCOME_REQUIRED: '失败或回退必须记录结果说明',
}

// ========== 聚合 ==========

/**
 * 取变更关联审批的当前状态。
 *
 * why 每次现查而不是在 ChangeRequest 上存一份：审批状态会在审批那边变（通过、
 * 驳回、撤回），抄一份过来就等着两边说不一样 —— 而闸门恰恰要按**真状态**判。
 */
export async function getChangeApprovalStatus(
  tenantId: string,
  approvalId?: string | null
): Promise<string | null> {
  if (!approvalId) return null
  const a = await prisma.approval.findFirst({
    where: { id: approvalId, tenantId },
    select: { status: true },
  })
  return a?.status ?? null
}

/**
 * 变更能挂哪条审批：必须是本租户、CHANGE_AUTHORIZATION 类型、且 resourceId 指回
 * 这条变更本身。只查存在的话，任何一条本租户已通过的审批（比如别的变更的、
 * 或一条关单审批）都能拿来当授权，IN_PROGRESS 闸门就被绕过了。
 * 不要求此刻已 APPROVED：合法流程是先挂上 PENDING 的审批再等审批走完，
 * 状态由闸门在开工时现查。
 */
export async function assertChangeApproval(
  tenantId: string,
  changeId: string,
  approvalId: string
): Promise<void> {
  const n = await prisma.approval.count({
    where: { id: approvalId, tenantId, type: 'CHANGE_AUTHORIZATION', resourceType: 'ChangeRequest', resourceId: changeId },
  })
  if (n === 0) throw new HTTPException(400, { message: '关联的审批不存在或不是本变更的授权审批' })
}

/**
 * 问题下挂了哪些工单（按 Problem.ticketIds 反查）。
 *
 * 只返回展示需要的字段：这个列表出现在问题详情里，把整张工单带出来既慢又会
 * 把内部字段泄进一个本来只讲根因的页面。
 */
export async function listTicketsForProblem(tenantId: string, ticketIds: string[]) {
  if (ticketIds.length === 0) return []
  return prisma.ticket.findMany({
    where: { tenantId, id: { in: ticketIds }, isDeleted: false },
    select: {
      id: true, ticketNumber: true, title: true, status: true,
      priority: true, createdAt: true, resolvedAt: true,
    },
    orderBy: { createdAt: 'desc' },
  })
}

