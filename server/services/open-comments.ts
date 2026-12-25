// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 开放接口：写评论、AI 追问的拉取 / 回写 / 报失败。
 *
 * 场景：值班的人在 Telegram 群里对工单卡片发 /ask，平台只记一条 PENDING 追问
 * （services/soc/telegram/commands.ts）。客户 Splunk 主机上的同步程序只能出站访问平台：
 *   GET  /api/open/followups               拉到追问 → 在 Splunk 里查
 *   POST /api/open/tickets/:id/comments    把结论写成评论（带 followupId 时同一事务把追问标 DONE）
 *   POST /api/open/followups/:id/fail      查不了时报失败
 * 写进来的评论一律推到这张工单的 Telegram 话题；带 followupId 的回复到发起 /ask 的那条消息下。
 *
 * 同步程序会重试（网络抖动、超时后不知道写没写成），所以写评论必须幂等：
 * Idempotency-Key 优先，没有时按 sourceRef，见 OpenCommentRequest。
 */
import { tr } from '../lib/locale'
import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { logger } from '../lib/logger'
import { eventBus } from '../lib/event-bus'
import { createTicketComment } from './ticket-comment'
import { getChatNotifier } from './soc/registry'
import type { ChatMessage } from './soc/contracts'
import { collectChatGarbage } from './soc/telegram/bot-messages'
import { cleanAnalystField, outboundActorName, renderCommentNote, renderFollowupNote } from './soc/telegram/format'
import { decodeCursor, encodeCursor, type TicketCursor } from './open-tickets'

export { decodeCursor }

export { COMMENT_BODY_MAX as OPEN_COMMENT_BODY_MAX } from '../domain/text-limits'
export const OPEN_COMMENT_AUTHOR_MAX = 64
export const OPEN_COMMENT_SOURCE_REF_MAX = 200
export const IDEMPOTENCY_KEY_MAX = 200
export const FOLLOWUP_FAIL_REASON_MAX = 500
export const OPEN_FOLLOWUPS_DEFAULT_LIMIT = 100
export const OPEN_FOLLOWUPS_MAX_LIMIT = 200

export type OpenError = { ok: false; status: 404 | 409; code: string; message: string }

const err = (status: 404 | 409, code: string, message: string): OpenError => ({ ok: false, status, code, message })

/** 压成一行：署名进时间线、进群消息的第一行，换行会打乱排版、伪造出另一条「消息」 */
function oneLine(s: string, max: number): string {
  const flat = s.replace(/\s+/g, ' ').trim()
  return flat.length <= max ? flat : flat.slice(0, max - 1) + '…'
}

/**
 * 去掉控制字符（\p{Cc}，换行、制表符换成空格）与格式字符（\p{Cf}：RLO 等方向控制、零宽字符，直接删）。
 * why：署名会显示在时间线、审计与群消息里，RLO 能把「（API：Key 名）」倒着显示、零宽字符能做出看着一样的
 * 名字，都是冒充真人或别的 Key 的手段
 */
function stripControls(s: string): string {
  return s.replace(/\p{Cf}/gu, '').replace(/\p{Cc}/gu, ' ')
}

/**
 * 机器写的评论的署名：「<authorName>（API：<Key 名>）」，没给 authorName 时「API：<Key 名>」。
 * why 必须带上 Key 名：authorId 为空，界面只显示署名；不带标记的话同步程序填一个「张三」
 * 就能冒充真人发对外回复。Key 名是管理员签发时起的，调用方改不了
 */
export function apiAuthorName(authorName: string | undefined, keyName: string): string {
  const key = oneLine(stripControls(keyName), 64)
  const who = authorName ? oneLine(stripControls(authorName), OPEN_COMMENT_AUTHOR_MAX) : ''
  return who ? `${who}（API：${key}）` : `API：${key}`
}

async function findTicket(tenantId: string, idOrNumber: string) {
  // 已删除的单与不存在一样 404；已关闭的照常能写（结案后补充调查结论是常事）
  return prisma.ticket.findFirst({
    where: { tenantId, isDeleted: false, OR: [{ id: idOrNumber }, { ticketNumber: idOrNumber }] },
    select: { id: true, ticketNumber: true },
  })
}

// ========== 写评论 ==========

export interface OpenCommentInput {
  tenantId: string
  apiKeyId: string
  apiKeyName: string
  idOrNumber: string
  body: string
  visibility: 'internal' | 'public'
  authorName?: string
  sourceRef?: string
  followupId?: string
  idempotencyKey?: string
}

export type OpenCommentResult =
  | { ok: true; commentId: string; followupId: string | null; duplicate: boolean }
  | OpenError

/** 事务里发现追问已不是 PENDING（并发的另一个请求先写了）：抛出去让整个事务回滚 */
class FollowupTaken extends Error {}

export function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'
}

async function replayOf(apiKeyId: string, dedupKey: string, ticketId: string): Promise<OpenCommentResult | null> {
  const prev = await prisma.openCommentRequest.findUnique({
    where: { apiKeyId_dedupKey: { apiKeyId, dedupKey } },
    select: { ticketId: true, commentId: true, followupId: true },
  })
  if (!prev) return null
  // 同一个幂等键用在了另一张单上：多半是客户端拼键的 bug，返回第一次的结果只会让它以为写成了
  if (prev.ticketId !== ticketId) {
    return err(409, 'IDEMPOTENCY_KEY_REUSED', '该幂等键已用于另一张工单')
  }
  return { ok: true, commentId: prev.commentId, followupId: prev.followupId, duplicate: true }
}

export async function createOpenComment(input: OpenCommentInput): Promise<OpenCommentResult> {
  const { tenantId, apiKeyId } = input
  const ticket = await findTicket(tenantId, input.idOrNumber)
  if (!ticket) return err(404, 'TICKET_NOT_FOUND', '工单不存在')

  // 两种去重各占一个命名空间：Idempotency-Key 存在时只按它判，sourceRef 只是随评论记下的引用
  const dedupKey = input.idempotencyKey
    ? `idem:${input.idempotencyKey}`
    : input.sourceRef
      ? `ref:${input.sourceRef}`
      : null

  if (dedupKey) {
    const replay = await replayOf(apiKeyId, dedupKey, ticket.id)
    if (replay) return replay
  }

  let followup: { id: string; question: string; chatId: string; messageId: string } | null = null
  if (input.followupId) {
    const f = await prisma.ticketFollowup.findFirst({
      where: { id: input.followupId, tenantId, ticketId: ticket.id },
      select: { id: true, status: true, question: true, chatId: true, messageId: true },
    })
    if (!f) return err(404, 'FOLLOWUP_NOT_FOUND', '追问不存在或不属于该工单')
    // 已经 DONE / FAILED、又不是同一个幂等请求（同一个的话上面已经按重放返回了）
    if (f.status !== 'PENDING') return err(409, 'FOLLOWUP_NOT_PENDING', '追问已处理过，不能再写回')
    followup = f
  }

  const internal = input.visibility === 'internal'
  const authorName = apiAuthorName(input.authorName, input.apiKeyName)

  let commentId: string
  try {
    commentId = await prisma.$transaction(async (tx) => {
      // 幂等记录先插：并发的同键请求会在唯一索引上等第一个提交，然后撞 P2002 → 按重放返回
      if (dedupKey) {
        await tx.openCommentRequest.create({
          data: { tenantId, apiKeyId, dedupKey, ticketId: ticket.id, commentId: '', followupId: followup?.id ?? null },
        })
      }
      const comment = await createTicketComment(
        tenantId,
        { ticketId: ticket.id, content: input.body, authorId: null, authorName, isInternal: internal },
        tx
      )
      if (followup) {
        // 条件更新：读到 PENDING 与写之间可能被另一个请求抢先，抢输的整体回滚
        const res = await tx.ticketFollowup.updateMany({
          where: { id: followup.id, tenantId, status: 'PENDING' },
          data: { status: 'DONE', commentId: comment.id },
        })
        if (res.count === 0) throw new FollowupTaken()
      }
      if (dedupKey) {
        await tx.openCommentRequest.update({
          where: { apiKeyId_dedupKey: { apiKeyId, dedupKey } },
          data: { commentId: comment.id },
        })
      }
      return comment.id
    })
  } catch (e) {
    if (e instanceof FollowupTaken) return err(409, 'FOLLOWUP_NOT_PENDING', '追问已处理过，不能再写回')
    // 同键并发：后到的在幂等记录的唯一索引上等先到的提交，然后撞 P2002，整个事务（含它写的评论）回滚
    if (dedupKey && isUniqueViolation(e)) {
      const replay = await replayOf(apiKeyId, dedupKey, ticket.id)
      if (replay) return replay
    }
    throw e
  }

  /*
   * 已知窗口（审查 L2，有意不修）：事务已经提交（评论、幂等记录、追问 DONE 都落库了），下面的时间线与群推送
   * 还没做时进程崩溃，客户端重试会命中幂等记录、按 duplicate 直接返回 —— 这条评论就永远没有时间线，
   * 也不会推进群里。
   * 最坏后果：少一条时间线、少推一条群消息；评论本身不丢，网页上照常可见，追问状态也是对的。
   * why 不做 outbox / 补偿任务：窗口只有几毫秒（两次写库加一次 Telegram 请求），以现在的量级几乎碰不上；
   * 补上它要么把推送记成待办表再由 worker 投递（outbox），要么在重放时补做副作用（得判断上次做到哪一步），
   * 都比这个后果重。量级上来、或者群推送成了必须送达的东西时再做
   */
  // 时间线：界面上看得出这是机器写的、哪把 Key 写的
  await prisma.ticketTimeline.create({
    data: {
      ticketId: ticket.id,
      action: 'COMMENTED',
      description: tr(`${authorName} 添加了${internal ? '内部' : ''}评论`, `${authorName} added ${internal ? 'an internal comment' : 'a comment'}`),
      performedById: null,
      performedByName: authorName,
      metadata: {
        source: 'open_api',
        apiKeyId,
        ...(followup ? { followupId: followup.id } : {}),
        ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}),
      },
    },
  })
  eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId: ticket.id } })

  // 推到群里：内部、对外都推（群是 SOC 内部协作的地方）。通报失败不影响接口结果
  // 追问回复：对接方写回的常是整段模型输出（长、第一人称、带小标题与内部 ID），
  // 群里只发清洗后的短笔记 + 「查看工单 →」，完整回答就是上面写进工单的这条评论。
  // 普通评论同一套规则：≤8 行短笔记 + 链接；署名里「助手（AI）」之类换成「服务台」
  // （网页里人写的评论走另一条路：默认不推群；渠道订阅了「新评论」事件时，由 webhook-notify dispatchTelegram
  //  推纯文本原文，不经这里的清洗 —— 那是人写的，不该按机器文本处理）
  // 本单的工单 / 告警 / 追问 id 精确删掉：按形状删 cuid 已取消（会误删 IOC），裸 id 靠这一道兜
  // 整段通报包在 try 里：评论已经落库，查告警 id、拼笔记、发群任何一步出错都只记日志，接口照常返回 201
  try {
    const alertRows = await prisma.alert
      .findMany({ where: { tenantId, ticketId: ticket.id }, select: { id: true }, take: 200 })
      .catch(() => [] as Array<{ id: string }>)
    const internalIds = [ticket.id, ...alertRows.map((a) => a.id), ...(followup ? [followup.id] : [])]
    const note = { ticketNumber: ticket.ticketNumber, ticketId: ticket.id, body: input.body, websiteDomain: process.env.WEBSITE_DOMAIN, internalIds }
    const message: ChatMessage = followup
      ? {
          kind: 'process',
          parseMode: 'HTML',
          text: renderFollowupNote({ ...note, shortId: followup.id.slice(-8) }),
          replyTo: { chatId: followup.chatId, messageId: Number(followup.messageId) },
        }
      : {
          kind: 'process',
          parseMode: 'HTML',
          text: renderCommentNote({
            ...note,
            header: `[API] ${outboundActorName(authorName)} · ${internal ? '内部备注' : '对外回复'} · ${ticket.ticketNumber}`,
          }),
        }
    await getChatNotifier().postToTicketThread(tenantId, ticket.id, message)
  } catch (e) {
    logger.warn({ err: (e as Error).message, ticketId: ticket.id }, '[OpenAPI] 评论推送群聊失败')
  }

  // 顺带清过期的幂等记录（每小时最多一次，见 bot-messages.ts）；失败不影响结果
  await collectChatGarbage().catch((e) => logger.warn({ err: (e as Error).message }, '[OpenAPI] 清理过期幂等记录失败'))
  return { ok: true, commentId, followupId: followup?.id ?? null, duplicate: false }
}

// ========== 追问报失败 ==========

export type FailFollowupResult = { ok: true; followupId: string; duplicate: boolean } | OpenError

/**
 * 标 FAILED 并在群里回一句。已经是 FAILED 的按重放处理（200 + duplicate，不再发群消息）：
 * 同步程序超时重试时不该收到错误，也不该让群里出现两遍失败通知。已 DONE 的 409。
 */
export async function failFollowup(tenantId: string, id: string, reason: string): Promise<FailFollowupResult> {
  const f = await prisma.ticketFollowup.findFirst({
    where: { id, tenantId, ticket: { isDeleted: false } },
    select: { id: true, ticketId: true, status: true, chatId: true, messageId: true, ticket: { select: { ticketNumber: true } } },
  })
  if (!f) return err(404, 'FOLLOWUP_NOT_FOUND', '追问不存在')
  if (f.status === 'FAILED') return { ok: true, followupId: f.id, duplicate: true }
  if (f.status === 'DONE') return err(409, 'FOLLOWUP_NOT_PENDING', '追问已处理过，不能再写回')

  const res = await prisma.ticketFollowup.updateMany({
    where: { id: f.id, tenantId, status: 'PENDING' },
    data: { status: 'FAILED', failReason: reason },
  })
  if (res.count === 0) {
    // 读与写之间被别的请求改了：按它现在的状态再判一次
    const now = await prisma.ticketFollowup.findFirst({ where: { id: f.id, tenantId }, select: { status: true } })
    if (now?.status === 'FAILED') return { ok: true, followupId: f.id, duplicate: true }
    return err(409, 'FOLLOWUP_NOT_PENDING', '追问已处理过，不能再写回')
  }

  await prisma.ticketTimeline.create({
    data: {
      ticketId: f.ticketId,
      action: 'AI_FOLLOWUP_FAILED',
      description: tr(`AI 追问失败：${oneLine(reason, 200)}`, `AI follow-up failed: ${oneLine(reason, 200)}`),
      performedById: null,
      performedByName: null,
      isAutomatic: true,
      metadata: { source: 'open_api', followupId: f.id },
    },
  })
  await getChatNotifier()
    .postToTicketThread(tenantId, f.ticketId, {
      kind: 'process',
      // 失败原因是对接方写的，同样清洗；全被滤掉时写「处理失败」（库里与时间线照存原文）
      text: `追问未完成：${cleanAnalystField(reason, 200) || '处理失败'}\n#${f.id.slice(-8)} · ${f.ticket.ticketNumber}`,
      replyTo: { chatId: f.chatId, messageId: Number(f.messageId) },
    })
    .catch((e) => logger.warn({ err: (e as Error).message, followupId: f.id }, '[OpenAPI] 追问失败通知发送失败'))
  return { ok: true, followupId: f.id, duplicate: false }
}

// ========== 追问增量拉取 ==========

export interface ListFollowupsOptions {
  since?: Date
  cursor?: TicketCursor
  limit: number
  status?: 'PENDING' | 'DONE' | 'FAILED'
}

/**
 * 按 (updatedAt ASC, id ASC) 翻页，游标与 open-tickets 同一种编码、同一套「>= t 再 OR」的写法
 * （理由见 listTicketsSince）。已删除工单上的追问不返回：单子没了，写回也只会 404。
 * chatId / messageId 不出接口：外部系统用不到，没必要把群的标识交出去。
 */
export async function listFollowupsSince(tenantId: string, opts: ListFollowupsOptions) {
  const { cursor, since, limit } = opts
  const rows = await prisma.ticketFollowup.findMany({
    where: {
      tenantId,
      ticket: { isDeleted: false },
      ...(opts.status ? { status: opts.status } : {}),
      ...(cursor
        ? {
            updatedAt: { gte: cursor.t },
            OR: [{ updatedAt: { gt: cursor.t } }, { id: { gt: cursor.id } }],
          }
        : since
          ? { updatedAt: { gte: since } }
          : {}),
    },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: limit + 1,
    select: {
      id: true,
      ticketId: true,
      question: true,
      requesterName: true,
      status: true,
      commentId: true,
      failReason: true,
      createdAt: true,
      updatedAt: true,
      ticket: { select: { ticketNumber: true } },
    },
  })
  const page = rows.slice(0, limit)
  const hasMore = rows.length > limit
  const last = page[page.length - 1]
  return {
    followups: page.map(({ ticket, ...f }) => ({
      id: f.id,
      ticketId: f.ticketId,
      ticketNumber: ticket.ticketNumber,
      question: f.question,
      requesterName: f.requesterName,
      status: f.status,
      commentId: f.commentId,
      failReason: f.failReason,
      createdAt: f.createdAt,
      updatedAt: f.updatedAt,
    })),
    hasMore,
    nextCursor: hasMore && last ? encodeCursor({ t: last.updatedAt, id: last.id }) : null,
  }
}
