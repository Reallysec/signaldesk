// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { z } from 'zod'
import { HTTPException } from 'hono/http-exception'
import { prisma } from '../lib/prisma'
import { NOTIFICATION_EVENTS, NOTIFICATION_TEMPLATE_CHANNELS } from '../domain/enums'
import { renderTemplate } from '../lib/template'
import { auth, type AuthUser, requireRoles } from '../middleware/auth'
import { writeAuditLog } from '../services/audit'
import {
  TEMPLATE_VARIABLES,
  toPlainText,
  type TemplateContent,
} from '../services/notification-template'
import type { AppEnv } from '../types'

export const notificationTemplateRoutes = new Hono<AppEnv>()

notificationTemplateRoutes.use('*', auth())
// 与 /api/configs 同一分层：模板决定发给客户/上级看的文案，只有管理员能改
notificationTemplateRoutes.use('*', requireRoles('SOC_MANAGER', 'OPS_ADMIN'))

const contentSchema = z
  .object({
    subject: z.string().max(200).optional(),
    body: z.string().max(20000).optional(),
  })
  .strict()
  .refine((c) => (c.subject ?? '').trim() || (c.body ?? '').trim(), {
    message: '标题与正文不能同时为空',
  })

const createSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(500).optional(),
  channel: z.enum(NOTIFICATION_TEMPLATE_CHANNELS),
  eventType: z.enum(NOTIFICATION_EVENTS),
  content: contentSchema,
  isActive: z.boolean().default(true),
})

const updateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
  channel: z.enum(NOTIFICATION_TEMPLATE_CHANNELS).optional(),
  eventType: z.enum(NOTIFICATION_EVENTS).optional(),
  content: contentSchema.optional(),
  isActive: z.boolean().optional(),
})

/** 从模板正文里扫出实际用到的变量，存进 variables 列供界面展示 */
function extractVariables(content: TemplateContent): string[] {
  const text = `${content.subject ?? ''}\n${content.body ?? ''}`
  const found = new Set<string>()
  for (const m of text.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)) found.add(m[1])
  return [...found]
}

/** GET /api/notification-templates - 列表（可按事件/渠道过滤） */
notificationTemplateRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const eventType = c.req.query('eventType')
  const channel = c.req.query('channel')

  const items = await prisma.notificationTemplate.findMany({
    where: {
      tenantId,
      ...(eventType ? { eventType } : {}),
      ...(channel ? { channel: channel as never } : {}),
    },
    orderBy: [{ eventType: 'asc' }, { channel: 'asc' }],
  })
  return c.json({
    success: true,
    data: items,
    meta: { events: NOTIFICATION_EVENTS, channels: NOTIFICATION_TEMPLATE_CHANNELS, variables: TEMPLATE_VARIABLES },
  })
})

/** POST /api/notification-templates/preview - 用示例数据预览渲染结果 */
notificationTemplateRoutes.post('/preview', async (c) => {
  const body = z
    .object({ content: contentSchema, vars: z.record(z.string(), z.unknown()).optional() })
    .parse(await c.req.json())

  // 预览用的示例值：让用户不用真发一封才知道长什么样
  const sample: Record<string, unknown> = {
    ticketNumber: 'TKT-202601-000123',
    title: '疑似钓鱼邮件外发',
    priority: 'P1',
    status: 'IN_PROGRESS',
    assigneeName: '李分析师',
    description: '来自 EDR 的告警……',
    url: `${process.env.WEBSITE_DOMAIN || 'http://localhost:5173'}/tickets/preview`,
    authorName: '王工',
    commentPreview: '已联系用户确认',
    slaNode: 'resolve',
    slaDueAt: new Date().toISOString(),
    slaDelayMinutes: 42,
    fromLevel: 'L1',
    toLevel: 'L2',
    escalationReason: 'SLA 违约自动升级',
    ...(body.vars ?? {}),
  }

  const subject = renderTemplate(body.content.subject ?? '', sample)
  const html = renderTemplate(body.content.body ?? '', sample, { escape: true })
  return c.json({ success: true, data: { subject, html, text: toPlainText(html) } })
})

/** POST /api/notification-templates - 新建 */
notificationTemplateRoutes.post('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = createSchema.parse(await c.req.json())

  const item = await prisma.notificationTemplate.create({
    data: {
      tenantId,
      name: body.name,
      description: body.description,
      channel: body.channel as never,
      eventType: body.eventType,
      content: body.content as never,
      variables: extractVariables(body.content),
      isActive: body.isActive,
    },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_CREATE', action: '创建通知模板',
    resourceType: 'NotificationTemplate', resourceId: item.id, resourceName: item.name,
  })

  return c.json({ success: true, data: item }, 201)
})

/** PATCH /api/notification-templates/:id - 更新 */
notificationTemplateRoutes.patch('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = updateSchema.parse(await c.req.json())

  const existing = await prisma.notificationTemplate.findFirst({ where: { id, tenantId } })
  if (!existing) throw new HTTPException(404, { message: '通知模板不存在' })
  // isSystem 是「随产品内置、升级会被覆盖」的模板，内容不让改，避免升级时用户改动丢失；
  // 但停用开关放行：DELETE 的报错文案就是「可改为停用」，不放行的话内置模板既删不掉也停不了
  const systemNonToggleEdit =
    existing.isSystem && Object.keys(body).some((k) => k !== 'isActive')
  if (systemNonToggleEdit) {
    throw new HTTPException(400, { message: '内置模板不可修改，请复制一份后再改' })
  }

  const item = await prisma.notificationTemplate.update({
    where: { id },
    data: {
      name: body.name,
      description: body.description,
      ...(body.channel ? { channel: body.channel as never } : {}),
      eventType: body.eventType,
      ...(body.content
        ? { content: body.content as never, variables: extractVariables(body.content) }
        : {}),
      isActive: body.isActive,
    },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_UPDATE', action: '更新通知模板',
    resourceType: 'NotificationTemplate', resourceId: item.id, resourceName: item.name,
  })

  return c.json({ success: true, data: item })
})

/** DELETE /api/notification-templates/:id - 删除（删了就回落内置文案，不会不发） */
notificationTemplateRoutes.delete('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  const existing = await prisma.notificationTemplate.findFirst({ where: { id, tenantId } })
  if (!existing) throw new HTTPException(404, { message: '通知模板不存在' })
  if (existing.isSystem) {
    throw new HTTPException(400, { message: '内置模板不可删除，可改为停用' })
  }

  await prisma.notificationTemplate.delete({ where: { id } })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_DELETE', action: '删除通知模板',
    resourceType: 'NotificationTemplate', resourceId: id, resourceName: existing.name,
  })

  return c.json({ success: true })
})
