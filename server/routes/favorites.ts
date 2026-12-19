// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { z } from 'zod'
import { prisma } from '../lib/prisma'
import { auth, type AuthUser } from '../middleware/auth'
import type { AppEnv } from '../types'

export const favoriteRoutes = new Hono<AppEnv>()

favoriteRoutes.use('*', auth())

const FAVORITE_TYPES = ['TICKET', 'ALERT', 'ASSET', 'KNOWLEDGE', 'PLAYBOOK'] as const

const upsertSchema = z.object({
  type: z.enum(FAVORITE_TYPES),
  targetId: z.string().min(1),
  title: z.string().optional(),
  note: z.string().optional(),
})

/**
 * GET /api/favorites?type=TICKET - 当前用户的收藏列表
 */
favoriteRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const type = c.req.query('type')

  const where: any = { userId: user.userId, tenantId }
  if (type && FAVORITE_TYPES.includes(type as any)) where.type = type

  const items = await prisma.favorite.findMany({
    where,
    orderBy: { createdAt: 'desc' },
  })

  return c.json({ success: true, data: { items, targetIds: items.map((f) => f.targetId) } })
})

/**
 * POST /api/favorites - 添加收藏（幂等，已存在则原样返回）
 */
favoriteRoutes.post('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = upsertSchema.parse(await c.req.json())

  const key = {
    userId_tenantId_type_targetId: {
      userId: user.userId,
      tenantId,
      type: body.type,
      targetId: body.targetId,
    },
  }

  // upsert 在并发下并不安全:两个请求同时判定「不存在」→ 双双走 create →
  // 后到的那个撞唯一约束抛 P2002，冒泡成 500。实测连点收藏 6 次，5 次是 500。
  // 收藏是天然幂等的操作，撞约束说明另一个请求已经建好了，读回来返回即可。
  let favorite
  try {
    favorite = await prisma.favorite.upsert({
      where: key,
      update: { title: body.title, note: body.note },
      create: {
        tenantId,
        userId: user.userId,
        type: body.type,
        targetId: body.targetId,
        title: body.title,
        note: body.note,
      },
    })
  } catch (err: any) {
    if (err?.code !== 'P2002') throw err
    favorite = await prisma.favorite.update({ where: key, data: { title: body.title, note: body.note } })
  }

  return c.json({ success: true, data: favorite }, 201)
})

/**
 * DELETE /api/favorites/:type/:targetId - 取消收藏
 */
favoriteRoutes.delete('/:type/:targetId', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const type = c.req.param('type')
  const targetId = c.req.param('targetId')

  await prisma.favorite
    .delete({
      where: {
        userId_tenantId_type_targetId: { userId: user.userId, tenantId, type: type as any, targetId },
      },
    })
    .catch(() => {}) // 不存在视为已取消

  return c.json({ success: true })
})
