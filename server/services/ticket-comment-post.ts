// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 「一个人在工单上发评论」的完整链路：写评论 → 首响 → 时间线 → 通知 → 邮件回信 → @提及 → SSE。
 *
 * why 从 routes/tickets.ts 的 POST /:id/comments 抽出来：Telegram 群里回复卡片（内部备注、/public 对外回复）
 * 要和网页端发评论是同一件事 —— 对外回复照样通知报单人、照样算首响、照样把邮件回给外部发件人。
 * 在 Telegram 那边复制一份必然漂移，漏掉的那一步就是「群里回了客户却没收到」。
 *
 * 只管写入与副作用，不管权限：调用方先按可见范围取到工单（网页端 loadTicketInScope，
 * Telegram 端 services/soc/telegram/commands.ts 用同一个 ticketScopeWhereFor）。
 */
import { tr } from '../lib/locale'
import { prisma } from '../lib/prisma'
import { logger } from '../lib/logger'
import { eventBus } from '../lib/event-bus'
import { createTicketComment } from './ticket-comment'
import { recordFirstResponse } from './sla'
import { triggerNotification } from './notification'
import { enqueueMailReply } from './mail-reply'
import { resolveMentionRecipients } from './mentions'
import { isReporter } from './portal'

export interface CommentActor {
  userId: string
  name: string
  role: string
}

export interface CommentTicket {
  id: string
  ticketNumber: string
  title: string
  priority: string
  status: string
  assigneeId: string | null
  createdById: string | null
  source?: string | null
}

export interface PostCommentInput {
  content: string
  /** 不传时按角色定默认值（见下） */
  isInternal?: boolean
  mentions?: string[]
  mentionUserIds?: string[]
  /** 并进 COMMENTED 时间线的 metadata，标明来源（如 { source: 'telegram', chatId, messageId }） */
  timelineMetadata?: Record<string, unknown>
}

/** User.preferences.workspace.emailSignature；没设或不是字符串就是无签名 */
export async function emailSignatureOf(tenantId: string, userId: string): Promise<string> {
  const row = await prisma.user.findFirst({ where: { id: userId, tenantId }, select: { preferences: true } })
  const ws = (row?.preferences as { workspace?: { emailSignature?: unknown } } | null)?.workspace
  const sig = typeof ws?.emailSignature === 'string' ? ws.emailSignature.trim() : ''
  return sig.slice(0, 500)
}

export async function postTicketComment(
  tenantId: string,
  actor: CommentActor,
  ticket: CommentTicket,
  input: PostCommentInput
) {
  const { content, isInternal, mentions, mentionUserIds } = input
  const reporter = isReporter(actor)

  // 内部备注对报单人不可见，也就不该由他产生 —— 否则他能往内部讨论区写东西，
  // 甚至通过 isInternal=true 把内容藏进自己看不到的地方
  // 内部人员不传 isInternal 时默认内部：报单人能在门户里看到对外评论，集成 / 脚本漏传一个字段
  // 就把内部讨论发给了客户（界面也默认内部，前后端同一口径）
  const internal = reporter ? false : (isInternal ?? true)

  // 对外评论会顺带刷新工单 updatedAt（开放接口增量拉取靠它，见 services/ticket-comment.ts）
  const comment = await createTicketComment(tenantId, {
    ticketId: ticket.id,
    content,
    authorId: actor.userId,
    authorName: actor.name,
    isInternal: internal,
  })

  // 服务台成员的公开回复算首次响应（已记录的不覆盖，见 recordFirstResponse）。
  // 报单人自己的评论、内部评论不算；自动化与邮件回信不走这条链路。AI 结案报告存评论时
  // 工单已经解决过（离开 NEW 时就记了首响），这里只会是空操作
  // 记首响失败（库抖动等）不影响评论本身：评论已经落库，接口照常 201，只记日志
  if (!internal && !reporter) {
    await recordFirstResponse(tenantId, ticket.id).catch((err) =>
      logger.error({ ticketId: ticket.id, err: (err as Error).message }, '[SLA] 记录首次响应失败')
    )
  }

  // 添加时间线记录
  await prisma.ticketTimeline.create({
    data: {
      ticketId: ticket.id,
      action: 'COMMENTED',
      description: tr(`${actor.name} 添加了${internal ? '内部' : ''}评论`, `${actor.name} added ${internal ? 'an internal comment' : 'a comment'}`),
      performedById: actor.userId,
      performedByName: actor.name,
      ...(input.timelineMetadata ? { metadata: input.timelineMetadata as object } : {}),
    },
  })

  // 触发通知: 新评论（内部评论不通知外部）。看落库的 internal 而不是入参的 isInternal：
  // 报单人传 isInternal=true 时评论已被强制为外部评论，通知也得照外部评论发
  if (!internal) {
    // 个人设置里的邮件签名：只拼进发给内部人员的评论通知；发给报单人的那份署名统一「服务台」、
    // 不带签名（见 notification.ts deliverNotification）。不落库、不进界面
    const signature = await emailSignatureOf(tenantId, actor.userId)
    triggerNotification('TICKET_COMMENTED', {
      id: ticket.id,
      tenantId,
      ticketNumber: ticket.ticketNumber,
      title: ticket.title,
      priority: ticket.priority,
      status: ticket.status,
      assigneeId: ticket.assigneeId,
      createdById: ticket.createdById,
      actorId: actor.userId,
    }, {
      authorName: actor.name,
      // 发评论的是服务台成员：发给报单人的通知署名统一「服务台」（报单人自己发的评论原样）
      authorIsStaff: !reporter,
      commentPreview: content,
      emailSignature: signature ?? undefined,
    })
  }

  // 外部发件人邮件建单的单子：服务台的对外回复通过邮件发回原始发件人（services/mail-reply.ts）。
  // 异步入队、内部吞掉一切错误 —— 发信失败记时间线，评论照常成功
  if (!internal && !reporter) {
    await enqueueMailReply(tenantId, ticket, comment.id)
  }

  // 处理 @提及：只通知能看到这张单的人，内部评论不通知报单人（收件人规则见 services/mentions.ts）
  if (mentions?.length || mentionUserIds?.length) {
    const mentionedUsers = await resolveMentionRecipients({
      tenantId,
      ticketId: ticket.id,
      authorId: actor.userId,
      internal,
      names: mentions,
      userIds: mentionUserIds,
    })

    for (const mu of mentionedUsers) {
      await prisma.notification.create({
        data: {
          tenantId,
          userId: mu.id,
          type: 'MENTION',
          title: `${actor.name} 在评论中提及了你`,
          message: content.slice(0, 200),
          priority: 'NORMAL',
          entityType: 'Ticket',
          entityId: ticket.id,
          entityNumber: ticket.ticketNumber,
          actionUrl: `/tickets/${ticket.id}`,
          channels: ['IN_APP'],
        },
      }).catch(() => {})
    }

    if (mentionedUsers.length > 0) {
      logger.info(`[Mention] ${ticket.ticketNumber}: ${actor.name} 提及了 ${mentionedUsers.map((u) => u.name).join(', ')}`)
      // SSE：让被提及者的通知列表/红点实时刷新，消除对前端 30s 轮询的依赖
      eventBus.emit(tenantId, { type: 'NOTIFICATION', payload: { ticketId: ticket.id } })
    }
  }

  // SSE 实时推送：评论（含内部备注）对在线分析师即时可见。
  // why 无条件推：通知渠道按 isInternal 跳过外部通知（见上），但看板/详情刷新
  // 与通知渠道解耦——内部备注也要让其他在线分析师看到，故这里始终推 TICKET_UPDATED。
  eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId: ticket.id } })

  return comment
}
