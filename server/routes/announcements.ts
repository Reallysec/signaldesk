// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { z } from 'zod'
import { partialWithoutDefaults } from '../lib/zod-update'
import { HTTPException } from 'hono/http-exception'
import { auth, type AuthUser, requireRoles } from '../middleware/auth'
import { writeAuditLog } from '../services/audit'
import {
  listVisibleAnnouncements,
  listAllAnnouncements,
  createAnnouncement,
  updateAnnouncement,
  deleteAnnouncement,
} from '../services/announcement'
import type { AppEnv } from '../types'

export const announcementRoutes = new Hono<AppEnv>()

announcementRoutes.use('*', auth())

const AUDIENCE_ROLES = [
  'L1_ANALYST', 'L2_ANALYST', 'L3_EXPERT', 'SOC_MANAGER', 'OPS_ADMIN', 'CUSTOMER_USER',
] as const

const bodySchema = z.object({
  title: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(5000),
  level: z.enum(['INFO', 'WARNING', 'CRITICAL']).default('INFO'),
  // 空数组 = 全员可见，这是默认值也是最常见的用法
  audienceRoles: z.array(z.enum(AUDIENCE_ROLES)).max(6).default([]),
  publishAt: z.coerce.date().optional(),
  expireAt: z.coerce.date().nullable().optional(),
})

const updateBodySchema = partialWithoutDefaults(bodySchema)

/** GET /api/announcements - 当前用户此刻能看到的公告（所有已登录角色，含报单人） */
announcementRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const items = await listVisibleAnnouncements(tenantId, user.role)
  return c.json({ success: true, data: items })
})

/**
 * GET /api/announcements/manage - 管理端全量列表
 *
 * why 独立一条而不是给上面加个 scope 参数：这条要绕过可见性判定，而可见性判定
 * 同时也是报单人的访问控制。让「跳过过滤」由一个查询参数控制，等于把门禁挂在
 * 用户可控的输入上；单独一条路由才挂得住 requireRoles。
 */
announcementRoutes.get('/manage', requireRoles('SOC_MANAGER', 'OPS_ADMIN'), async (c) => {
  const tenantId = c.get('tenantId') as string
  return c.json({ success: true, data: await listAllAnnouncements(tenantId) })
})

announcementRoutes.post('/', requireRoles('SOC_MANAGER', 'OPS_ADMIN'), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = bodySchema.parse(await c.req.json())

  const item = await createAnnouncement(tenantId, body, { id: user.userId, name: user.name })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'ANNOUNCEMENT_CREATE', action: '发布公告',
    resourceType: 'Announcement', resourceId: item.id, resourceName: item.title,
    severity: 'INFO',
  })

  return c.json({ success: true, data: item }, 201)
})

announcementRoutes.patch('/:id', requireRoles('SOC_MANAGER', 'OPS_ADMIN'), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = updateBodySchema.parse(await c.req.json())

  const item = await updateAnnouncement(tenantId, c.req.param('id') as string, body)
  if (!item) throw new HTTPException(404, { message: '公告不存在' })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'ANNOUNCEMENT_UPDATE', action: '更新公告',
    resourceType: 'Announcement', resourceId: item.id, resourceName: item.title,
    severity: 'INFO',
  })

  return c.json({ success: true, data: item })
})

announcementRoutes.delete('/:id', requireRoles('SOC_MANAGER', 'OPS_ADMIN'), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser

  const removed = await deleteAnnouncement(tenantId, c.req.param('id') as string)
  if (!removed) throw new HTTPException(404, { message: '公告不存在' })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'ANNOUNCEMENT_DELETE', action: '删除公告',
    resourceType: 'Announcement', resourceId: removed.id, resourceName: removed.title,
    severity: 'WARNING',
  })

  return c.json({ success: true })
})
