// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { z } from 'zod'
import { HTTPException } from 'hono/http-exception'
import { eventBus } from '../lib/event-bus'
import { prisma } from '../lib/prisma'
import { auth, type AuthUser } from '../middleware/auth'
import { ticketScopeWhereFor } from '../services/access-scope'
import { writeAuditLog } from '../services/audit'
import { escalateTicket, findEscalationAssignee, ESCALATION_LEVELS, type EscalationLevel } from '../services/escalation'
import type { AppEnv } from '../types'

// 手动升级工单，挂在 /api/tickets 下（route-table 里排在 ticketRoutes 之后）。鉴权自己挂，
// 不依赖父级 tickets 路由的中间件。

export const ticketEscalationRoutes = new Hono<AppEnv>()

ticketEscalationRoutes.use('*', auth())

/**
 * 工单必须在本租户且在操作者可见范围内，取不到一律 404。
 * 口径与 routes/tickets.ts 的 loadTicketInScope 相同（那边是路由文件内部函数，不导出）。
 */
async function assertTicketInScope(user: AuthUser, tenantId: string, id: string) {
  const ticket = await prisma.ticket.findFirst({
    where: { id, tenantId, isDeleted: false, ...(await ticketScopeWhereFor(user, tenantId)) },
    select: { id: true },
  })
  if (!ticket) throw new HTTPException(404, { message: '工单不存在' })
}

/**
 * POST /api/tickets/:id/escalate - 手动升级工单
 *
 * 不带 toLevel 就升一级；带了必须比当前级别高（不允许降级 —— 降级是另一回事，
 * 语义上属于「重新指派」，不该混进升级历史里）。
 * 可选 assigneeId：显式指定升级后的负责人；不带时按目标级别的组 / 组长，目标级别没有可用负责组则保留原负责人。
 */
const escalateSchema = z.object({
  toLevel: z.enum(ESCALATION_LEVELS).optional(),
  reason: z.string().trim().min(1).max(500),
  assigneeId: z.string().trim().min(1).max(64).optional(),
})

ticketEscalationRoutes.post(
  '/:id/escalate',
  async (c) => {
    const tenantId = c.get('tenantId') as string
    const user = c.get('user') as AuthUser
    const id = c.req.param('id')
    const body = escalateSchema.parse(await c.req.json())
    await assertTicketInScope(user, tenantId, id)

    // 指定的负责人与改单的指派同一套校验：本租户在职、不是报单人
    let assignee: { id: string; name: string } | undefined
    if (body.assigneeId) {
      const u = await findEscalationAssignee(tenantId, body.assigneeId)
      if (!u) throw new HTTPException(400, { message: '指派对象不存在或不属于当前租户' })
      if (u.isCustomer) throw new HTTPException(400, { message: '客户联系人无处置权限，不能作为工单负责人' })
      assignee = { id: u.id, name: u.name }
    }

    const result = await escalateTicket({
      tenantId,
      ticketId: id,
      toLevel: body.toLevel as EscalationLevel | undefined,
      reason: body.reason,
      isAutomatic: false,
      actor: { id: user.userId, name: user.name },
      assignee,
    })

    if (!result.escalated) {
      const messages: Record<string, string> = {
        TICKET_NOT_FOUND: '工单不存在',
        MAX_LEVEL: '工单已在最高级别 L3，无法继续升级',
        NOT_HIGHER: '目标级别必须高于当前级别',
      }
      const status = result.reason === 'TICKET_NOT_FOUND' ? 404 : 400
      throw new HTTPException(status, {
        message: messages[result.reason || ''] || '升级失败',
      })
    }

    writeAuditLog({
      tenantId,
      userId: user.userId,
      userName: user.name,
      type: 'TICKET_UPDATE',
      action: `工单升级 ${result.fromLevel} → ${result.toLevel}`,
      resourceType: 'Ticket',
      resourceId: id,
    })

    eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId: id } })

    return c.json({ success: true, data: result })
  }
)
