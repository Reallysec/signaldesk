// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { z } from 'zod'
import { partialWithoutDefaults } from '../lib/zod-update'
import { HTTPException } from 'hono/http-exception'
import { prisma } from '../lib/prisma'
import { pageQuery, limitQuery, toSkipTake } from '../lib/pagination'
import { generateEntityNumber } from '../lib/ticket-number'
import { auth, type AuthUser, requireRoles } from '../middleware/auth'
import { writeAuditLog } from '../services/audit'
import {
  PROBLEM_STATUSES,
  CHANGE_STATUSES,
  CHANGE_TYPES,
  CHANGE_RISKS,
  canTransitionProblem,
  isProblemTerminal,
  canTransitionChange,
  checkProblemStatusPayload,
  checkChangeGate,
  isEnteringExecution,
  isChangeTerminal,
  getChangeApprovalStatus,
  assertChangeApproval,
  listTicketsForProblem,
  CHANGE_GATE_MESSAGE,
} from '../services/itsm'
import type { AppEnv } from '../types'
import { assertAssetsInTenant, assertTicketsInTenant } from '../services/tenant-guard'

export const itsmRoutes = new Hono<AppEnv>()

itsmRoutes.use('*', auth())
/*
 * 问题与变更是内部流程，不对报单人开放（全局 reporter-guard 里也没放这个前缀）。
 * 写操作要 L3 及以上：问题的根因判定与变更的实施计划都不是 L1 的职责范围。
 * 不挂 requireFeature —— 与 5-2 同一判断（FEATURES 里没有对应键，
 * 新增键必须同步改 license server 的 set-tiers，本仓库改不到那一侧）。
 */
const WRITE_ROLES = ['L3_EXPERT', 'SOC_MANAGER', 'OPS_ADMIN'] as const

// ========== Schemas ==========

// 与前端 app/features/itsm/components/itsm-table.tsx 列 id 对应；问题与变更共用一份，
// 不属于本表的列（问题没有 risk / type，变更没有 priority）回落默认序
const SORTABLE_COLUMNS = ['title', 'status', 'priority', 'risk', 'type', 'createdAt'] as const
const PROBLEM_SORTABLE = new Set<string>(['title', 'status', 'priority', 'createdAt'])
const CHANGE_SORTABLE = new Set<string>(['title', 'status', 'risk', 'type', 'createdAt'])

const listQuerySchema = z.object({
  page: pageQuery,
  limit: limitQuery(25),
  status: z.string().optional(),
  search: z.string().optional(),
  // 白名单：sortBy 直接进 Prisma orderBy，自由串会打出 500；非法值回落默认（同 routes/tickets.ts）
  sortBy: z.enum(SORTABLE_COLUMNS).optional().catch(undefined),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
})

const idArray = z.array(z.string()).max(200)

const problemCreateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(20000),
  priority: z.enum(['P1', 'P2', 'P3', 'P4']).default('P3'),
  rootCause: z.string().max(20000).nullable().optional(),
  workaround: z.string().max(20000).nullable().optional(),
  assigneeId: z.string().nullable().optional(),
  assigneeName: z.string().max(120).nullable().optional(),
  ticketIds: idArray.optional(),
  assetIds: idArray.optional(),
})

// partial() 不会摘掉 default()：带默认值的字段在 PATCH 里缺省时会被填回默认值，
// 任何一次局部更新都把 priority / type / risk 悄悄重置。更新 schema 要把默认值去掉。
const problemUpdateSchema = partialWithoutDefaults(problemCreateSchema)

const problemStatusSchema = z.object({
  status: z.enum(PROBLEM_STATUSES),
  rootCause: z.string().max(20000).nullable().optional(),
})

const changeCreateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(20000),
  type: z.enum(CHANGE_TYPES).default('NORMAL'),
  risk: z.enum(CHANGE_RISKS).default('MEDIUM'),
  implementationPlan: z.string().max(20000).nullable().optional(),
  rollbackPlan: z.string().max(20000).nullable().optional(),
  plannedStart: z.coerce.date().nullable().optional(),
  plannedEnd: z.coerce.date().nullable().optional(),
  approvalId: z.string().nullable().optional(),
  problemId: z.string().nullable().optional(),
  assigneeId: z.string().nullable().optional(),
  assigneeName: z.string().max(120).nullable().optional(),
  ticketIds: idArray.optional(),
  assetIds: idArray.optional(),
})

const changeUpdateSchema = partialWithoutDefaults(changeCreateSchema)

const changeStatusSchema = z.object({
  status: z.enum(CHANGE_STATUSES),
  outcome: z.string().max(20000).nullable().optional(),
})

/** 关联 id 的跨租户校验：工单与资产各有各的防线，一起过 */
async function assertRelationsInTenant(
  tenantId: string,
  body: { ticketIds?: string[]; assetIds?: string[] }
) {
  if (body.ticketIds?.length) {
    await assertTicketsInTenant(body.ticketIds, tenantId).catch(() => {
      throw new HTTPException(400, { message: '存在不属于当前租户的工单' })
    })
  }
  if (body.assetIds?.length) {
    await assertAssetsInTenant(body.assetIds, tenantId).catch(() => {
      throw new HTTPException(400, { message: '存在不属于当前租户的资产' })
    })
  }
}

// ========== 问题 ==========

itsmRoutes.get('/problems', async (c) => {
  const tenantId = c.get('tenantId') as string
  const query = listQuerySchema.parse(c.req.query())
  const { skip, take } = toSkipTake(query.page, query.limit)

  const where: Record<string, unknown> = { tenantId }
  if (query.status) where.status = { in: query.status.split(',') }
  if (query.search) {
    where.OR = [
      { title: { contains: query.search, mode: 'insensitive' } },
      { problemNumber: { contains: query.search, mode: 'insensitive' } },
      { rootCause: { contains: query.search, mode: 'insensitive' } },
    ]
  }

  const [items, total] = await Promise.all([
    prisma.problem.findMany({
      where,
      orderBy:
        query.sortBy && PROBLEM_SORTABLE.has(query.sortBy)
          ? { [query.sortBy]: query.sortOrder }
          : { createdAt: 'desc' },
      skip,
      take,
    }),
    prisma.problem.count({ where }),
  ])

  return c.json({
    success: true,
    data: { items, total, page: query.page, limit: query.limit, totalPages: Math.ceil(total / query.limit) },
  })
})

itsmRoutes.get('/problems/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const problem = await prisma.problem.findFirst({
    where: { id: c.req.param('id'), tenantId },
    include: { changes: { select: { id: true, changeNumber: true, title: true, status: true } } },
  })
  if (!problem) throw new HTTPException(404, { message: '问题不存在' })

  // 关联工单单独查：Problem.ticketIds 是裸 id 数组，没有 Prisma 关系可 include
  const tickets = await listTicketsForProblem(tenantId, problem.ticketIds)
  return c.json({ success: true, data: { ...problem, tickets } })
})

itsmRoutes.post('/problems', requireRoles(...WRITE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = problemCreateSchema.parse(await c.req.json())
  await assertRelationsInTenant(tenantId, body)

  const problem = await prisma.problem.create({
    data: {
      ...body,
      tenantId,
      problemNumber: await generateEntityNumber(tenantId, 'PRB'),
      ticketIds: body.ticketIds ? [...new Set(body.ticketIds)] : [],
      assetIds: body.assetIds ? [...new Set(body.assetIds)] : [],
      createdById: user.userId,
      createdByName: user.name,
    },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'PROBLEM_CREATE', action: '创建问题',
    resourceType: 'Problem', resourceId: problem.id, resourceName: problem.problemNumber,
    severity: 'INFO',
  })

  return c.json({ success: true, data: problem }, 201)
})

itsmRoutes.patch('/problems/:id', requireRoles(...WRITE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = problemUpdateSchema.parse(await c.req.json())
  await assertRelationsInTenant(tenantId, body)

  const existing = await prisma.problem.findFirst({ where: { id, tenantId }, select: { id: true, status: true } })
  if (!existing) throw new HTTPException(404, { message: '问题不存在' })
  if (isProblemTerminal(existing.status)) {
    throw new HTTPException(400, { message: '已关闭的问题不能再修改' })
  }

  const problem = await prisma.problem.update({
    where: { id },
    data: {
      ...body,
      ...(body.ticketIds ? { ticketIds: [...new Set(body.ticketIds)] } : {}),
      ...(body.assetIds ? { assetIds: [...new Set(body.assetIds)] } : {}),
    },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'PROBLEM_UPDATE', action: '更新问题',
    resourceType: 'Problem', resourceId: id, resourceName: problem.problemNumber,
    severity: 'INFO',
  })

  return c.json({ success: true, data: problem })
})

/**
 * PATCH /api/itsm/problems/:id/status
 *
 * 状态机与闸门都在 services/itsm.ts 的纯函数里，这里只翻错误 ——
 * 在路由里再写一份判断，迟早出现「接口放行、纯函数说不行」的分叉。
 */
itsmRoutes.patch('/problems/:id/status', requireRoles(...WRITE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = problemStatusSchema.parse(await c.req.json())

  const existing = await prisma.problem.findFirst({ where: { id, tenantId } })
  if (!existing) throw new HTTPException(404, { message: '问题不存在' })

  if (!canTransitionProblem(existing.status, body.status)) {
    throw new HTTPException(400, {
      message: `不允许从 ${existing.status} 转换到 ${body.status}`,
    })
  }

  const rootCause = body.rootCause ?? existing.rootCause
  const payloadError = checkProblemStatusPayload(body.status, { rootCause })
  if (payloadError) throw new HTTPException(400, { message: payloadError })

  const problem = await prisma.problem.update({
    where: { id },
    data: {
      status: body.status,
      ...(body.rootCause !== undefined ? { rootCause: body.rootCause } : {}),
      // 只在**首次**进 RESOLVED 时记时刻；重开再解决会覆盖成新的，
      // 语义是「最近一次解决」，与 Ticket.resolvedAt 一致
      resolvedAt: body.status === 'RESOLVED' ? new Date() : existing.resolvedAt,
    },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'PROBLEM_STATUS', action: '问题状态变更',
    resourceType: 'Problem', resourceId: id, resourceName: problem.problemNumber,
    description: `${existing.status} → ${body.status}`,
    severity: 'INFO',
  })

  return c.json({ success: true, data: problem })
})

// ========== 变更 ==========

itsmRoutes.get('/changes', async (c) => {
  const tenantId = c.get('tenantId') as string
  const query = listQuerySchema.parse(c.req.query())
  const { skip, take } = toSkipTake(query.page, query.limit)

  const where: Record<string, unknown> = { tenantId }
  if (query.status) where.status = { in: query.status.split(',') }
  if (query.search) {
    where.OR = [
      { title: { contains: query.search, mode: 'insensitive' } },
      { changeNumber: { contains: query.search, mode: 'insensitive' } },
    ]
  }

  const [items, total] = await Promise.all([
    prisma.changeRequest.findMany({
      where,
      // 默认按计划开始时间排：变更列表最常回答的问题是「接下来要上什么」
      orderBy:
        query.sortBy && CHANGE_SORTABLE.has(query.sortBy)
          ? { [query.sortBy]: query.sortOrder }
          : [{ plannedStart: 'desc' }, { createdAt: 'desc' }],
      skip,
      take,
    }),
    prisma.changeRequest.count({ where }),
  ])

  return c.json({
    success: true,
    data: { items, total, page: query.page, limit: query.limit, totalPages: Math.ceil(total / query.limit) },
  })
})

itsmRoutes.get('/changes/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const change = await prisma.changeRequest.findFirst({
    where: { id: c.req.param('id'), tenantId },
    include: { problem: { select: { id: true, problemNumber: true, title: true, status: true } } },
  })
  if (!change) throw new HTTPException(404, { message: '变更不存在' })

  // 审批状态现查 —— 这张表刻意不存副本（见 services/itsm.ts）
  const approvalStatus = await getChangeApprovalStatus(tenantId, change.approvalId)
  return c.json({ success: true, data: { ...change, approvalStatus } })
})

itsmRoutes.post('/changes', requireRoles(...WRITE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = changeCreateSchema.parse(await c.req.json())
  await assertRelationsInTenant(tenantId, body)

  if (body.problemId) {
    const p = await prisma.problem.count({ where: { id: body.problemId, tenantId } })
    if (p === 0) throw new HTTPException(400, { message: '关联的问题不存在' })
  }
  // 授权审批的 resourceId 必须指回变更本身，而变更此刻还没有 id：先建变更再挂审批
  if (body.approvalId) {
    throw new HTTPException(400, { message: '请先创建变更，再关联授权审批' })
  }

  const change = await prisma.changeRequest.create({
    data: {
      ...body,
      tenantId,
      changeNumber: await generateEntityNumber(tenantId, 'CHG'),
      ticketIds: body.ticketIds ? [...new Set(body.ticketIds)] : [],
      assetIds: body.assetIds ? [...new Set(body.assetIds)] : [],
      createdById: user.userId,
      createdByName: user.name,
    },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CHANGE_CREATE', action: '创建变更',
    resourceType: 'ChangeRequest', resourceId: change.id, resourceName: change.changeNumber,
    severity: 'INFO',
  })

  return c.json({ success: true, data: change }, 201)
})

itsmRoutes.patch('/changes/:id', requireRoles(...WRITE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = changeUpdateSchema.parse(await c.req.json())
  await assertRelationsInTenant(tenantId, body)

  const existing = await prisma.changeRequest.findFirst({ where: { id, tenantId }, select: { id: true, status: true, type: true } })
  if (!existing) throw new HTTPException(404, { message: '变更不存在' })
  // 终态的变更是历史记录，不该还能改计划与时间窗 —— 那会让复盘看到的是改过的版本
  if (isChangeTerminal(existing.status)) {
    throw new HTTPException(400, { message: '已结束的变更不能再修改' })
  }
  // type 决定要不要过审批闸门（STANDARD 豁免），送审后再改就是绕闸门
  if (body.type !== undefined && body.type !== existing.type && existing.status !== 'DRAFT') {
    throw new HTTPException(400, { message: '变更送审后不能再修改类型' })
  }
  if (body.approvalId) await assertChangeApproval(tenantId, existing.id, body.approvalId)

  const change = await prisma.changeRequest.update({
    where: { id },
    data: {
      ...body,
      ...(body.ticketIds ? { ticketIds: [...new Set(body.ticketIds)] } : {}),
      ...(body.assetIds ? { assetIds: [...new Set(body.assetIds)] } : {}),
    },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CHANGE_UPDATE', action: '更新变更',
    resourceType: 'ChangeRequest', resourceId: id, resourceName: change.changeNumber,
    severity: 'INFO',
  })

  return c.json({ success: true, data: change })
})

/**
 * PATCH /api/itsm/changes/:id/status
 *
 * 三道闸门（送审要有实施与回退计划、实施前审批必须已通过、失败/回退必须写结果）
 * 全在 services/itsm.ts 的 checkChangeGate 里。审批状态现查 Approval，
 * 不看这张表上的任何副本 —— 那正是「两边说不一样」的经典来源。
 */
itsmRoutes.patch('/changes/:id/status', requireRoles(...WRITE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = changeStatusSchema.parse(await c.req.json())

  const existing = await prisma.changeRequest.findFirst({ where: { id, tenantId } })
  if (!existing) throw new HTTPException(404, { message: '变更不存在' })

  if (!canTransitionChange(existing.status, body.status)) {
    throw new HTTPException(400, {
      message: `不允许从 ${existing.status} 转换到 ${body.status}`,
    })
  }

  const approvalStatus = await getChangeApprovalStatus(tenantId, existing.approvalId)
  const gate = checkChangeGate(existing, body.status, {
    approvalStatus,
    outcome: body.outcome ?? existing.outcome,
  })
  if (gate) throw new HTTPException(400, { message: CHANGE_GATE_MESSAGE[gate] ?? '不允许该操作' })

  const now = new Date()
  const change = await prisma.changeRequest.update({
    where: { id },
    data: {
      status: body.status,
      ...(body.outcome !== undefined ? { outcome: body.outcome } : {}),
      ...(isEnteringExecution(existing.status, body.status) ? { actualStart: now } : {}),
      ...(isChangeTerminal(body.status) ? { actualEnd: now } : {}),
    },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CHANGE_STATUS', action: '变更状态流转',
    resourceType: 'ChangeRequest', resourceId: id, resourceName: change.changeNumber,
    description: `${existing.status} → ${body.status}`,
    // 失败与回退是要被追溯的事件，抬一档
    severity: body.status === 'FAILED' || body.status === 'ROLLED_BACK' ? 'WARNING' : 'INFO',
  })

  return c.json({ success: true, data: change })
})
