// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 审批流（5-2）。
 *
 * 三个场景共用一套：工单关闭、权限申请、变更授权。差别只在 `type` 与
 * `resourceType/resourceId` 指向谁，流转逻辑一份。
 *
 * 设计要点：
 * - **串行多级**。第 N 步没过，第 N+1 步的审批人根本看不到它 —— 并行会签听起来
 *   更灵活，但那要引入「几人通过算通过」的阈值配置，而当前没有任何场景需要。
 *   真需要时在 ApprovalStep 上加一列 quorum，不影响这里的推进逻辑。
 * - **状态由步骤派生**。Approval.status 落列，但值只由纯函数 deriveStatus(steps)
 *   算出，且与步骤决策在同一个事务里写。收口成一个决策点，才不会出现
 *   「所有步骤都通过了、审批还挂在 PENDING」这种没人看得懂的状态。
 * - **不加新的商业特征键**。FEATURES 里没有审批相关的键，新增键必须同步改
 *   license server 的 set-tiers 与 EDITIONS.md（本仓库改不到那一侧），
 *   而一个只在本仓库声明、发证侧不认的键等于永远关闭。所以审批流按社区版基线做，
 *   用角色门槛控制。真要收费：在 license server 加 approval_workflow 键，
 *   再在这里挂 requireFeature，改动是一行。
 */

import { prisma } from '../lib/prisma'

export const APPROVAL_TYPES = ['TICKET_CLOSE', 'PERMISSION_REQUEST', 'CHANGE_AUTHORIZATION'] as const
export type ApprovalType = (typeof APPROVAL_TYPES)[number]

export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'
export type StepStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'SKIPPED'

export interface StepView {
  stepIndex: number
  status: StepStatus
  approverRole: string | null
  approverId: string | null
}

// ========== 纯函数层 ==========

/**
 * 由步骤集合派生审批状态。
 *
 * 规则（**一处定义，路由与测试都引这里**）：
 * - 任何一步 REJECTED  -> 整个审批 REJECTED（一票否决，串行流程里后面的步骤不再有意义）
 * - 全部 APPROVED/SKIPPED -> APPROVED
 * - 其余 -> PENDING
 *
 * CANCELLED 不在这里派生：那是申请人主动撤回，是外部动作而不是步骤的函数。
 */
export function deriveStatus(steps: Array<{ status: StepStatus }>): ApprovalStatus {
  if (steps.length === 0) return 'PENDING'
  if (steps.some((s) => s.status === 'REJECTED')) return 'REJECTED'
  if (steps.every((s) => s.status === 'APPROVED' || s.status === 'SKIPPED')) return 'APPROVED'
  return 'PENDING'
}

/** 下一个待决策的步序；没有待决策步骤时返回 null */
export function nextPendingStep(steps: Array<{ stepIndex: number; status: StepStatus }>): number | null {
  const pending = steps
    .filter((s) => s.status === 'PENDING')
    .sort((a, b) => a.stepIndex - b.stepIndex)
  return pending.length > 0 ? pending[0].stepIndex : null
}

export type DecideBlockReason =
  | 'NOT_PENDING'       // 审批已终结
  | 'NOT_CURRENT_STEP'  // 还没轮到这一步
  | 'NOT_APPROVER'      // 不是这一步的审批人
  | 'SELF_APPROVAL'     // 申请人自己批自己
  | null

/**
 * 能不能对某一步做决策（纯函数，边界全钉在测试里）。
 *
 * why 单列出 SELF_APPROVAL：审批的全部意义就是让**另一个人**看一眼。允许自批的话，
 * 「关单需审批」等于给关单多点一次按钮，合规审计第一个查的就是这条。
 * 即便申请人本人恰好拥有审批角色，也要拦 —— 角色对不代表制衡在。
 */
export function checkDecidable(
  approval: { status: ApprovalStatus; currentStep: number; requestedById: string },
  step: { stepIndex: number; status: StepStatus; approverRole: string | null; approverId: string | null },
  actor: { userId: string; role: string }
): DecideBlockReason {
  if (approval.status !== 'PENDING') return 'NOT_PENDING'
  if (step.status !== 'PENDING') return 'NOT_PENDING'
  if (step.stepIndex !== approval.currentStep) return 'NOT_CURRENT_STEP'
  if (approval.requestedById === actor.userId) return 'SELF_APPROVAL'

  // 指定到人优先于角色：既指了人又写了角色时，只有那个人能批
  if (step.approverId) {
    return step.approverId === actor.userId ? null : 'NOT_APPROVER'
  }
  if (step.approverRole) {
    return step.approverRole === actor.role ? null : 'NOT_APPROVER'
  }
  // 两者都没配：服务层建审批时就该拒绝，走到这里说明是脏数据，一律拦下
  return 'NOT_APPROVER'
}

/** 一步驳回后，后续还没决策的步骤应该标成什么 —— SKIPPED（不是 REJECTED，它们没人看过） */
export function stepsAfterRejection(
  steps: Array<{ stepIndex: number; status: StepStatus }>,
  rejectedIndex: number
): number[] {
  return steps
    .filter((s) => s.stepIndex > rejectedIndex && s.status === 'PENDING')
    .map((s) => s.stepIndex)
}

// ========== 聚合层 ==========

export interface StepInput {
  approverRole?: string | null
  approverId?: string | null
  approverName?: string | null
}

/**
 * 关单审批只认这两个角色。申请人自己定义审批步骤，如果角色是自由串，
 * 两个 L1 互相批一下就能绕过租户的 requireCloseApproval，闸门形同虚设。
 * 指定到人（approverId）时路由侧同样要校验那个人的角色在这个集合里。
 */
export const CLOSE_APPROVER_ROLES = ['SOC_MANAGER', 'OPS_ADMIN'] as const

export function isCloseApproverRole(role: string | null | undefined): boolean {
  return (CLOSE_APPROVER_ROLES as readonly string[]).includes(role ?? '')
}

/** 建审批时的步骤校验：每一步至少要有一个能批的人/角色，否则建出来就是死流程 */
export function validateSteps(steps: StepInput[], type?: ApprovalType): string | null {
  if (steps.length === 0) return '至少需要一个审批步骤'
  if (steps.length > 10) return '审批步骤最多 10 级'
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]
    if (!s.approverId && !s.approverRole) {
      return `第 ${i + 1} 步没有指定审批人或审批角色，建出来就没人能批`
    }
    if (type === 'TICKET_CLOSE' && s.approverRole && !isCloseApproverRole(s.approverRole)) {
      return `第 ${i + 1} 步的审批角色 ${s.approverRole} 无权审批关单，只允许 ${CLOSE_APPROVER_ROLES.join(' / ')}`
    }
  }
  return null
}

export async function createApproval(
  tenantId: string,
  input: {
    type: ApprovalType
    title: string
    reason?: string | null
    resourceType: string
    resourceId: string
    steps: StepInput[]
  },
  requester: { userId: string; name: string }
) {
  return prisma.approval.create({
    data: {
      tenantId,
      type: input.type,
      title: input.title,
      reason: input.reason ?? null,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      requestedById: requester.userId,
      requestedByName: requester.name,
      currentStep: 1,
      steps: {
        create: input.steps.map((s, i) => ({
          stepIndex: i + 1,
          approverRole: s.approverRole ?? null,
          approverId: s.approverId ?? null,
          approverName: s.approverName ?? null,
        })),
      },
    },
    include: { steps: { orderBy: { stepIndex: 'asc' } } },
  })
}

export interface DecideResult {
  status: ApprovalStatus
  currentStep: number
}

/**
 * 对当前步做决策，并把审批整体状态推到位。
 *
 * 全程一个事务：步骤决策、后续步骤置 SKIPPED、审批状态与 currentStep 推进
 * 必须一起成功。分开写的话，一次中途失败就会留下「第 2 步已通过、审批还停在第 1 步」
 * 的状态，而没有任何补偿任务会去修它。
 */
export async function decideStep(
  tenantId: string,
  approvalId: string,
  stepIndex: number,
  decision: 'APPROVED' | 'REJECTED',
  actor: { userId: string; name: string; role: string },
  comment?: string
): Promise<{ ok: true; result: DecideResult } | { ok: false; reason: DecideBlockReason | 'NOT_FOUND' }> {
  const approval = await prisma.approval.findFirst({
    where: { id: approvalId, tenantId },
    include: { steps: { orderBy: { stepIndex: 'asc' } } },
  })
  if (!approval) return { ok: false, reason: 'NOT_FOUND' }

  const step = approval.steps.find((s) => s.stepIndex === stepIndex)
  if (!step) return { ok: false, reason: 'NOT_FOUND' }

  const block = checkDecidable(
    {
      status: approval.status as ApprovalStatus,
      currentStep: approval.currentStep,
      requestedById: approval.requestedById,
    },
    {
      stepIndex: step.stepIndex,
      status: step.status as StepStatus,
      approverRole: step.approverRole,
      approverId: step.approverId,
    },
    actor
  )
  if (block) return { ok: false, reason: block }

  // 先在内存里把决策后的步骤集合算出来，再用同一份算最终状态 ——
  // 「改库后重新查一遍再算」会多一次往返，而且中间有别人插进来的窗口
  const afterSteps = approval.steps.map((s) =>
    s.stepIndex === stepIndex ? { ...s, status: decision as StepStatus } : { ...s, status: s.status as StepStatus }
  )
  const skipped = decision === 'REJECTED' ? stepsAfterRejection(afterSteps, stepIndex) : []
  for (const idx of skipped) {
    const target = afterSteps.find((s) => s.stepIndex === idx)
    if (target) target.status = 'SKIPPED'
  }

  const status = deriveStatus(afterSteps)
  const nextStep = nextPendingStep(afterSteps)

  await prisma.$transaction([
    prisma.approvalStep.update({
      where: { id: step.id },
      data: {
        status: decision,
        decidedById: actor.userId,
        decidedByName: actor.name,
        comment: comment ?? null,
        decidedAt: new Date(),
      },
    }),
    ...(skipped.length > 0
      ? [
          prisma.approvalStep.updateMany({
            where: { approvalId: approval.id, stepIndex: { in: skipped } },
            data: { status: 'SKIPPED' },
          }),
        ]
      : []),
    prisma.approval.update({
      where: { id: approval.id },
      data: {
        status,
        // 终结后 currentStep 停在最后决策的那一步，不再往前跑
        currentStep: nextStep ?? stepIndex,
        decidedAt: status === 'PENDING' ? null : new Date(),
      },
    }),
  ])

  return { ok: true, result: { status, currentStep: nextStep ?? stepIndex } }
}

/**
 * 关单闸门：这张工单能不能关。
 *
 * 三种结果：
 *  - null                 放行
 *  - 'PENDING_APPROVAL'   有在跑的审批，等它走完
 *  - 'APPROVAL_REQUIRED'  租户要求关单必须审批，但这张工单还没发起过
 *
 * why 「有 PENDING 就拦」与租户开关无关：即便没开强制审批，只要有人对这张单子发起了
 * 关单审批，就说明团队正在走流程 —— 这时候有人直接点关闭，等于绕过正在进行的评审。
 */
export async function checkCloseAllowed(
  tenantId: string,
  ticketId: string,
  requireApproval: boolean
): Promise<'PENDING_APPROVAL' | 'APPROVAL_REQUIRED' | null> {
  const pending = await prisma.approval.count({
    where: { tenantId, type: 'TICKET_CLOSE', resourceType: 'Ticket', resourceId: ticketId, status: 'PENDING' },
  })
  if (pending > 0) return 'PENDING_APPROVAL'
  if (!requireApproval) return null

  // 只认「最近一次 APPROVED 且晚于工单最后一次 REOPENED」：一条历史通过记录
  // 不能让重开后的单子永久免审，否则闸门只在第一次关单时有效。
  const [lastApproved, lastReopened] = await Promise.all([
    prisma.approval.findFirst({
      where: { tenantId, type: 'TICKET_CLOSE', resourceType: 'Ticket', resourceId: ticketId, status: 'APPROVED' },
      orderBy: { decidedAt: 'desc' },
      select: { decidedAt: true, updatedAt: true },
    }),
    prisma.ticketTimeline.findFirst({
      where: { ticketId, action: 'STATUS_CHANGED', metadata: { path: ['to'], equals: 'REOPENED' } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    }),
  ])
  if (!lastApproved) return 'APPROVAL_REQUIRED'
  const approvedAt = lastApproved.decidedAt ?? lastApproved.updatedAt
  if (lastReopened && approvedAt <= lastReopened.createdAt) return 'APPROVAL_REQUIRED'
  return null
}

/** 我待办的审批：只看轮到我的那一步（前面没走完的不该出现在待办里） */
export async function listMyPending(
  tenantId: string,
  actor: { userId: string; role: string },
  opts: { skip: number; take: number; search?: string }
) {
  // 搜索字段与 routes/approvals.ts 的 searchWhere 同一份，两边要一起改
  const contains = opts.search ? { contains: opts.search, mode: 'insensitive' as const } : null
  const where = {
    tenantId,
    ...(contains && { OR: [{ title: contains }, { requestedByName: contains }, { resourceId: contains }] }),
    status: 'PENDING' as const,
    // 申请人自己发起的不进自己的待办（checkDecidable 也会拦，这里先不显示）
    requestedById: { not: actor.userId },
    steps: {
      some: {
        status: 'PENDING' as const,
        OR: [{ approverId: actor.userId }, { approverRole: actor.role }],
      },
    },
  }
  const [items, total] = await Promise.all([
    prisma.approval.findMany({
      where,
      include: { steps: { orderBy: { stepIndex: 'asc' } } },
      orderBy: { createdAt: 'desc' },
      skip: opts.skip,
      take: opts.take,
    }),
    prisma.approval.count({ where }),
  ])
  // 「轮到我」要看 currentStep，而 Prisma 的关系过滤表达不了「steps 里那一条的
  // stepIndex 等于父行的 currentStep」，所以在内存里再筛一次
  return {
    items: items.filter((a) => {
      const cur = a.steps.find((s) => s.stepIndex === a.currentStep)
      if (!cur || cur.status !== 'PENDING') return false
      return cur.approverId === actor.userId || cur.approverRole === actor.role
    }),
    total,
  }
}
