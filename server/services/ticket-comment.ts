// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'

/**
 * 写一条工单评论。所有写 TicketComment 的入口（评论接口、邮件回信、自动化）都走这里。
 *
 * 对外评论同一个事务里把工单 updatedAt 刷新到现在。
 * why：开放接口 GET /api/open/tickets 按 updatedAt 增量拉取，include=notes 带上对外评论。
 * 写评论只插 TicketComment 一张表，工单行不动 —— 不刷新的话，SIEM 侧（Splunk 每几分钟拉一次）
 * 永远拉不到「工单没变、只多了一条对外回复」这种变化，notable 备注就漏了。
 * why 在一个事务里：评论落了、刷新失败，这条评论就永久错过增量窗口。
 * why 用 updateMany 只写 updatedAt：不走 changeTicketStatus 那条链路，没有时间线、通知、
 * 自动化、SSE 等副作用；Ticket 上也没有触发器。乐观锁是按 status 判的，不看 updatedAt，碰不到。
 * 内部评论不刷新：增量接口不返回它，刷新只会让 SIEM 白拉一次，还把「有人在内部讨论」的时机带出去。
 *
 * 传 tx 时两步都写在调用方的事务里：开放写评论接口要把评论、幂等记录、追问标记 DONE 放进同一个事务
 * （services/open-comments.ts），任何一步失败整体回滚。
 */
export async function createTicketComment(
  tenantId: string,
  data: Prisma.TicketCommentUncheckedCreateInput,
  tx?: Prisma.TransactionClient
) {
  if (tx) {
    const comment = await tx.ticketComment.create({ data })
    if (data.isInternal !== true) {
      await tx.ticket.updateMany({ where: { id: data.ticketId, tenantId }, data: { updatedAt: new Date() } })
    }
    return comment
  }
  // 不传 isInternal 时列默认 false，即对外评论，也要刷新
  if (data.isInternal === true) {
    return prisma.ticketComment.create({ data })
  }
  const [comment] = await prisma.$transaction([
    prisma.ticketComment.create({ data }),
    prisma.ticket.updateMany({ where: { id: data.ticketId, tenantId }, data: { updatedAt: new Date() } }),
  ])
  return comment
}
