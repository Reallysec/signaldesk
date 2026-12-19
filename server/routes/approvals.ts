// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { z } from 'zod'
import { HTTPException } from 'hono/http-exception'
import { prisma } from '../lib/prisma'
import { pageQuery, limitQuery, toSkipTake } from '../lib/pagination'
import { auth, type AuthUser } from '../middleware/auth'
import { writeAuditLog } from '../services/audit'
import { eventBus } from '../lib/event-bus'
import {
  APPROVAL_TYPES,
  CLOSE_APPROVER_ROLES,
  createApproval,
  isCloseApproverRole,
  decideStep,
  listMyPending,
  validateSteps,
  type ApprovalType,
} from '../services/approval'
import type { AppEnv } from '../types'

export const approvalRoutes = new Hono<AppEnv>()

approvalRoutes.use('*', auth())
/*
 * 不挂 requireFeature：FEATURES 里没有审批相关的键，而新增键必须同步改
 * license server 的 set-tiers（本仓库改不到那一侧）—— 只在这边声明的键
 * 发证侧不认，等于永远关闭。审批流按社区版基线做，用角色与审批人身份控制。
 * 真要收费：license server 加 approval_workflow 键，这里补一行 requireFeature。
 */

// ========== Schemas ==========

const stepSchema = z
  .object({
    approverRole: z.string().trim().max(40).nullable().optional(),
    approverId: z.string().trim().max(40).nullable().optional(),
    approverName: z.string().trim().max(120).nullable().optional(),
  })
  .strict()

const createSchema = z.object({
  type: z.enum(APPROVAL_TYPES),
  title: z.string().trim().min(1).max(200),
  reason: z.string().max(2000).nullable().optional(),
  // 前端 RESOURCE_TYPE 只映射到这两种；收窄成枚举才能按类型校验资源存在
  resourceType: z.enum(['Ticket', 'User']),
  resourceId: z.string().trim().min(1).max(40),
  steps: z.array(stepSchema).min(1).max(10),
})

const decideSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  comment: z.string().max(2000).optional(),
})

// 与前端 app/features/approvals/components/approval-columns.tsx 列 id 对应
const SORTABLE_COLUMNS = ['title', 'resourceId', 'requestedByName', 'currentStep', 'status', 'createdAt'] as const

const listQuerySchema = z.object({
  page: pageQuery,
  limit: limitQuery(25),
  type: z.string().optional(),
  status: z.string().optional(),
  resourceId: z.string().optional(),
  /** 标题 / 发起人 / 对象 ID 模糊匹配（不分大小写） */
  search: z.string().trim().max(200).optional(),
  /** 'true' → 只看轮到我批的 */
  mine: z.string().optional(),
  // 白名单：sortBy 直接进 Prisma orderBy，自由串会打出 500；非法值回落默认（同 routes/tickets.ts）
  sortBy: z.enum(SORTABLE_COLUMNS).catch('createdAt'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
})

/** 搜索命中的字段；listMyPending 里有同一份，两边要一起改 */
function searchWhere(search: string) {
  const contains = { contains: search, mode: 'insensitive' as const }
  return { OR: [{ title: contains }, { requestedByName: contains }, { resourceId: contains }] }
}

/** 被拦下的原因翻成人话 —— 前端直接显示，不用再维护一份映射 */
const BLOCK_MESSAGE: Record<string, string> = {
  NOT_FOUND: '审批或步骤不存在',
  NOT_PENDING: '该审批已结束，无法再决策',
  NOT_CURRENT_STEP: '前面的审批步骤尚未完成',
  NOT_APPROVER: '你不是这一步的审批人',
  SELF_APPROVAL: '不能审批自己发起的申请',
}

// ========== Routes ==========

/**
 * GET /api/approvals - 审批列表
 *
 * mine=true 走 listMyPending：只返回**轮到我这一步**的，前面没走完的不进待办 ——
 * 否则三级审批的第三级从第一天起就能在待办里看到还没轮到他的单子。
 */
approvalRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const query = listQuerySchema.parse(c.req.query())
  const { skip, take } = toSkipTake(query.page, query.limit)

  if (query.mine === 'true') {
    const { items, total } = await listMyPending(
      tenantId,
      { userId: user.userId, role: user.role },
      { skip, take, search: query.search }
    )
    return c.json({
      success: true,
      data: { items, total, page: query.page, limit: query.limit, totalPages: Math.ceil(total / query.limit) },
    })
  }

  // 状态计数按「除状态外的其它条件」算：勾了 PENDING 之后其它状态的数字不该归零
  const base: Record<string, unknown> = { tenantId }
  if (query.type) base.type = { in: query.type.split(',') }
  if (query.resourceId) base.resourceId = query.resourceId
  if (query.search) Object.assign(base, searchWhere(query.search))
  const where = query.status ? { ...base, status: { in: query.status.split(',') } } : base

  const [items, total, grouped] = await Promise.all([
    prisma.approval.findMany({
      where,
      include: { steps: { orderBy: { stepIndex: 'asc' } } },
      orderBy: { [query.sortBy]: query.sortOrder },
      skip,
      take,
    }),
    prisma.approval.count({ where }),
    prisma.approval.groupBy({ by: ['status'], where: base, _count: { _all: true } }),
  ])
  const statusCounts = Object.fromEntries(grouped.map((g) => [g.status, g._count._all]))

  return c.json({
    success: true,
    data: {
      items,
      total,
      page: query.page,
      limit: query.limit,
      totalPages: Math.ceil(total / query.limit),
      statusCounts,
    },
  })
})

/** GET /api/approvals/:id - 审批详情 */
approvalRoutes.get('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const approval = await prisma.approval.findFirst({
    where: { id: c.req.param('id'), tenantId },
    include: { steps: { orderBy: { stepIndex: 'asc' } } },
  })
  if (!approval) throw new HTTPException(404, { message: '审批不存在' })
  return c.json({ success: true, data: approval })
})

/**
 * POST /api/approvals - 发起审批
 *
 * 任何已认证用户都能发起（申请是下位动作），能不能**批**才由步骤上的
 * approverId / approverRole 决定。
 */
approvalRoutes.post('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = createSchema.parse(await c.req.json())

  const stepError = validateSteps(body.steps, body.type)
  if (stepError) throw new HTTPException(400, { message: stepError })

  // 指定到人的审批人必须是本租户的活跃账号 —— 不校验就能把审批指给别的租户的人，
  // 那条审批会永远卡在这一步（对方根本看不到），且泄露了一个外部 userId
  const namedIds = [...new Set(body.steps.map((s) => s.approverId).filter(Boolean) as string[])]
  if (namedIds.length > 0) {
    const found = await prisma.user.findMany({
      where: { id: { in: namedIds }, tenantId, isDeleted: false, isActive: true },
      select: { id: true, role: true },
    })
    if (found.length !== namedIds.length) {
      throw new HTTPException(400, { message: '指定的审批人不存在或不属于当前租户' })
    }
    // 关单审批指定到人时，那个人的角色也得是关单审批角色，否则按角色的限制被 approverId 绕过
    if (body.type === 'TICKET_CLOSE' && found.some((u) => !isCloseApproverRole(u.role))) {
      throw new HTTPException(400, {
        message: `关单审批人只能是 ${CLOSE_APPROVER_ROLES.join(' / ')}`,
      })
    }
  }

  // 资源必须存在于本租户且处在审批说得通的状态：不校验就能对任意字符串发起
  // TICKET_CLOSE，或对已关闭的工单再发一次关单审批，审批人看到的是一条指向空物的申请
  // 界面上填的是工单编号 / 用户名 / 邮箱（内部 id 没人知道），这里解析成 id 再落库，
  // 后面的并存校验与关单闸门都按 id 比
  if (body.resourceType === 'Ticket') {
    const ticket = await prisma.ticket.findFirst({
      where: { tenantId, isDeleted: false, OR: [{ id: body.resourceId }, { ticketNumber: body.resourceId.toUpperCase() }] },
      select: { id: true, status: true },
    })
    if (!ticket) throw new HTTPException(404, { message: '审批对象工单不存在' })
    if (body.type === 'TICKET_CLOSE' && ticket.status === 'CLOSED') {
      throw new HTTPException(400, { message: '工单已关闭，无需再发起关单审批' })
    }
    body.resourceId = ticket.id
  } else {
    const target = await prisma.user.findFirst({
      where: {
        tenantId,
        isDeleted: false,
        OR: [{ id: body.resourceId }, { username: body.resourceId }, { email: body.resourceId.toLowerCase() }],
      },
      select: { id: true },
    })
    if (!target) throw new HTTPException(404, { message: '审批对象用户不存在' })
    body.resourceId = target.id
  }

  // 同一个对象上不允许并存两条未决审批：两条都跑起来的话，
  // 关单闸门看到任意一条 PENDING 就拦，而通过哪一条才算数没人说得清
  const existing = await prisma.approval.count({
    where: {
      tenantId,
      type: body.type,
      resourceType: body.resourceType,
      resourceId: body.resourceId,
      status: 'PENDING',
    },
  })
  if (existing > 0) {
    throw new HTTPException(409, { message: '该对象已有进行中的同类审批' })
  }

  const approval = await createApproval(
    tenantId,
    { ...body, type: body.type as ApprovalType },
    { userId: user.userId, name: user.name }
  )

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'APPROVAL_CREATE', action: '发起审批',
    resourceType: 'Approval', resourceId: approval.id, resourceName: approval.title,
    description: `${body.type} · ${body.resourceType}/${body.resourceId}`,
    severity: 'INFO',
  })

  // 通知第一步的审批人；SSE 让待办列表自己刷新
  notifyCurrentApprover(tenantId, approval.id).catch(() => {})
  eventBus.emit(tenantId, { type: 'APPROVAL_CREATED', payload: { id: approval.id } })

  return c.json({ success: true, data: approval }, 201)
})

/**
 * POST /api/approvals/:id/steps/:stepIndex/decide - 通过 / 驳回
 *
 * 权限判定全在 services/approval.ts 的 checkDecidable 里（纯函数，边界钉在测试里），
 * 这里只负责把拒绝原因翻成人话。**不要**在这里再写一份判断 —— 两处各写一份，
 * 迟早出现「接口放行、纯函数说不行」的分叉。
 */
approvalRoutes.post('/:id/steps/:stepIndex/decide', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const stepIndex = Number(c.req.param('stepIndex'))
  if (!Number.isInteger(stepIndex) || stepIndex < 1) {
    throw new HTTPException(400, { message: '步序非法' })
  }
  const body = decideSchema.parse(await c.req.json())

  const outcome = await decideStep(
    tenantId, id, stepIndex, body.decision,
    { userId: user.userId, name: user.name, role: user.role },
    body.comment
  )

  if (!outcome.ok) {
    const message = BLOCK_MESSAGE[outcome.reason ?? ''] ?? '无法决策'
    throw new HTTPException(outcome.reason === 'NOT_FOUND' ? 404 : 403, { message })
  }

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'APPROVAL_DECIDE',
    action: body.decision === 'APPROVED' ? '审批通过' : '审批驳回',
    resourceType: 'Approval', resourceId: id,
    description: `第 ${stepIndex} 步 → ${body.decision}；审批当前状态 ${outcome.result.status}`,
    // 驳回是要被追溯的动作，抬一档severity
    severity: body.decision === 'REJECTED' ? 'WARNING' : 'INFO',
  })

  // 还没走完就通知下一步的人；走完了通知申请人
  if (outcome.result.status === 'PENDING') {
    notifyCurrentApprover(tenantId, id).catch(() => {})
  }
  eventBus.emit(tenantId, {
    type: 'APPROVAL_UPDATED',
    payload: { id, status: outcome.result.status },
  })

  return c.json({ success: true, data: outcome.result })
})

/**
 * POST /api/approvals/:id/cancel - 撤回
 *
 * 只有申请人本人能撤（管理员要终止流程应该走驳回，那样会在步骤上留下决策人 ——
 * 撤回不留决策人，用它来「替别人否掉」等于抹掉审计线索）。
 */
approvalRoutes.post('/:id/cancel', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  const approval = await prisma.approval.findFirst({
    where: { id, tenantId },
    select: { id: true, status: true, requestedById: true, title: true },
  })
  if (!approval) throw new HTTPException(404, { message: '审批不存在' })
  if (approval.status !== 'PENDING') {
    throw new HTTPException(400, { message: '该审批已结束，无法撤回' })
  }
  if (approval.requestedById !== user.userId) {
    throw new HTTPException(403, { message: '只有申请人本人可以撤回' })
  }

  await prisma.$transaction([
    prisma.approvalStep.updateMany({
      where: { approvalId: id, status: 'PENDING' },
      data: { status: 'SKIPPED' },
    }),
    prisma.approval.update({
      where: { id },
      data: { status: 'CANCELLED', decidedAt: new Date() },
    }),
  ])

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'APPROVAL_CANCEL', action: '撤回审批',
    resourceType: 'Approval', resourceId: id, resourceName: approval.title,
    severity: 'INFO',
  })
  eventBus.emit(tenantId, { type: 'APPROVAL_UPDATED', payload: { id, status: 'CANCELLED' } })

  return c.json({ success: true })
})

/**
 * 通知当前步的审批人。
 *
 * 指定到人 -> 通知那个人；只配了角色 -> 通知该角色所有活跃用户。
 * fire-and-forget：通知发不出去不该让审批本身失败（与工单侧
 * triggerNotification 的用法一致）。
 */
async function notifyCurrentApprover(tenantId: string, approvalId: string) {
  const approval = await prisma.approval.findFirst({
    where: { id: approvalId, tenantId },
    include: { steps: { orderBy: { stepIndex: 'asc' } } },
  })
  if (!approval || approval.status !== 'PENDING') return
  const step = approval.steps.find((s) => s.stepIndex === approval.currentStep)
  if (!step) return

  const targets = step.approverId
    ? [step.approverId]
    : step.approverRole
      ? (
          await prisma.user.findMany({
            where: { tenantId, role: step.approverRole as never, isDeleted: false, isActive: true },
            select: { id: true },
          })
        ).map((u) => u.id)
      : []

  for (const userId of targets) {
    await prisma.notification.create({
      data: {
        tenantId,
        userId,
        // NotificationType 里没有审批专用值，而 Postgres 的枚举值加了删不掉 ——
        // 为一个站内信提醒烧一个永久枚举值不划算，复用 REMINDER 并靠
        // entityType 区分来源
        type: 'REMINDER',
        title: `待审批：${approval.title}`,
        message: `${approval.requestedByName} 发起的申请等待你在第 ${step.stepIndex} 步决策`,
        priority: 'HIGH',
        entityType: 'Approval',
        entityId: approval.id,
        actionUrl: `/approvals?id=${approval.id}`,
      },
    })
  }
}
