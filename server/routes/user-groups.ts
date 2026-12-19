// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 用户组管理 —— 组级配置的增删改查 + 成员进出。
 *
 * 门禁：auth() + requireRoles(SOC_MANAGER|OPS_ADMIN)（用户组是社区版能力，不挂商业门禁）
 * 与 configs.ts 同级：配组长、组级 WIP 上限属于运营配置，主管就该能改。
 *
 * 成员关系写在 User.assignmentGroups（唯一真源），见 services/user-group.ts 的说明。
 */

import { Hono } from 'hono'
import { z } from 'zod'
import { HTTPException } from 'hono/http-exception'

import { prisma } from '../lib/prisma'
import { auth, requireRoles, type AuthUser } from '../middleware/auth'
import { writeAuditLog } from '../services/audit'
import { countOpenTicketsByGroup, listGroupMembers } from '../services/user-group'
import type { AppEnv } from '../types'

export const userGroupRoutes = new Hono<AppEnv>()

userGroupRoutes.use('*', auth())
userGroupRoutes.use('*', requireRoles('SOC_MANAGER', 'OPS_ADMIN'))

// ========== Schemas ==========

// 组名会进 User.assignmentGroups / Ticket.assignmentGroup / 规则的 targetGroup，
// 限制成 slug 形式，避免空格与大小写差异导致「看起来同一个组、匹配不上」。
const groupNameSchema = z
  .string()
  .min(2)
  .max(50)
  .regex(/^[a-z0-9][a-z0-9-_]*$/, '组名只能用小写字母、数字、- 和 _')

const baseSchema = z.object({
  description: z.string().max(500).optional(),
  type: z.enum(['ASSIGNMENT', 'FUNCTIONAL', 'CUSTOM']).optional(),
  managerId: z.string().nullable().optional(),
  skills: z.array(z.string()).optional(),
  responsibleCustomers: z.array(z.string()).optional(),
  // 0 = 不限。上限同 users.ts 的 maxWip：挡住能过 zod 却撑爆 int4 的值。
  maxWip: z.number().int().min(0).max(100000).optional(),
  availableForAssignment: z.boolean().optional(),
  isActive: z.boolean().optional(),
  permissions: z.array(z.string()).optional(),
})

const createSchema = baseSchema.extend({ name: groupNameSchema })
const updateSchema = baseSchema // 组名不可改：改名会让所有历史工单的 assignmentGroup 变成孤儿

const membersSchema = z.object({
  add: z.array(z.string()).optional(),
  remove: z.array(z.string()).optional(),
})

const selectFields = {
  id: true,
  name: true,
  description: true,
  type: true,
  managerId: true,
  skills: true,
  responsibleCustomers: true,
  maxWip: true,
  availableForAssignment: true,
  isActive: true,
  permissions: true,
  createdAt: true,
} as const

async function loadOwn(tenantId: string, id: string) {
  const record = await prisma.userGroup.findFirst({
    where: { id, tenantId, isDeleted: false },
    select: selectFields,
  })
  if (!record) throw new HTTPException(404, { message: '用户组不存在' })
  return record
}

/** 组长必须是本租户的在职用户 —— 否则组长字段会指向别租户的人 */
async function assertManagerInTenant(tenantId: string, managerId: string | null | undefined) {
  if (!managerId) return
  const found = await prisma.user.findFirst({
    where: { id: managerId, tenantId, isDeleted: false },
    select: { id: true },
  })
  if (!found) throw new HTTPException(400, { message: '组长必须是本租户的用户' })
}

// ========== Routes ==========

/**
 * GET /api/user-groups - 组列表
 *
 * 顺带回：成员数、组级在手量（实时统计，不落列）。
 * 一次 groupBy + 一次成员统计，组数量级下不会 N+1。
 */
userGroupRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const groups = await prisma.userGroup.findMany({
    where: { tenantId, isDeleted: false },
    select: selectFields,
    orderBy: { name: 'asc' },
  })

  const names = groups.map((g) => g.name)
  const wip = await countOpenTicketsByGroup(tenantId, names)

  // 成员数：一次把本租户带分组的用户拉出来在内存里数，避免每组一次查询
  const users = await prisma.user.findMany({
    where: { tenantId, isDeleted: false, assignmentGroups: { isEmpty: false } },
    select: { assignmentGroups: true },
  })
  const memberCount = new Map<string, number>()
  for (const u of users) {
    for (const g of u.assignmentGroups) memberCount.set(g, (memberCount.get(g) ?? 0) + 1)
  }

  return c.json({
    success: true,
    data: groups.map((g) => ({
      ...g,
      memberCount: memberCount.get(g.name) ?? 0,
      currentWip: wip.get(g.name) ?? 0,
    })),
  })
})

/** GET /api/user-groups/:id - 单组详情（含成员） */
userGroupRoutes.get('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const group = await loadOwn(tenantId, c.req.param('id'))
  const members = await listGroupMembers(tenantId, group.name)
  const wip = await countOpenTicketsByGroup(tenantId, [group.name])
  return c.json({
    success: true,
    data: { ...group, members, memberCount: members.length, currentWip: wip.get(group.name) ?? 0 },
  })
})

/** POST /api/user-groups - 新建 */
userGroupRoutes.post('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = createSchema.parse(await c.req.json())
  await assertManagerInTenant(tenantId, body.managerId)

  const exists = await prisma.userGroup.findFirst({
    where: { tenantId, name: body.name },
    select: { id: true, isDeleted: true },
  })
  if (exists) {
    // 同名唯一索引是 (tenantId, name)，软删的行也占着名字 —— 直接复活它，
    // 否则「删了再建同名组」会撞唯一约束报 500。
    if (exists.isDeleted) {
      const revived = await prisma.userGroup.update({
        where: { id: exists.id },
        data: { ...body, isDeleted: false, deletedAt: null, isActive: true },
        select: selectFields,
      })
      return c.json({ success: true, data: revived }, 201)
    }
    throw new HTTPException(409, { message: '同名用户组已存在' })
  }

  const item = await prisma.userGroup.create({
    data: { tenantId, ...body },
    select: selectFields,
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_CREATE', action: '创建用户组',
    resourceType: 'UserGroup', resourceId: item.id, resourceName: item.name,
  })

  return c.json({ success: true, data: item }, 201)
})

/** PATCH /api/user-groups/:id - 改组级配置（组名不可改） */
userGroupRoutes.patch('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = updateSchema.parse(await c.req.json())
  const existing = await loadOwn(tenantId, id)
  await assertManagerInTenant(tenantId, body.managerId)

  const item = await prisma.userGroup.update({
    where: { id },
    data: body,
    select: selectFields,
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_UPDATE', action: '更新用户组',
    description:
      body.maxWip !== undefined ? `组级 WIP 上限: ${existing.maxWip} → ${body.maxWip}` : undefined,
    resourceType: 'UserGroup', resourceId: id, resourceName: existing.name,
  })

  return c.json({ success: true, data: item })
})

/**
 * PATCH /api/user-groups/:id/members - 成员进出
 *
 * 写的是 User.assignmentGroups —— 组的成员关系只有这一处真源。
 */
userGroupRoutes.patch('/:id/members', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const group = await loadOwn(tenantId, c.req.param('id'))
  const body = membersSchema.parse(await c.req.json())

  const addIds = body.add ?? []
  const removeIds = body.remove ?? []

  // 只动本租户的用户 —— 传进来的 id 是客户端给的，不能直接拿去 update
  const targets = await prisma.user.findMany({
    where: { tenantId, isDeleted: false, id: { in: [...addIds, ...removeIds] } },
    select: { id: true, assignmentGroups: true, primaryGroup: true },
  })

  const ops = targets.map((u) => {
    const shouldAdd = addIds.includes(u.id)
    const next = shouldAdd
      ? Array.from(new Set([...u.assignmentGroups, group.name]))
      : u.assignmentGroups.filter((g) => g !== group.name)
    return prisma.user.update({
      where: { id: u.id },
      data: {
        assignmentGroups: next,
        // 移出时顺手清掉指向本组的 primaryGroup，避免留下指向「已不在的组」的字段
        ...(!shouldAdd && u.primaryGroup === group.name ? { primaryGroup: null } : {}),
      },
    })
  })
  await prisma.$transaction(ops)

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_UPDATE', action: '调整用户组成员',
    description: `加入 ${addIds.length} 人，移出 ${removeIds.length} 人`,
    resourceType: 'UserGroup', resourceId: group.id, resourceName: group.name,
  })

  const members = await listGroupMembers(tenantId, group.name)
  return c.json({ success: true, data: { members, memberCount: members.length } })
})

/**
 * DELETE /api/user-groups/:id - 软删除
 *
 * 不动 User.assignmentGroups：历史工单的 assignmentGroup 还指着这个名字，
 * 静默清空成员关系会让「这张工单当时属于哪个组」的信息消失。删除后组不再参与
 * 派工（getGroupConfig 只查 isDeleted=false，但组名已无配置 → 按无约束处理），
 * 因此若要真正停止派工，请改用「停用」。
 */
userGroupRoutes.delete('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const existing = await loadOwn(tenantId, id)

  const inUse = await prisma.assignmentRule.count({
    where: { tenantId, isDeleted: false, targetGroup: existing.name },
  })
  if (inUse > 0) {
    throw new HTTPException(409, {
      message: `仍有 ${inUse} 条派工规则指向该组，请先改派工规则再删除`,
    })
  }

  await prisma.userGroup.update({
    where: { id },
    data: { isDeleted: true, deletedAt: new Date(), isActive: false },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_DELETE', action: '删除用户组',
    severity: 'WARNING',
    resourceType: 'UserGroup', resourceId: id, resourceName: existing.name,
  })

  return c.json({ success: true })
})
