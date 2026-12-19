// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { z } from 'zod'
import { HTTPException } from 'hono/http-exception'
import { prisma } from '../lib/prisma'
import { pageQuery, limitQuery } from '../lib/pagination'
import { auth, type AuthUser } from '../middleware/auth'
import { writeAuditLog } from '../services/audit'
import { isManager } from '../services/roles'
import type { AppEnv } from '../types'

export const knowledgeRoutes = new Hono<AppEnv>()

knowledgeRoutes.use('*', auth())

// ========== Schemas ==========

// 与前端 app/features/knowledge-base/components/knowledge-table.tsx 列 id 同名
const SORTABLE_COLUMNS = ['title', 'category', 'status', 'helpfulCount', 'updatedAt'] as const

const listQuerySchema = z.object({
  page: pageQuery,
  limit: limitQuery(25),
  status: z.string().optional(),
  category: z.string().optional(),
  search: z.string().optional(),
  // 白名单：sortBy 直接进 Prisma orderBy，自由串会打出 500；非法值回落默认（同 routes/tickets.ts）
  sortBy: z.enum(SORTABLE_COLUMNS).catch('updatedAt'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
})

const upsertSchema = z.object({
  title: z.string().min(1).max(300),
  summary: z.string().optional(),
  content: z.string().min(1),
  status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional(),
  category: z.string().optional(),
  tags: z.array(z.string()).optional(),
  relatedAlertTypes: z.array(z.string()).optional(),
  relatedTicketCategories: z.array(z.string()).optional(),
})

/**
 * 改删门禁：作者本人或 SOC_MANAGER / OPS_ADMIN。
 * why：文章是运营知识资产，任何 L1 都能改删他人文章等于没有门禁。
 */
function assertCanEditArticle(user: AuthUser, article: { createdById: string | null }): void {
  if (article.createdById === user.userId || isManager(user.role)) return
  throw new HTTPException(403, { message: '只有文章作者或管理员可以修改' })
}

// ========== Routes ==========

/**
 * GET /api/knowledge - 知识库文章列表
 */
knowledgeRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const query = listQuerySchema.parse(c.req.query())

  const where: any = { tenantId, isDeleted: false }
  if (query.status) where.status = { in: query.status.split(',') }
  if (query.category) where.category = query.category
  if (query.search) {
    where.OR = [
      { title: { contains: query.search, mode: 'insensitive' } },
      { summary: { contains: query.search, mode: 'insensitive' } },
      { content: { contains: query.search, mode: 'insensitive' } },
    ]
  }

  const [items, total] = await Promise.all([
    prisma.knowledgeArticle.findMany({
      where,
      // 列表不返回正文，减小负载
      select: {
        id: true, title: true, summary: true, status: true, category: true,
        tags: true, viewCount: true, helpfulCount: true, notHelpfulCount: true,
        createdById: true, createdByName: true, updatedByName: true, updatedAt: true, createdAt: true,
      },
      orderBy: { [query.sortBy]: query.sortOrder },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.knowledgeArticle.count({ where }),
  ])

  return c.json({
    success: true,
    data: { items, total, page: query.page, limit: query.limit, totalPages: Math.ceil(total / query.limit) },
  })
})

/**
 * GET /api/knowledge/categories - 分类全集（表格视图的分类下拉与编辑抽屉候选）
 *
 * why：表格视图只端当前页，凑不齐分类；此前为此多拉一次 200 条全量列表。
 * 必须放在 /:id 之前，否则 "categories" 被当成文章 id。
 */
knowledgeRoutes.get('/categories', async (c) => {
  const tenantId = c.get('tenantId') as string
  const rows = await prisma.knowledgeArticle.findMany({
    where: { tenantId, isDeleted: false },
    select: { category: true },
    distinct: ['category'],
    orderBy: { category: 'asc' },
  })
  return c.json({ success: true, data: rows.map((r) => r.category) })
})

/**
 * GET /api/knowledge/:id - 文章详情（自增浏览数）
 */
knowledgeRoutes.get('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const article = await prisma.knowledgeArticle.findFirst({ where: { id, tenantId, isDeleted: false } })
  if (!article) throw new HTTPException(404, { message: '文章不存在' })

  // 浏览计数 fire-and-forget
  prisma.knowledgeArticle
    .update({ where: { id }, data: { viewCount: { increment: 1 }, lastViewedAt: new Date() } })
    .catch(() => {})

  return c.json({ success: true, data: article })
})

/**
 * POST /api/knowledge - 创建文章
 */
knowledgeRoutes.post('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = upsertSchema.parse(await c.req.json())

  const article = await prisma.knowledgeArticle.create({
    data: {
      tenantId,
      title: body.title,
      summary: body.summary,
      content: body.content,
      status: body.status || 'DRAFT',
      category: body.category || '其他',
      tags: body.tags || [],
      relatedAlertTypes: body.relatedAlertTypes || [],
      relatedTicketCategories: body.relatedTicketCategories || [],
      createdById: user.userId,
      createdByName: user.name,
      updatedById: user.userId,
      updatedByName: user.name,
    },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'KB_CREATE', action: '创建知识库文章',
    description: `创建文章: ${article.title}`,
    resourceType: 'KnowledgeArticle', resourceId: article.id, resourceName: article.title,
  })

  return c.json({ success: true, data: article }, 201)
})

/**
 * PATCH /api/knowledge/:id - 更新文章（版本号自增）
 */
knowledgeRoutes.patch('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = upsertSchema.partial().parse(await c.req.json())

  const existing = await prisma.knowledgeArticle.findFirst({ where: { id, tenantId, isDeleted: false } })
  if (!existing) throw new HTTPException(404, { message: '文章不存在' })
  assertCanEditArticle(user, existing)

  const article = await prisma.knowledgeArticle.update({
    where: { id },
    data: {
      ...body,
      updatedById: user.userId,
      updatedByName: user.name,
      version: { increment: 1 },
    },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'KB_UPDATE', action: '更新知识库文章',
    description: `更新文章: ${article.title}`,
    resourceType: 'KnowledgeArticle', resourceId: article.id, resourceName: article.title,
  })

  return c.json({ success: true, data: article })
})

/**
 * POST /api/knowledge/:id/feedback - 有用/无用反馈
 */
knowledgeRoutes.post('/:id/feedback', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')
  const { helpful } = z.object({ helpful: z.boolean() }).parse(await c.req.json())

  const existing = await prisma.knowledgeArticle.findFirst({ where: { id, tenantId, isDeleted: false } })
  if (!existing) throw new HTTPException(404, { message: '文章不存在' })

  const article = await prisma.knowledgeArticle.update({
    where: { id },
    data: helpful ? { helpfulCount: { increment: 1 } } : { notHelpfulCount: { increment: 1 } },
    select: { id: true, helpfulCount: true, notHelpfulCount: true },
  })

  return c.json({ success: true, data: article })
})

/**
 * DELETE /api/knowledge/:id - 删除文章（软删，与工单一致，误删可由 DBA 恢复）
 */
knowledgeRoutes.delete('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  const existing = await prisma.knowledgeArticle.findFirst({ where: { id, tenantId, isDeleted: false } })
  if (!existing) throw new HTTPException(404, { message: '文章不存在' })
  assertCanEditArticle(user, existing)

  await prisma.knowledgeArticle.update({ where: { id }, data: { isDeleted: true, deletedAt: new Date() } })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'KB_DELETE', action: '删除知识库文章', severity: 'WARNING',
    description: `删除文章: ${existing.title}`,
    resourceType: 'KnowledgeArticle', resourceId: id, resourceName: existing.title,
  })

  return c.json({ success: true })
})
