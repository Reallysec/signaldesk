// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { z } from 'zod'
import { partialWithoutDefaults } from '../lib/zod-update'
import { HTTPException } from 'hono/http-exception'
import { prisma } from '../lib/prisma'
import { auth, requireRoles, type AuthUser } from '../middleware/auth'
import { isReporter } from '../services/portal'
import type { AppEnv } from '../types'

export const templateRoutes = new Hono<AppEnv>()

templateRoutes.use('*', auth())

// 模板默认值：建单时一键填充的字段
const defaultValuesSchema = z.object({
  title: z.string().optional(),
  description: z.string().optional(),
  priority: z.enum(['P1', 'P2', 'P3', 'P4']).optional(),
  source: z.enum(['SIEM', 'API', 'MANUAL', 'CUSTOMER']).optional(),
  category: z.string().optional(),
  tags: z.array(z.string()).optional(),
})

const createSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  category: z.string().default('OTHER'),
  defaultValues: defaultValuesSchema.default({}),
  // 服务目录（5-5）：默认不对客户露出 —— 加字段那天所有租户的门户目录都是空的，
  // 由运营显式挑，而不是把内部模板一次性全曝光给客户
  catalogVisible: z.boolean().default(false),
  catalogOrder: z.number().int().min(0).max(9999).default(0),
  icon: z.string().trim().max(40).nullable().optional(),
})

const updateSchema = partialWithoutDefaults(createSchema).extend({
  isActive: z.boolean().optional(),
})

// 模板是全租户共享的运营资产：建 / 改 / 停都收到管理角色，L1 与报单人只读
const TEMPLATE_WRITE_ROLES = ['SOC_MANAGER', 'OPS_ADMIN'] as const

const listQuerySchema = z.object({
  /** 'true' → 只返回服务目录里对客户露出的项 */
  catalog: z.string().optional(),
})

/**
 * GET /api/templates - 当前租户的可用工单模板
 */
templateRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const query = listQuerySchema.parse(c.req.query())

  /*
   * 报单人**只能**看到目录项，忽略他传的 catalog 参数。
   * why 不信任参数：内部模板的名字与默认值会泄露内部流程（分组名、优先级策略、
   * 内部分类体系），而门户的整个价值就是只让客户看到该看的那几项。
   */
  const catalogOnly = isReporter(user) || query.catalog === 'true'

  const items = await prisma.ticketTemplate.findMany({
    where: {
      tenantId,
      isActive: true,
      ...(catalogOnly ? { catalogVisible: true } : {}),
    },
    // 目录按运营排定的顺序，内部模板按用得多的排前面
    orderBy: catalogOnly
      ? [{ catalogOrder: 'asc' }, { name: 'asc' }]
      : [{ usageCount: 'desc' }],
    select: {
      id: true, name: true, description: true, category: true,
      defaultValues: true, usageCount: true,
      catalogVisible: true, catalogOrder: true, icon: true,
    },
  })

  return c.json({ success: true, data: { items } })
})

/**
 * POST /api/templates - 创建模板（建单弹窗"另存为模板"）
 */
templateRoutes.post('/', requireRoles(...TEMPLATE_WRITE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = createSchema.parse(await c.req.json())

  const template = await prisma.ticketTemplate.create({
    data: {
      tenantId,
      name: body.name,
      description: body.description,
      category: body.category,
      defaultValues: body.defaultValues as any,
      catalogVisible: body.catalogVisible,
      catalogOrder: body.catalogOrder,
      icon: body.icon ?? null,
      createdById: user.userId,
      createdByName: user.name,
    },
  })

  return c.json({ success: true, data: template }, 201)
})

/**
 * PATCH /api/templates/:id - 更新模板（服务目录的露出 / 排序 / 图标也从这里配）
 */
templateRoutes.patch('/:id', requireRoles(...TEMPLATE_WRITE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')
  const body = updateSchema.parse(await c.req.json())

  const existing = await prisma.ticketTemplate.findFirst({ where: { id, tenantId }, select: { id: true } })
  if (!existing) throw new HTTPException(404, { message: '模板不存在' })

  const template = await prisma.ticketTemplate.update({
    where: { id },
    data: { ...body, defaultValues: body.defaultValues as any },
  })

  return c.json({ success: true, data: template })
})

/**
 * POST /api/templates/:id/use - 计一次使用（用量统计，用于排序）
 */
templateRoutes.post('/:id/use', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  // 报单人只能计目录项：否则这条路由就是内部模板 id 的存在性 oracle
  const existing = await prisma.ticketTemplate.findFirst({
    where: { id, tenantId, ...(isReporter(user) ? { catalogVisible: true, isActive: true } : {}) },
  })
  if (!existing) throw new HTTPException(404, { message: '模板不存在' })

  await prisma.ticketTemplate.update({
    where: { id },
    data: { usageCount: { increment: 1 } },
  })

  return c.json({ success: true })
})

/**
 * DELETE /api/templates/:id - 删除模板（软删：置为不可用）
 */
templateRoutes.delete('/:id', requireRoles(...TEMPLATE_WRITE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const existing = await prisma.ticketTemplate.findFirst({ where: { id, tenantId } })
  if (!existing) throw new HTTPException(404, { message: '模板不存在' })

  await prisma.ticketTemplate.update({ where: { id }, data: { isActive: false } })

  return c.json({ success: true })
})
