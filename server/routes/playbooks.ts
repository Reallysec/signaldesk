// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { z } from 'zod'
import { HTTPException } from 'hono/http-exception'
import { prisma } from '../lib/prisma'
import { pageQuery, limitQuery } from '../lib/pagination'
import { auth, requireRoles, type AuthUser } from '../middleware/auth'
import { writeAuditLog } from '../services/audit'
import type { AppEnv } from '../types'

export const playbookRoutes = new Hono<AppEnv>()

playbookRoutes.use('*', auth())

// 剧本是 SOC 的处置规程：L2 / L3 / 主管 / 管理员可写，L1 只读（照着执行），
// 报单人整个 /api/playbooks 都进不来（reporter 路径白名单）。「使用」计数谁都能记。
const PLAYBOOK_WRITE_ROLES = ['L2_ANALYST', 'L3_EXPERT', 'SOC_MANAGER', 'OPS_ADMIN'] as const
const writeOnly = requireRoles(...PLAYBOOK_WRITE_ROLES)

// ========== Schemas ==========

// 与前端 app/features/playbooks/playbooks-panel.tsx 列 id 同名
const SORTABLE_COLUMNS = ['title', 'status', 'estimatedDuration', 'usageCount', 'updatedAt'] as const

const listQuerySchema = z.object({
  page: pageQuery,
  limit: limitQuery(25),
  status: z.string().optional(),
  search: z.string().optional(),
  // 白名单：sortBy 直接进 Prisma orderBy，自由串会打出 500；非法值回落默认（同 routes/tickets.ts）
  sortBy: z.enum(SORTABLE_COLUMNS).catch('updatedAt'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
})

// 处置步骤
const stepSchema = z.object({
  order: z.number(),
  title: z.string().min(1),
  description: z.string().optional(),
  expectedDuration: z.number().optional(), // 分钟
  isOptional: z.boolean().optional(),
  checklistItems: z.array(z.string()).optional(),
})

const upsertSchema = z.object({
  title: z.string().min(1).max(300),
  description: z.string().optional(),
  status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional(),
  steps: z.array(stepSchema).optional(),
  alertTypes: z.array(z.string()).optional(),
  ticketCategories: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  estimatedDuration: z.number().optional(),
})

// ========== Routes ==========

/**
 * GET /api/playbooks - 处置剧本列表
 */
playbookRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const query = listQuerySchema.parse(c.req.query())

  const where: any = { tenantId }
  if (query.status) where.status = { in: query.status.split(',') }
  if (query.search) {
    where.OR = [
      { title: { contains: query.search, mode: 'insensitive' } },
      { description: { contains: query.search, mode: 'insensitive' } },
    ]
  }

  const [items, total] = await Promise.all([
    prisma.playbook.findMany({
      where,
      orderBy: { [query.sortBy]: query.sortOrder },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.playbook.count({ where }),
  ])

  return c.json({
    success: true,
    data: { items, total, page: query.page, limit: query.limit, totalPages: Math.ceil(total / query.limit) },
  })
})

/**
 * GET /api/playbooks/:id - 剧本详情
 */
playbookRoutes.get('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const playbook = await prisma.playbook.findFirst({ where: { id, tenantId } })
  if (!playbook) throw new HTTPException(404, { message: '剧本不存在' })

  return c.json({ success: true, data: playbook })
})

/**
 * POST /api/playbooks - 创建剧本
 */
playbookRoutes.post('/', writeOnly, async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = upsertSchema.parse(await c.req.json())

  const playbook = await prisma.playbook.create({
    data: {
      tenantId,
      title: body.title,
      description: body.description,
      status: body.status || 'DRAFT',
      steps: (body.steps || []) as any,
      alertTypes: body.alertTypes || [],
      ticketCategories: body.ticketCategories || [],
      tags: body.tags || [],
      estimatedDuration: body.estimatedDuration || 0,
      createdById: user.userId,
      createdByName: user.name,
    },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'PLAYBOOK_CREATE', action: '创建处置剧本',
    description: `创建剧本: ${playbook.title}`,
    resourceType: 'Playbook', resourceId: playbook.id, resourceName: playbook.title,
  })

  return c.json({ success: true, data: playbook }, 201)
})

/**
 * PATCH /api/playbooks/:id - 更新剧本
 */
playbookRoutes.patch('/:id', writeOnly, async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = upsertSchema.partial().parse(await c.req.json())

  const existing = await prisma.playbook.findFirst({ where: { id, tenantId } })
  if (!existing) throw new HTTPException(404, { message: '剧本不存在' })

  const playbook = await prisma.playbook.update({
    where: { id },
    data: {
      ...body,
      steps: body.steps !== undefined ? (body.steps as any) : undefined,
      version: { increment: 1 },
    },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'PLAYBOOK_UPDATE', action: '更新处置剧本',
    description: `更新剧本: ${playbook.title}`,
    resourceType: 'Playbook', resourceId: playbook.id, resourceName: playbook.title,
  })

  return c.json({ success: true, data: playbook })
})

/**
 * POST /api/playbooks/:id/use - 标记一次使用（用量统计）
 */
playbookRoutes.post('/:id/use', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const existing = await prisma.playbook.findFirst({ where: { id, tenantId } })
  if (!existing) throw new HTTPException(404, { message: '剧本不存在' })

  await prisma.playbook.update({
    where: { id },
    data: { usageCount: { increment: 1 }, lastUsedAt: new Date() },
  })

  return c.json({ success: true })
})

/**
 * DELETE /api/playbooks/:id - 删除剧本
 */
playbookRoutes.delete('/:id', writeOnly, async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  const existing = await prisma.playbook.findFirst({ where: { id, tenantId } })
  if (!existing) throw new HTTPException(404, { message: '剧本不存在' })

  await prisma.playbook.delete({ where: { id } })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'PLAYBOOK_DELETE', action: '删除处置剧本', severity: 'WARNING',
    description: `删除剧本: ${existing.title}`,
    resourceType: 'Playbook', resourceId: id, resourceName: existing.title,
  })

  return c.json({ success: true })
})
