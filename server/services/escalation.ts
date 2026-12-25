// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { tr } from '../lib/locale'
import { prisma } from '../lib/prisma'
import { logger } from '../lib/logger'
import { triggerNotification } from './notification'
import { hasPolicySteps } from './escalation-policy'
import { describeOwnershipChange, loadUserNames, ownershipMetadata, type OwnershipChange } from './ownership-change'
import { dbOwnerLookups, type FallbackReason, type OwnerLookups } from './escalation-runner'

// ========== 级别 ==========

export const ESCALATION_LEVELS = ['L1', 'L2', 'L3'] as const
export type EscalationLevel = (typeof ESCALATION_LEVELS)[number]

/**
 * Ticket.currentLevel 是可空的自由字符串（历史数据里全是 null）。
 * 统一口径：null / 脏值一律当 L1 —— 工单默认从一线起步。
 */
export function normalizeLevel(v: string | null | undefined): EscalationLevel {
  const up = (v || '').toUpperCase()
  return (ESCALATION_LEVELS as readonly string[]).includes(up)
    ? (up as EscalationLevel)
    : 'L1'
}

export function levelIndex(v: EscalationLevel): number {
  return ESCALATION_LEVELS.indexOf(v)
}

/** 下一级；已在 L3 返回 null —— L3 之上没有级别，到顶就停。 */
export function nextLevel(v: string | null | undefined): EscalationLevel | null {
  const i = levelIndex(normalizeLevel(v))
  return i >= ESCALATION_LEVELS.length - 1 ? null : ESCALATION_LEVELS[i + 1]
}

// ========== SlaRule.escalations 配置 ==========

/**
 * SlaRule.escalations 里的一条。这张 Json 列建库时就留着，一直零消费；
 * 这里给它定型并真正读起来，而不是另起一份配置。
 */
export interface EscalationConfig {
  level?: string // 'L2' / 'L3'
  targetGroup?: string // UserGroup.name
  node?: string // 仅对该 SLA 节点生效（firstResponse/resolve/...），缺省全节点
  afterMinutes?: number // 违约后延迟多久才升（本轮不实现延迟，保留字段）
}

export function parseEscalations(raw: unknown): EscalationConfig[] {
  if (!Array.isArray(raw)) return []
  // 带 trigger 的是升级策略的级别（services/escalation-policy.ts），不是违约升级的目标组配置
  return raw.filter(
    (x): x is EscalationConfig => !!x && typeof x === 'object' && !('trigger' in (x as object))
  )
}

/**
 * 从 SLA 规则配置里挑目标组。配置缺失时回落到 UserGroup.escalationLevel。
 */
export function resolveConfiguredGroup(
  escalations: unknown,
  level: EscalationLevel,
  node?: string | null
): string | null {
  for (const e of parseEscalations(escalations)) {
    if (normalizeLevel(e.level) !== level || !e.targetGroup) continue
    if (e.node && node && e.node !== node) continue
    return e.targetGroup
  }
  return null
}

// ========== 目标组 / 目标负责人 ==========

interface Target {
  group: string | null
  assigneeId: string | null
  assigneeName: string | null
  /** 目标组里的在职内部成员数；组落空时为 0 */
  groupActiveMembers: number
}

/** 内部、在职、可登录的用户：升级目标负责人与组池成员只认这些（与升级策略 ACTIVE_STAFF 同口径） */
const ACTIVE_STAFF = {
  status: 'ACTIVE' as const,
  isActive: true,
  isDeleted: false,
  role: { not: 'CUSTOMER_USER' as const },
}

/**
 * 解析升级目标。两级回落，每一级都可能落空，落空不算失败：
 *  1. 组：SlaRule.escalations 配置 → UserGroup.escalationLevel 匹配的可派工组
 *  2. 人：该组的 UserGroup.managerId → null
 *
 * why 不走 autoAssignTicket()：自动派工是密封决策核（社区版/本地拿不到），
 * 且升级要的是「更高一级有名有姓的负责人」——负载均衡挑出来的人不承担升级责任。
 * 人落空、组里有在职成员时只改组、清空 assigneeId，由该组自行认领；组也落空（或组里没人）时
 * 由 decideEscalationOwnership 保留原负责人与组，见那里的说明。
 */
export async function resolveEscalationTarget(
  tenantId: string,
  level: EscalationLevel,
  opts: { escalations?: unknown; slaNode?: string | null } = {}
): Promise<Target> {
  const configured = resolveConfiguredGroup(opts.escalations, level, opts.slaNode)

  const group = configured
    ? await prisma.userGroup.findFirst({
        where: { tenantId, name: configured, isDeleted: false, isActive: true },
        select: { name: true, managerId: true },
      })
    : await prisma.userGroup.findFirst({
        where: {
          tenantId,
          isDeleted: false,
          isActive: true,
          availableForAssignment: true,
          escalationLevel: levelIndex(level) + 1,
        },
        orderBy: { name: 'asc' },
        select: { name: true, managerId: true },
      })

  let assigneeId = group?.managerId ?? null

  // 目标人必须是本租户的在职内部用户 —— 组长离职 / 停用后 managerId 可能还挂着
  let assigneeName: string | null = null
  if (assigneeId) {
    const u = await prisma.user.findFirst({
      where: { id: assigneeId, tenantId, ...ACTIVE_STAFF },
      select: { id: true, name: true },
    })
    assigneeId = u?.id ?? null
    assigneeName = u?.name ?? null
  }

  const groupActiveMembers = group
    ? await prisma.user.count({ where: { tenantId, ...ACTIVE_STAFF, assignmentGroups: { has: group.name } } })
    : 0

  return { group: group?.name ?? null, assigneeId, assigneeName, groupActiveMembers }
}

export interface EscalationOwnership {
  assigneeId: string | null
  group: string | null
  /** 目标级别没有可用的负责组 / 负责人，保留了原负责人与组（只改级别） */
  kept: boolean
}

/**
 * 升级后的负责人与负责组。
 *
 * why 不能照搬目标：目标级别（如 L3）没配组、组里没人时，目标的负责人与组都是 null，
 * 直接写进去会把原负责人清掉，工单变成「无人负责也无组」的孤儿单（联调 D4）。规则：
 *  1. 请求里显式指定了负责人：用指定的；有目标组就改过去，否则保持原组
 *  2. 目标组有在职组长：转给组长
 *  3. 目标组没有组长但有在职成员：改组、清空负责人，交组池认领
 *  4. 其余（没找到目标组、目标组里没人）：保留原负责人与组，只改级别
 */
export function decideEscalationOwnership(
  current: { assigneeId: string | null; assignmentGroup: string | null },
  target: Pick<Target, 'group' | 'assigneeId' | 'groupActiveMembers'>,
  explicitAssigneeId?: string | null
): EscalationOwnership {
  if (explicitAssigneeId) {
    return { assigneeId: explicitAssigneeId, group: target.group ?? current.assignmentGroup, kept: false }
  }
  if (target.group && target.assigneeId) return { assigneeId: target.assigneeId, group: target.group, kept: false }
  if (target.group && target.groupActiveMembers > 0) return { assigneeId: null, group: target.group, kept: false }
  return { assigneeId: current.assigneeId, group: current.assignmentGroup, kept: true }
}

export interface SettledOwnership extends EscalationOwnership {
  /** 与升级策略同一套兜底原因（TicketEscalation.fallbackReason） */
  fallbackReason: FallbackReason | null
  /** 兜底转给值班主管时的名字，时间线用 */
  supervisorName?: string
}

/**
 * 「保留原负责方」时再确认原负责方还能接住这张单，口径与升级策略 resolveOwnership 的兜底一致：
 *  1. 原负责人在职（ACTIVE_STAFF）→ 保留
 *  2. 原负责人不在职 / 没有，原组有在职成员 → 清空负责人交回原组组池
 *  3. 都没有 → 值班主管（fallbackReason=NO_OWNER）；连主管都没有 → 保持原样并记 NO_SUPERVISOR
 * why：只改级别、把单留在一个已离职的人名下，和升成孤儿单一样没人处理。
 * 不是「保留」分支（转了目标组长 / 目标组池 / 指定负责人）时原样返回。
 */
export async function settleKeptOwnership(
  owner: EscalationOwnership,
  lk: Pick<OwnerLookups, 'groupStatus' | 'isActiveUser' | 'dutyManager'>
): Promise<SettledOwnership> {
  if (!owner.kept) return { ...owner, fallbackReason: null }
  if (owner.assigneeId && (await lk.isActiveUser(owner.assigneeId))) return { ...owner, fallbackReason: null }
  if (owner.group) {
    const gs = await lk.groupStatus(owner.group)
    if (gs.exists && gs.activeMemberIds.length > 0) {
      return { assigneeId: null, group: owner.group, kept: true, fallbackReason: null }
    }
  }
  const dm = await lk.dutyManager()
  if (!dm) return { ...owner, fallbackReason: 'NO_SUPERVISOR' }
  return { assigneeId: dm.id, group: owner.group, kept: true, fallbackReason: 'NO_OWNER', supervisorName: dm.name }
}

/** 时间线里「负责方怎么处理的」那一段 */
function ownershipNote(owner: SettledOwnership, change: OwnershipChange): string {
  // 「从谁转给谁」统一由 ownership-change 拼，与 PATCH / 批量 / 分派规则同一口径
  const moved = describeOwnershipChange(change)
  if (!owner.kept) return moved ? `${tr('，', ', ')}${moved}` : ''
  const head = tr('，目标级别没有可用的负责组', ', no group is available at the target level')
  const tail = moved ? tr(`（${moved}）`, ` (${moved})`) : ''
  if (owner.fallbackReason === 'NO_SUPERVISOR') return `${head}${tr('；原负责方无人在职，也没有可用的值班主管，需尽快人工指派', '; no one on the original side is active and no duty manager is available, assign it manually as soon as possible')}${tail}`
  if (owner.fallbackReason === 'NO_OWNER') return `${head}${tr('；原负责方无人在职，转值班主管', '; no one on the original side is active, moved to the duty manager')}${owner.supervisorName ? ` ${owner.supervisorName}` : ''}${tail}`
  if (change.fromAssigneeId && !owner.assigneeId) return `${head}${tr(`；原负责人已不在职，交回原组 ${owner.group} 组池`, `; the original assignee is no longer active, returned to the ${owner.group} queue`)}${tail}`
  return `${head}${tr('，保留原负责人与组', ', assignee and group unchanged')}`
}

/**
 * 手动升级时显式指定的负责人：本租户在职用户才返回。调用方再拒绝报单人（isCustomer），
 * 口径同 routes/tickets.ts assertAssigneeInTenant：别的租户的人、报单人都不能当负责人
 */
export async function findEscalationAssignee(
  tenantId: string,
  userId: string
): Promise<{ id: string; name: string; isCustomer: boolean } | null> {
  const u = await prisma.user.findFirst({
    where: { id: userId, tenantId, status: 'ACTIVE', isActive: true, isDeleted: false },
    select: { id: true, name: true, role: true },
  })
  return u ? { id: u.id, name: u.name, isCustomer: u.role === 'CUSTOMER_USER' } : null
}

// ========== 升级 ==========

export type EscalationSkipReason =
  | 'MAX_LEVEL'
  | 'NOT_HIGHER'
  | 'TICKET_NOT_FOUND'
  | 'POLICY_MANAGED'

export interface EscalationResult {
  escalated: boolean
  reason?: EscalationSkipReason
  fromLevel?: EscalationLevel
  toLevel?: EscalationLevel
  targetGroup?: string | null
  targetAssigneeId?: string | null
  /** 目标级别没有可用负责组，保留了原负责人与组 */
  ownerKept?: boolean
  escalationId?: string
}

export interface EscalateInput {
  tenantId: string
  ticketId: string
  /** 缺省升一级 */
  toLevel?: EscalationLevel
  reason: string
  isAutomatic: boolean
  slaNode?: string | null
  actor?: { id?: string; name?: string }
  /** 手动升级时显式指定的负责人，调用方已用 findEscalationAssignee 校验过 */
  assignee?: { id: string; name: string }
}

export async function escalateTicket(input: EscalateInput): Promise<EscalationResult> {
  const ticket = await prisma.ticket.findFirst({
    where: { id: input.ticketId, tenantId: input.tenantId, isDeleted: false },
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
      createdById: true,
      slaRuleId: true,
    },
  })
  if (!ticket) return { escalated: false, reason: 'TICKET_NOT_FOUND' }

  const fromLevel = normalizeLevel(ticket.currentLevel)
  const toLevel = input.toLevel ?? nextLevel(fromLevel)

  // 到顶就停：L3 之上没有级别。不报错 —— 违约巡检每轮都会碰到这种单。
  if (!toLevel) return { escalated: false, reason: 'MAX_LEVEL', fromLevel }
  if (levelIndex(toLevel) <= levelIndex(fromLevel)) {
    return { escalated: false, reason: 'NOT_HIGHER', fromLevel, toLevel }
  }

  let escalations: unknown = []
  if (ticket.slaRuleId) {
    const rule = await prisma.slaRule.findFirst({
      where: { id: ticket.slaRuleId, tenantId: input.tenantId },
      select: { escalations: true },
    })
    escalations = rule?.escalations ?? []
  }

  const target = await resolveEscalationTarget(input.tenantId, toLevel, {
    escalations,
    slaNode: input.slaNode,
  })

  const fromAssigneeId = ticket.assigneeId
  const fromGroup = ticket.assignmentGroup
  const owner = await settleKeptOwnership(
    decideEscalationOwnership(ticket, target, input.assignee?.id),
    dbOwnerLookups(input.tenantId, new Date())
  )
  // 通知与时间线里显示的负责人名字：指定的 > 目标组长 > 保留的原负责人
  let assigneeName = input.assignee?.name ?? (owner.assigneeId && owner.assigneeId === target.assigneeId ? target.assigneeName : null)
  if (!assigneeName && owner.assigneeId) {
    const u = await prisma.user.findFirst({
      where: { id: owner.assigneeId, tenantId: input.tenantId },
      select: { name: true },
    })
    assigneeName = u?.name ?? null
  }
  const groupChanged = owner.group !== fromGroup
  const fromAssigneeName = fromAssigneeId
    ? (fromAssigneeId === owner.assigneeId ? assigneeName : null) ??
      (await loadUserNames(input.tenantId, [fromAssigneeId])).get(fromAssigneeId) ??
      null
    : null
  const change: OwnershipChange = {
    fromAssigneeId,
    fromAssigneeName,
    toAssigneeId: owner.assigneeId,
    toAssigneeName: assigneeName,
    fromGroup,
    toGroup: owner.group,
  }

  const escalation = await prisma.$transaction(async (tx) => {
    await tx.ticket.update({
      where: { id: ticket.id },
      data: {
        currentLevel: toLevel,
        assignmentGroup: owner.group,
        assigneeId: owner.assigneeId,
      },
    })

    const row = await tx.ticketEscalation.create({
      data: {
        tenantId: ticket.tenantId,
        ticketId: ticket.id,
        fromLevel,
        toLevel,
        fromAssigneeId,
        toAssigneeId: owner.assigneeId,
        fromGroup,
        toGroup: owner.group,
        reason: input.reason,
        isAutomatic: input.isAutomatic,
        slaNode: input.slaNode ?? null,
        fallbackReason: owner.fallbackReason,
      },
    })

    await tx.ticketTimeline.create({
      data: {
        ticketId: ticket.id,
        action: 'ESCALATED',
        description:
          `${tr('工单升级', 'Ticket escalated')} ${fromLevel} → ${toLevel}` +
          ownershipNote(owner, change) +
          `${tr('：', ': ')}${input.reason}`,
        performedById: input.actor?.id ?? null,
        performedByName: input.actor?.name ?? (input.isAutomatic ? tr('系统', 'System') : null),
        isAutomatic: input.isAutomatic,
        metadata: {
          fromLevel,
          toLevel,
          ...ownershipMetadata(change),
          targetGroup: target.group,
          ownerKept: owner.kept,
          fallbackReason: owner.fallbackReason,
          slaNode: input.slaNode ?? null,
        } as any,
      },
    })

    return row
  })

  triggerNotification(
    'TICKET_ESCALATED',
    {
      id: ticket.id,
      tenantId: ticket.tenantId,
      ticketNumber: ticket.ticketNumber,
      title: ticket.title,
      priority: ticket.priority,
      status: ticket.status,
      assigneeId: owner.assigneeId,
      assigneeName,
      createdById: ticket.createdById,
      // 手工升级：操作人自己不用被告知「你升级了这单」。
      // 自动升级（SLA 触发）时 actor 为空，谁都不排除。
      actorId: input.actor?.id ?? null,
    },
    { fromLevel, toLevel, escalationReason: input.reason }
  )

  logger.info(
    `[Escalation] ${ticket.ticketNumber} ${fromLevel} → ${toLevel}` +
      ` | 组: ${owner.group ?? '空'} | 负责人: ${owner.assigneeId ?? '空'}` +
      (owner.kept ? ' | 目标级别无可用负责组' : '') +
      (owner.fallbackReason ? ` | 兜底: ${owner.fallbackReason}` : '')
  )
  if (owner.fallbackReason === 'NO_SUPERVISOR') {
    logger.warn(`[Escalation] ${ticket.ticketNumber} 升级后无可用负责人：原负责方无人在职，租户内也没有在职主管`)
  }

  return {
    escalated: true,
    fromLevel,
    toLevel,
    // 只在真的换了组时给：前端提示「→ 某组」，保留原组时不能显示成转派
    targetGroup: groupChanged ? owner.group : null,
    targetAssigneeId: owner.assigneeId,
    ownerKept: owner.kept,
    escalationId: escalation.id,
  }
}

/**
 * SLA 违约自动升级。
 *
 * 幂等靠 SlaBreach.escalated 这一列：同一条违约记录只升一次。
 * 巡检每 60s 跑一次，detectBreaches 靠 breachedNodes 去重不会重复建 breach，
 * 但这里再加一道 —— 违约记录是升级的唯一凭据，重复升级会把工单一路顶到 L3。
 */
export async function escalateOnBreach(breachId: string): Promise<EscalationResult> {
  // 规则配了升级策略（新格式）就由策略 worker 接管：违约 = SLA 100%，策略里自有对应级别。
  // why 不两边都升：同一次违约既被这里顶一级、又被策略按 100% 级别再改派一次，工单会
  // 在两个目标组之间来回跳。不占坑（escalated 保持 false），违约记录如实反映「未走老升级」。
  const pre = await prisma.slaBreach.findUnique({
    where: { id: breachId },
    select: { slaRule: { select: { escalations: true } } },
  })
  if (pre && hasPolicySteps(pre.slaRule.escalations)) {
    return { escalated: false, reason: 'POLICY_MANAGED' }
  }

  // 条件更新占坑：escalated=false 才抢得到，并发巡检只有一个能进来
  const claimed = await prisma.slaBreach.updateMany({
    where: { id: breachId, escalated: false },
    data: { escalated: true, escalatedAt: new Date() },
  })
  if (claimed.count === 0) return { escalated: false, reason: 'NOT_HIGHER' }

  const breach = await prisma.slaBreach.findUnique({
    where: { id: breachId },
    select: { tenantId: true, ticketId: true, breachedNode: true, delayMinutes: true },
  })
  if (!breach) return { escalated: false, reason: 'TICKET_NOT_FOUND' }

  const result = await escalateTicket({
    tenantId: breach.tenantId,
    ticketId: breach.ticketId,
    reason: tr(
      `SLA 违约自动升级（${breach.breachedNode} 超时 ${Math.round(breach.delayMinutes)} 分钟）`,
      `Escalated automatically after an SLA breach (${breach.breachedNode} overdue by ${Math.round(breach.delayMinutes)} min)`
    ),
    isAutomatic: true,
    slaNode: breach.breachedNode,
  })

  if (result.escalated) {
    await prisma.slaBreach.update({
      where: { id: breachId },
      data: { escalationTarget: result.targetGroup ?? result.toLevel ?? null },
    })
  } else if (result.reason === 'TICKET_NOT_FOUND') {
    // 工单查不到多半是并发删除这类瞬时态，把坑退回去让后续重试
    await prisma.slaBreach.updateMany({
      where: { id: breachId },
      data: { escalated: false, escalatedAt: null },
    })
  } else {
    // 已到 L3：停在 L3 不再升，escalated 保持 true 表示「已处理、无更高级别」。
    // 经理侧不需要额外通知 —— SLA_BREACHED 通知本来就抄送 SOC_MANAGER/OPS_ADMIN。
    logger.info(`[Escalation] 违约 ${breachId} 未升级: ${result.reason}`)
  }

  return result
}
