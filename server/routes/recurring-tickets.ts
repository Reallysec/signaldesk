// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { partialWithoutDefaults } from '../lib/zod-update'
import { serverTimezone } from '../lib/locale'
import { prisma } from '../lib/prisma'
import { auth, requireRoles, type AuthUser } from '../middleware/auth'
import { writeAuditLog } from '../services/audit'
import { assertValidCron, runRecurring, syncRecurringScheduler } from '../services/recurring-ticket'
import type { AppEnv } from '../types'

export const recurringTicketRoutes = new Hono<AppEnv>()

recurringTicketRoutes.use('*', auth())
recurringTicketRoutes.use('*', requireRoles('SOC_MANAGER', 'OPS_ADMIN'))

const ruleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).nullable().optional(),
  templateId: z.string().trim().min(1),
  // 语法合法性在路由里用 assertValidCron 校验（复用 BullMQ 自带的 cron-parser），
  // 这里只限长度
  cronExpression: z.string().trim().min(5).max(120),
  // 默认值在 schema 求值时读环境变量：DEFAULT_TIMEZONE 是启动前就定的，不会中途变
  timezone: z.string().trim().max(60).default(serverTimezone()),
  enabled: z.boolean().default(true),
})

/** 模板必须属于本租户且可用 —— 否则规则一建就注定每次执行都报 lastError */
async function assertTemplate(templateId: string, tenantId: string) {
  const tpl = await prisma.ticketTemplate.findFirst({
    where: { id: templateId, tenantId, isActive: true },
    select: { id: true },
  })
  if (!tpl) throw new HTTPException(400, { message: '工单模板不存在或已停用' })
}

/** GET /api/recurring-tickets */
recurringTicketRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const items = await prisma.recurringTicket.findMany({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
  })
  return c.json({ success: true, data: items })
})

/** POST /api/recurring-tickets */
recurringTicketRoutes.post('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = ruleSchema.parse(await c.req.json())

  await assertTemplate(body.templateId, tenantId)
  assertValidCron(body.cronExpression, body.timezone)

  const item = await prisma.recurringTicket.create({
    data: {
      tenantId,
      ...body,
      createdById: user.userId,
      createdByName: user.name,
    },
  })
  await syncRecurringScheduler(item)

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_CREATE', action: '创建周期工单规则',
    resourceType: 'RecurringTicket', resourceId: item.id, resourceName: item.name,
  })

  return c.json({ success: true, data: item }, 201)
})

/** PATCH /api/recurring-tickets/:id */
recurringTicketRoutes.patch('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = partialWithoutDefaults(ruleSchema).parse(await c.req.json())

  const existing = await prisma.recurringTicket.findFirst({ where: { id, tenantId } })
  if (!existing) throw new HTTPException(404, { message: '周期工单规则不存在' })
  if (body.templateId) await assertTemplate(body.templateId, tenantId)
  // cron 与 tz 任一改动都要联合校验：时区单独改错同样会让 upsertJobScheduler 抛错
  if (body.cronExpression !== undefined || body.timezone !== undefined) {
    assertValidCron(body.cronExpression ?? existing.cronExpression, body.timezone ?? existing.timezone)
  }

  const item = await prisma.recurringTicket.update({ where: { id }, data: body })
  // 停用 / 改 cron 都要同步，否则规则关了 BullMQ 还在按点建单
  await syncRecurringScheduler(item)

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_UPDATE', action: '更新周期工单规则',
    resourceType: 'RecurringTicket', resourceId: item.id, resourceName: item.name,
  })

  return c.json({ success: true, data: item })
})

/**
 * POST /api/recurring-tickets/:id/run - 立即执行一次
 *
 * 排错主用途：模板配错、cron 之外的失败（分派、通知）都要等到下一个 cron 点
 * 才看得见，这里让人当场看到结果。执行失败照样落 lastError，与定时执行同一条路径。
 */
recurringTicketRoutes.post('/:id/run', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const existing = await prisma.recurringTicket.findFirst({ where: { id, tenantId } })
  if (!existing) throw new HTTPException(404, { message: '周期工单规则不存在' })
  if (!existing.enabled) throw new HTTPException(400, { message: '周期工单规则已停用' })

  const ticketId = await runRecurring(id, tenantId)
  return c.json({ success: true, data: { ticketId } })
})

/** DELETE /api/recurring-tickets/:id */
recurringTicketRoutes.delete('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  const existing = await prisma.recurringTicket.findFirst({ where: { id, tenantId } })
  if (!existing) throw new HTTPException(404, { message: '周期工单规则不存在' })

  await syncRecurringScheduler({ ...existing, enabled: false })
  await prisma.recurringTicket.delete({ where: { id } })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_DELETE', action: '删除周期工单规则',
    resourceType: 'RecurringTicket', resourceId: id, resourceName: existing.name,
  })

  return c.json({ success: true })
})
