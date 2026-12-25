// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { tr } from '../lib/locale'
import type { Prisma, TicketPriority, TicketStatus } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { logger } from '../lib/logger'
import { eventBus } from '../lib/event-bus'
import { filterUsersWhoCanSeeTicket } from './access-scope'
import { withoutInAppOptOuts } from './notification-prefs'
import { getChatNotifier } from './soc/registry'
import { dutyManagerFor, onCallOwnerFor } from './oncall/schedule'
import { createPage } from './oncall/paging'
import { rematchSlaOnPriorityChange, type BusinessHours, type SlaStatus } from './sla'
import {
  isStepDue,
  parsePolicySteps,
  policyStepKey,
  raisedPriority,
  type EscalationStep,
  type EscalationTargetType,
} from './escalation-policy'
import { levelIndex, normalizeLevel } from './escalation'
import { describeOwnershipChange, loadUserNames, ownershipMetadata, type OwnershipChange } from './ownership-change'

/**
 * 升级策略的执行端。
 *
 * 判定（哪一级该触发）是 services/escalation-policy.ts 里的纯函数；这里负责：
 *  1. 幂等落库：TicketEscalation(ticketId, slaRuleId, policyStepId) 唯一键占坑，
 *     与工单改动、时间线放在同一个事务里 —— 多实例同时巡检，只有一个事务提交得了；
 *  2. 「升级后不能无人负责」：改派目标落空（组不存在 / 组里没有在职成员 / 组长不在职）
 *     就回退给值班主管（SOC_MANAGER → OPS_ADMIN），原因写进 fallbackReason；
 *  3. 提交后的副作用：站内通知（只发给看得到这张单的内部用户）、Telegram 话题提醒、
 *     优先级变化后重挂 SLA 规则。副作用失败只记日志，不回滚升级本身。
 */

// ========== 负责人兜底（可注入查找，便于单测） ==========

export interface GroupStatus {
  exists: boolean
  /** 在职成员（ACTIVE + isActive + 未删除，排除报单人） */
  activeMemberIds: string[]
  /** 组长且在职，否则 null */
  managerId: string | null
}

export interface OwnerLookups {
  groupStatus(group: string): Promise<GroupStatus>
  isActiveUser(userId: string): Promise<boolean>
  /**
   * 值班主管：值班主管排班的当前值班人 → 当前在岗的 SOC_MANAGER → 在岗的 OPS_ADMIN
   * → 任一 SOC_MANAGER → 任一 OPS_ADMIN
   */
  dutyManager(): Promise<{ id: string; name: string } | null>
  /**
   * ON_CALL 目标：值班表一线当前在职的值班人。可选 —— 没实现（单测的假查找）或返回 null
   * 都按值班主管兜底。group 是值班表挂的组，全租户表为 null。
   */
  onCall?(target: { scheduleId?: string; group: string | null }): Promise<{
    id: string
    name: string
    group: string | null
    scheduleId: string
  } | null>
}

export type FallbackReason =
  | 'GROUP_NOT_FOUND'
  | 'GROUP_NO_ACTIVE_MEMBERS'
  | 'GROUP_MANAGER_UNAVAILABLE'
  | 'ON_CALL_NOT_AVAILABLE'
  | 'NO_OWNER'
  | 'NO_SUPERVISOR'

export interface Ownership {
  assigneeId: string | null
  group: string | null
  fallbackReason: FallbackReason | null
  /** ON_CALL 命中值班人时的值班表，触发后据此发起呼叫 */
  onCallScheduleId?: string
}

/**
 * 算出升级动作执行后的负责人 / 负责组。保证结果至少有一个可用的负责方，
 * 唯一的例外是整个租户连一个在职主管都没有（NO_SUPERVISOR）—— 那时保持原状并告警。
 */
export async function resolveOwnership(
  reassign: { type: EscalationTargetType; group?: string; scheduleId?: string } | null | undefined,
  current: { assigneeId: string | null; assignmentGroup: string | null },
  lk: OwnerLookups
): Promise<Ownership> {
  const toSupervisor = async (reason: FallbackReason | null): Promise<Ownership> => {
    const dm = await lk.dutyManager()
    if (!dm) {
      return { assigneeId: current.assigneeId, group: current.assignmentGroup, fallbackReason: 'NO_SUPERVISOR' }
    }
    // 组保持原样：主管是负责人，原组仍可协作；目标组不存在时也不能把一个不存在的组名写上去
    return { assigneeId: dm.id, group: current.assignmentGroup, fallbackReason: reason }
  }

  if (reassign) {
    switch (reassign.type) {
      case 'GROUP': {
        const gs = await lk.groupStatus(reassign.group ?? '')
        if (!gs.exists) return toSupervisor('GROUP_NOT_FOUND')
        if (gs.activeMemberIds.length === 0) return toSupervisor('GROUP_NO_ACTIVE_MEMBERS')
        // 改派给组：清空负责人，交给组池认领（与手动升级「人落空交回组池」同口径）
        return { assigneeId: null, group: reassign.group!, fallbackReason: null }
      }
      case 'GROUP_MANAGER': {
        const gs = await lk.groupStatus(reassign.group ?? '')
        if (!gs.exists) return toSupervisor('GROUP_NOT_FOUND')
        if (gs.managerId) return { assigneeId: gs.managerId, group: reassign.group!, fallbackReason: null }
        // 组长不在职但组里有人：交给组池，记一笔原因；组里也没人才找主管
        if (gs.activeMemberIds.length > 0) {
          return { assigneeId: null, group: reassign.group!, fallbackReason: 'GROUP_MANAGER_UNAVAILABLE' }
        }
        return toSupervisor('GROUP_NO_ACTIVE_MEMBERS')
      }
      case 'DUTY_MANAGER':
        return toSupervisor(null)
      case 'ON_CALL': {
        // 排班读失败与「没人值班」同样处理：按值班主管兜底并留痕，升级本身不能因此中断
        const oc = lk.onCall
          ? await lk.onCall({ scheduleId: reassign.scheduleId, group: current.assignmentGroup }).catch((err) => {
              logger.warn({ err: (err as Error).message }, '[EscalationPolicy] 读取值班表失败，按值班主管兜底')
              return null
            })
          : null
        if (!oc) return toSupervisor('ON_CALL_NOT_AVAILABLE')
        // 全租户值班表没有组：保持原负责组，值班人是负责人
        return {
          assigneeId: oc.id,
          group: oc.group ?? current.assignmentGroup,
          fallbackReason: null,
          onCallScheduleId: oc.scheduleId,
        }
      }
    }
  }

  // 没配改派：检查现状是否有人负责。负责人在职 → 不动；负责组有在职成员 → 不动
  if (current.assigneeId && (await lk.isActiveUser(current.assigneeId))) {
    return { assigneeId: current.assigneeId, group: current.assignmentGroup, fallbackReason: null }
  }
  if (current.assignmentGroup) {
    const gs = await lk.groupStatus(current.assignmentGroup)
    if (gs.exists && gs.activeMemberIds.length > 0) {
      return { assigneeId: current.assigneeId, group: current.assignmentGroup, fallbackReason: null }
    }
  }
  return toSupervisor('NO_OWNER')
}

/** 内部、在职、可登录的用户 —— 升级的通知对象与兜底负责人都只从这里挑 */
const ACTIVE_STAFF = {
  status: 'ACTIVE' as const,
  isActive: true,
  isDeleted: false,
  role: { not: 'CUSTOMER_USER' as const },
}

export function dbOwnerLookups(tenantId: string, now: Date): OwnerLookups {
  return {
    async groupStatus(group) {
      if (!group) return { exists: false, activeMemberIds: [], managerId: null }
      const g = await prisma.userGroup.findFirst({
        where: { tenantId, name: group, isDeleted: false, isActive: true },
        select: { managerId: true },
      })
      if (!g) return { exists: false, activeMemberIds: [], managerId: null }
      const members = await prisma.user.findMany({
        where: { tenantId, ...ACTIVE_STAFF, assignmentGroups: { has: group } },
        select: { id: true },
      })
      let managerId: string | null = null
      if (g.managerId) {
        const m = await prisma.user.findFirst({
          where: { id: g.managerId, tenantId, ...ACTIVE_STAFF },
          select: { id: true },
        })
        managerId = m?.id ?? null
      }
      return { exists: true, activeMemberIds: members.map((m) => m.id), managerId }
    },
    async isActiveUser(userId) {
      const n = await prisma.user.count({ where: { id: userId, tenantId, ...ACTIVE_STAFF } })
      return n > 0
    },
    // 排班优先、读失败回落原逻辑，都在 dutyManagerFor 里（services/oncall/schedule.ts）
    async dutyManager() {
      return dutyManagerFor(tenantId, now)
    },
    async onCall(target) {
      return onCallOwnerFor(tenantId, target, now)
    },
  }
}

/** 挑选逻辑已移到核心（呼叫的最后一站社区版也要用），这里保留导出，调用方不用改 */
export { pickDutyManager } from './oncall/schedule'

// ========== 文案（服务端中文，进时间线 / 站内通知 / Telegram） ==========

const NODE_LABEL: Record<string, [zh: string, en: string]> = {
  firstResponse: ['首次响应', 'First response'],
  firstHandle: ['首次处置', 'First action'],
  resolve: ['解决', 'Resolution'],
}

export function describeTrigger(step: EscalationStep): string {
  switch (step.trigger) {
    case 'UNASSIGNED':
      return tr(`未认领超过 ${step.afterMinutes} 分钟`, `Unclaimed for over ${step.afterMinutes} min`)
    case 'NO_RESPONSE':
      return tr(`未响应超过 ${step.afterMinutes} 分钟`, `No response for over ${step.afterMinutes} min`)
    case 'UNRESOLVED':
      return tr(`未解决超过 ${step.afterMinutes} 分钟`, `Unresolved for over ${step.afterMinutes} min`)
    case 'SLA_PERCENT': {
      const label = NODE_LABEL[step.slaNode ?? '']
      const node = label ? tr(...label) : step.slaNode
      return tr(`${node}时限已用 ${step.percent}%`, `${node} time ${step.percent}% used`)
    }
  }
}

const FALLBACK_LABEL: Record<FallbackReason, [zh: string, en: string]> = {
  GROUP_NOT_FOUND: ['目标组不存在或已停用', 'the target group does not exist or is disabled'],
  GROUP_NO_ACTIVE_MEMBERS: ['目标组没有在职成员', 'the target group has no active members'],
  GROUP_MANAGER_UNAVAILABLE: ['目标组组长不在职，交由组内认领', 'the group lead is not active, left for the group to claim'],
  ON_CALL_NOT_AVAILABLE: ['没有可用的值班人，按值班主管处理', 'no one is on call, handed to the duty manager'],
  NO_OWNER: ['工单无可用负责人或负责组', 'the ticket has no available assignee or group'],
  NO_SUPERVISOR: ['租户内没有在职的主管或运维管理员', 'the tenant has no active manager or operations admin'],
}

// ========== 执行一级 ==========

export interface PolicyTicket {
  id: string
  tenantId: string
  ticketNumber: string
  title: string
  priority: string
  status: string
  currentLevel: string | null
  assigneeId: string | null
  assignmentGroup: string | null
  createdAt: Date
  slaRuleId: string | null
  slaStatus: unknown
}

export type FireResult =
  | {
      fired: true
      escalationId: string
      ownership: Ownership
      notified: number
      /** 写入后的级别 / 优先级（没变就是原值），供同一轮后续级别续用 */
      currentLevel: string | null
      priority: string
    }
  | { fired: false; reason: 'ALREADY_FIRED' | 'TICKET_CHANGED' }

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string })?.code === 'P2002'
}

/** 抛这个让事务回滚：条件在读写之间失效（被认领 / 被解决了） */
class TicketChanged extends Error {}

/**
 * 触发一级。调用方已经用 isStepDue 判过；这里在事务里按「读到的快照」做乐观条件写。
 *
 * why 乐观条件而不是只校验触发条件：巡检拿的是批开头读出来的工单，到真正写的时候
 * 别人可能刚认领、刚改派、刚把级别手动升到 L3。只要负责人 / 组 / 级别 / 优先级 / 状态
 * 任何一项和快照不一致就整级回滚（TICKET_CHANGED），下一轮按新状态重新判定 ——
 * 宁可晚一分钟，也不能把别人的操作覆盖掉。写入时也只写真正变化的字段，
 * 级别与优先级只升不降。
 */
export async function fireStep(
  ticket: PolicyTicket,
  ruleId: string,
  step: EscalationStep,
  now: Date = new Date(),
  lookups: OwnerLookups = dbOwnerLookups(ticket.tenantId, now)
): Promise<FireResult> {
  const ownership = await resolveOwnership(
    step.reassign,
    { assigneeId: ticket.assigneeId, assignmentGroup: ticket.assignmentGroup },
    lookups
  )

  const fromLevel = normalizeLevel(ticket.currentLevel)
  const toLevel =
    step.toLevel && levelIndex(normalizeLevel(step.toLevel)) > levelIndex(fromLevel)
      ? normalizeLevel(step.toLevel)
      : fromLevel
  const newPriority = raisedPriority(ticket.priority, step.raisePriorityTo)
  const assigneeChanged = ownership.assigneeId !== ticket.assigneeId
  const groupChanged = ownership.group !== ticket.assignmentGroup

  // 快照本身已经是终态 / 挂起：不该走到这里，直接当作已变化
  if (['RESOLVED', 'CLOSED', 'PENDING'].includes(ticket.status)) return { fired: false, reason: 'TICKET_CHANGED' }

  // 乐观条件：与读到的快照逐项一致才写（含触发条件本身 —— UNASSIGNED 要求 assigneeId 仍为空，
  // NO_RESPONSE 要求 status 仍为 NEW，都已包含在「等于快照」里）
  const guard: Prisma.TicketWhereInput = {
    id: ticket.id,
    tenantId: ticket.tenantId,
    isDeleted: false,
    slaRuleId: ruleId,
    status: ticket.status as TicketStatus,
    assigneeId: ticket.assigneeId,
    assignmentGroup: ticket.assignmentGroup,
    currentLevel: ticket.currentLevel,
    priority: ticket.priority as TicketPriority,
  }

  // 只写真正变化的字段：只通知的级别不碰工单任何列
  const data: Prisma.TicketUncheckedUpdateManyInput = {}
  if (toLevel !== fromLevel) data.currentLevel = toLevel
  if (assigneeChanged) data.assigneeId = ownership.assigneeId
  if (groupChanged) data.assignmentGroup = ownership.group
  if (newPriority) data.priority = newPriority as TicketPriority
  const writesTicket = Object.keys(data).length > 0
  const roundKey = policyStepKey(step.id, ticket.slaStatus as SlaStatus | null)

  const triggerLabel = describeTrigger(step)
  const stepLabel = step.name || triggerLabel
  const names = await loadUserNames(ticket.tenantId, [ticket.assigneeId, ownership.assigneeId])
  const assigneeName = ownership.assigneeId ? names.get(ownership.assigneeId) ?? null : null
  const change: OwnershipChange = {
    fromAssigneeId: ticket.assigneeId,
    fromAssigneeName: ticket.assigneeId ? names.get(ticket.assigneeId) ?? null : null,
    toAssigneeId: ownership.assigneeId,
    toAssigneeName: assigneeName,
    fromGroup: ticket.assignmentGroup,
    toGroup: ownership.group,
  }

  const parts: string[] = []
  if (toLevel !== fromLevel) parts.push(`${tr('级别', 'Level')} ${fromLevel} → ${toLevel}`)
  if (newPriority) parts.push(`${tr('优先级', 'Priority')} ${ticket.priority} → ${newPriority}`)
  // 「从谁转给谁」与 PATCH / 批量 / 手动升级同一口径（ownership-change）
  const moved = describeOwnershipChange(change)
  if (moved) parts.push(assigneeChanged && !ownership.assigneeId ? `${moved}${tr('，交由组内认领', ', left for the group to claim')}` : moved)
  if (ownership.fallbackReason) parts.push(`${tr('兜底：', 'Fallback: ')}${tr(...FALLBACK_LABEL[ownership.fallbackReason])}`)
  const description =
    tr(`触发升级「${stepLabel}」：${triggerLabel}`, `Escalation "${stepLabel}" triggered: ${triggerLabel}`) +
    parts.map((p) => tr('；', '; ') + p).join('')

  const triggerSnapshot = {
    trigger: step.trigger,
    afterMinutes: step.afterMinutes ?? null,
    slaNode: step.slaNode ?? null,
    percent: step.percent ?? null,
  }

  let escalationId: string
  try {
    escalationId = await prisma.$transaction(async (tx) => {
      // 先占坑：唯一键冲突 = 这一级已经触发过（或另一个实例刚抢到），整个事务回滚
      const row = await tx.ticketEscalation.create({
        data: {
          tenantId: ticket.tenantId,
          ticketId: ticket.id,
          slaRuleId: ruleId,
          policyStepId: roundKey,
          fromLevel,
          toLevel,
          fromAssigneeId: ticket.assigneeId,
          toAssigneeId: ownership.assigneeId,
          fromGroup: ticket.assignmentGroup,
          toGroup: ownership.group,
          reason: description,
          isAutomatic: true,
          slaNode: step.slaNode ?? null,
          trigger: triggerSnapshot,
          fallbackReason: ownership.fallbackReason,
        },
        select: { id: true },
      })

      // 有字段要改：条件写；只通知：在事务里按同样条件确认快照仍成立，不写工单
      const matched = writesTicket
        ? (await tx.ticket.updateMany({ where: guard, data })).count
        : await tx.ticket.count({ where: guard })
      if (matched === 0) throw new TicketChanged()

      await tx.ticketTimeline.create({
        data: {
          ticketId: ticket.id,
          action: 'SLA_ESCALATED',
          description,
          performedByName: tr('系统', 'System'),
          isAutomatic: true,
          metadata: {
            escalationId: row.id,
            stepId: step.id,
            round: (ticket.slaStatus as SlaStatus | null)?.reopenCount ?? 0,
            stepName: step.name ?? null,
            ...triggerSnapshot,
            fromLevel,
            toLevel,
            fromPriority: ticket.priority,
            toPriority: newPriority,
            ...ownershipMetadata(change),
            fallbackReason: ownership.fallbackReason,
          },
        },
      })
      return row.id
    })
  } catch (err) {
    if (isUniqueViolation(err)) return { fired: false, reason: 'ALREADY_FIRED' }
    if (err instanceof TicketChanged) return { fired: false, reason: 'TICKET_CHANGED' }
    throw err
  }

  if (ownership.fallbackReason === 'NO_SUPERVISOR' || ownership.fallbackReason === 'NO_OWNER') {
    logger.error(
      `[EscalationPolicy] ${ticket.ticketNumber} 升级后无可用负责人：${tr(...FALLBACK_LABEL[ownership.fallbackReason])}`
    )
  }

  // ---- 提交后的副作用：各自吞错，升级记录已经落库 ----
  const notified = await notifyStep(ticket, step, ownership, description).catch((err) => {
    logger.error({ err: (err as Error).message }, `[EscalationPolicy] ${ticket.ticketNumber} 通知失败`)
    return [] as string[]
  })

  let telegramSent: boolean | null = null
  if (step.telegram) {
    telegramSent = await getChatNotifier()
      .postToTicketThread(ticket.tenantId, ticket.id, {
        kind: 'process',
        text: `[升级] ${ticket.ticketNumber} ${description}\n· ${ticket.ticketNumber}`,
      })
      .catch((err) => {
        logger.warn(
          { err: (err as Error).message, ticketId: ticket.id },
          `[EscalationPolicy] ${ticket.ticketNumber} Telegram 话题提醒失败`
        )
        return false
      })
  }

  // 优先级变了就按新优先级重挂 SLA 规则（与手工改优先级同一条路径）。
  // 新规则的升级级别以新 slaRuleId 为幂等键重新起算 —— P3 升到 P1 后理应按 P1 的升级链走。
  // rematch 自己吞错返回 false，这里再兜一层，和上面的通知 / Telegram 同口径
  if (newPriority) {
    await rematchSlaOnPriorityChange(ticket.tenantId, ticket.id, { performedByName: tr('系统', 'System'), isAutomatic: true }).catch(
      (err) => {
        logger.error({ err: (err as Error).message }, `[EscalationPolicy] ${ticket.ticketNumber} 重挂 SLA 规则失败`)
        return false
      }
    )
  }

  await prisma.ticketEscalation
    .updateMany({
      where: { id: escalationId, tenantId: ticket.tenantId },
      data: {
        actions: {
          notifiedUserIds: notified,
          telegram: telegramSent,
          priority: newPriority ? { from: ticket.priority, to: newPriority } : null,
          reassign: step.reassign ?? null,
        },
      },
    })
    .catch(() => {})

  // 改派给了值班人：发起呼叫要求确认。幂等键挂在升级记录上，巡检重放不会重复呼；
  // 呼叫失败只记日志 —— 负责人已经写上，单子不会因此没人管
  if (ownership.onCallScheduleId) {
    await createPage({
      tenantId: ticket.tenantId,
      dedupeKey: `esc:${escalationId}`,
      source: 'ESCALATION_POLICY',
      scheduleId: ownership.onCallScheduleId,
      ticketId: ticket.id,
      title: `${ticket.ticketNumber} ${ticket.title}`,
      priority: newPriority ?? ticket.priority,
    }).catch((err) => {
      logger.error({ err: (err as Error).message, ticketId: ticket.id }, `[EscalationPolicy] ${ticket.ticketNumber} 发起值班呼叫失败`)
    })
  }

  eventBus.emit(ticket.tenantId, { type: 'TICKET_UPDATED', payload: { ticketId: ticket.id } })

  logger.info(
    `[EscalationPolicy] ${ticket.ticketNumber} 触发「${stepLabel}」` +
      ` | 负责人: ${ownership.assigneeId ?? '空'} | 组: ${ownership.group ?? '空'}` +
      (ownership.fallbackReason ? ` | 兜底: ${ownership.fallbackReason}` : '')
  )

  return {
    fired: true,
    escalationId,
    ownership,
    notified: notified.length,
    currentLevel: toLevel !== fromLevel ? toLevel : ticket.currentLevel,
    priority: newPriority ?? ticket.priority,
  }
}

/**
 * 站内通知：配置的用户 / 组成员 / 角色 + 新负责人，过滤到「能看到这张单的在职内部用户」。
 * 在事务提交之后调用 —— 改派到新组后，新组成员才在可见范围内。
 * 返回实际通知到的用户 ID。
 */
async function notifyStep(
  ticket: PolicyTicket,
  step: EscalationStep,
  ownership: Ownership,
  description: string
): Promise<string[]> {
  const or: Prisma.UserWhereInput[] = []
  const ids = [...step.notifyUserIds, ...(ownership.assigneeId ? [ownership.assigneeId] : [])]
  if (ids.length) or.push({ id: { in: ids } })
  if (step.notifyGroups.length) or.push({ assignmentGroups: { hasSome: step.notifyGroups } })
  if (step.notifyRoles.length) or.push({ role: { in: step.notifyRoles } })
  if (or.length === 0) return []

  const candidates = await prisma.user.findMany({
    where: { tenantId: ticket.tenantId, ...ACTIVE_STAFF, OR: or },
    select: { id: true, role: true, assignmentGroups: true },
  })
  // 双保险：查询已排除 CUSTOMER_USER，这里再滤一遍，防止以后有人改了 ACTIVE_STAFF
  const internal = candidates.filter((u) => u.role !== 'CUSTOMER_USER')
  const visible = await withoutInAppOptOuts(
    ticket.tenantId,
    await filterUsersWhoCanSeeTicket(ticket.tenantId, ticket.id, internal),
    'TICKET_ESCALATED'
  )
  if (visible.length === 0) return []

  await prisma.notification.createMany({
    data: visible.map((u) => ({
      tenantId: ticket.tenantId,
      userId: u.id,
      type: 'TICKET_ESCALATED' as const,
      title: `工单 ${ticket.ticketNumber} 触发升级`,
      message: description,
      priority: ticket.priority === 'P1' ? ('URGENT' as const) : ('HIGH' as const),
      entityType: 'TICKET',
      entityId: ticket.id,
      entityNumber: ticket.ticketNumber,
      actionUrl: `/tickets/${ticket.id}`,
      channels: ['IN_APP'],
    })),
  })
  eventBus.emit(ticket.tenantId, {
    type: 'TICKET_ESCALATED',
    payload: { ticketId: ticket.id, ticketNumber: ticket.ticketNumber, title: ticket.title, priority: ticket.priority },
  })
  return visible.map((u) => u.id)
}

/// ========== 巡检 ==========

const BATCH = 200

/**
 * 会改变「谁负责」的时间线动作：最近一条的时刻就是「最近一次变成无负责人」的上界。
 * 刻意不含 GROUP_CHANGED（只改组、负责人没动）：否则反复改组就能一直重置「未认领」计时
 */
const OWNERSHIP_ACTIONS = ['ASSIGNED', 'UNASSIGNED', 'ESCALATED', 'SLA_ESCALATED']

export interface RunOptions {
  /**
   * 巡检首次启用的时刻，由 worker 维护（Redis，见 workers/escalation-policy.worker.ts）。
   * 与级别的 activatedAt 取较晚者：巡检刚启用时已经满足条件的存量单不会一起触发。
   */
  armedAt?: Date | null
}

/**
 * 跑一轮：逐条有升级策略的启用中 SLA 规则，扫挂在它上面、未解决的工单，触发到点的级别。
 * 每张单、每一级各自 try/catch —— 一张单出错不能拖垮整轮（同 SLA 巡检）。
 *
 * 只扫 isActive 的规则：停用规则 = 停用它的升级策略。已挂在停用规则上的单 SLA 计时 / 违约
 * 照常（sla-check 不看 isActive），只是不再自动升级 —— 管理员停用一条规则时，
 * 期望的是它不再动工单，而不是「新单不挂、老单继续被它改派」。
 */
export async function runEscalationPolicies(
  now: Date = new Date(),
  opts: RunOptions = {}
): Promise<{ checked: number; fired: number; failed: number }> {
  const summary = { checked: 0, fired: 0, failed: 0 }
  // 规则数量很小（每租户十几条），全取后在内存里挑出带策略的
  const rules = await prisma.slaRule.findMany({
    where: { isDeleted: false, isActive: true },
    select: {
      id: true,
      tenantId: true,
      createdAt: true,
      businessHours: true,
      businessHoursConfig: true,
      nonBusinessHoursConfig: true,
      escalations: true,
    },
  })

  for (const rule of rules) {
    const steps = parsePolicySteps(rule.escalations)
    if (steps.length === 0) continue
    const bh = (rule.businessHours as BusinessHours | null) ?? null
    const timing = { business: rule.businessHoursConfig, nonBusiness: rule.nonBusinessHoursConfig }
    // 级别生效时刻：保存接口盖的 activatedAt；种子 / 早期数据没有，按规则创建时刻
    const activeSinceOf = (s: EscalationStep): Date => {
      const at = s.activatedAt ? new Date(s.activatedAt) : rule.createdAt
      return opts.armedAt && opts.armedAt.getTime() > at.getTime() ? opts.armedAt : at
    }

    let cursor: string | undefined
    while (true) {
      const batch: PolicyTicket[] = await prisma.ticket.findMany({
        where: {
          tenantId: rule.tenantId,
          slaRuleId: rule.id,
          isDeleted: false,
          status: { notIn: ['RESOLVED', 'CLOSED'] },
        },
        select: {
          id: true,
          tenantId: true,
          ticketNumber: true,
          title: true,
          priority: true,
          status: true,
          currentLevel: true,
          assigneeId: true,
          assignmentGroup: true,
          createdAt: true,
          slaRuleId: true,
          slaStatus: true,
        },
        orderBy: { id: 'asc' },
        take: BATCH,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      })
      if (batch.length === 0) break
      cursor = batch[batch.length - 1].id
      const ids = batch.map((t) => t.id)

      // 已触发过的级别一次查出，省掉逐级 P2002 试错
      const firedRows = await prisma.ticketEscalation.findMany({
        where: { tenantId: rule.tenantId, ticketId: { in: ids }, slaRuleId: rule.id, policyStepId: { not: null } },
        select: { ticketId: true, policyStepId: true },
      })
      const fired = new Set(firedRows.map((r) => `${r.ticketId}:${r.policyStepId}`))

      // 没负责人的单才需要「最近一次变成无负责人」的时刻（TicketTimeline 没有 tenantId，
      // ticketId 已经来自本租户的批次）
      const unassignedIds = batch.filter((t) => !t.assigneeId).map((t) => t.id)
      const lastOwnership = unassignedIds.length
        ? await prisma.ticketTimeline.groupBy({
            by: ['ticketId'],
            where: { ticketId: { in: unassignedIds }, action: { in: OWNERSHIP_ACTIONS } },
            _max: { createdAt: true },
          })
        : []
      const unassignedSince = new Map(lastOwnership.map((r) => [r.ticketId, r._max.createdAt]))

      for (const t of batch) {
        summary.checked++
        let view = t
        let since: Date | null = unassignedSince.get(t.id) ?? null
        for (const step of steps) {
          const slaStatus = view.slaStatus as SlaStatus | null
          if (fired.has(`${t.id}:${policyStepKey(step.id, slaStatus)}`)) continue
          const due = isStepDue(
            step,
            { status: view.status, assigneeId: view.assigneeId, createdAt: view.createdAt, slaStatus, unassignedSince: since },
            { bh, timing, activeSince: activeSinceOf(step) },
            now
          )
          if (!due) continue
          try {
            const r = await fireStep(view, rule.id, step, now)
            if (!r.fired) {
              // 快照过期（被人改过）：本轮不再动这张单，下一轮按新状态重来
              if (r.reason === 'TICKET_CHANGED') break
              continue
            }
            summary.fired++
            // 同一轮里后续级别按升级后的状态判断：负责人 / 组 / 级别 / 优先级都换成刚写入的值，
            // 否则下一级的乐观条件必然对不上，或者按旧级别把级别写倒退
            if (r.ownership.assigneeId !== view.assigneeId && !r.ownership.assigneeId) since = now
            view = {
              ...view,
              assigneeId: r.ownership.assigneeId,
              assignmentGroup: r.ownership.group,
              currentLevel: r.currentLevel,
              priority: r.priority,
            }
            // 提升了优先级：工单已按新优先级重挂 SLA 规则，本规则剩下的级别不再适用
            if (r.priority !== t.priority) break
          } catch (err) {
            summary.failed++
            logger.error(
              { err: (err as Error).message, ticketId: t.id, stepId: step.id },
              `[EscalationPolicy] ${t.ticketNumber} 升级失败`
            )
          }
        }
      }
      if (batch.length < BATCH) break
    }
  }
  return summary
}

