// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { z } from 'zod'
import { prisma } from '../lib/prisma'
import { pageQuery, limitQuery } from '../lib/pagination'
import { auth, type AuthUser } from '../middleware/auth'
import type { AppEnv } from '../types'

export const notificationRoutes = new Hono<AppEnv>()

/** 通知列表比其它列表更短：默认 20，最多 50。非法页码钳制，避免 parseInt('abc') 变成 NaN 打出 500。 */
export const notificationListQuery = z.object({
  page: pageQuery,
  limit: limitQuery(20, 50),
  unreadOnly: z.string().optional(),
})

// ========== 获取通知列表（分页） ==========

notificationRoutes.get('/', auth(), async (c) => {
  const user = c.get('user') as AuthUser
  const { page, limit, unreadOnly } = notificationListQuery.parse(c.req.query())
  const skip = (page - 1) * limit

  const where: any = {
    tenantId: user.tenantId,
    userId: user.userId,
    isArchived: false,
  }

  if (unreadOnly === 'true') {
    where.isRead = false
  }

  const [items, total] = await Promise.all([
    prisma.notification.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
    }),
    prisma.notification.count({ where }),
  ])

  return c.json({
    success: true,
    data: {
      items,
      total,
      page,
      totalPages: Math.ceil(total / limit),
    },
  })
})

// ========== 未读数量 ==========

notificationRoutes.get('/unread-count', auth(), async (c) => {
  const user = c.get('user') as AuthUser

  const count = await prisma.notification.count({
    where: {
      tenantId: user.tenantId,
      userId: user.userId,
      isRead: false,
      isArchived: false,
    },
  })

  return c.json({ success: true, data: { count } })
})

// ========== 标记单条已读 ==========

notificationRoutes.patch('/:id/read', auth(), async (c) => {
  const user = c.get('user') as AuthUser
  const { id } = c.req.param()

  await prisma.notification.updateMany({
    where: { id, userId: user.userId, tenantId: user.tenantId },
    data: { isRead: true, readAt: new Date() },
  })

  return c.json({ success: true })
})

// ========== 全部标记已读 ==========

notificationRoutes.patch('/read-all', auth(), async (c) => {
  const user = c.get('user') as AuthUser

  await prisma.notification.updateMany({
    where: {
      tenantId: user.tenantId,
      userId: user.userId,
      isRead: false,
    },
    data: { isRead: true, readAt: new Date() },
  })

  return c.json({ success: true })
})

// ========== 删除（归档）通知 ==========

notificationRoutes.delete('/:id', auth(), async (c) => {
  const user = c.get('user') as AuthUser
  const { id } = c.req.param()

  await prisma.notification.updateMany({
    where: { id, userId: user.userId, tenantId: user.tenantId },
    data: { isArchived: true },
  })

  return c.json({ success: true })
})
