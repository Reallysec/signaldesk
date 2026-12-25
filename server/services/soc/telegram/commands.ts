// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 群里在工单卡片下的操作：普通回复记内部备注，/public 对外回复，/ack /resolve /close /reopen 改状态，
 * /ask 记一条 AI 追问。
 *
 * 一切入站数据都不可信，判定顺序固定：
 *   1. 定位工单：只认本渠道（chat_id 已由 inbound.channelForChat 校验）里记过的 ChatThread ——
 *      回复的是卡片根消息，或消息就在这张单独占的话题里。租户由渠道决定，不由消息内容决定
 *   2. 去重：chat_id + message_id 插一行 ChatInboundMessage，撞唯一约束就是重放，静默丢弃
 *   3. 身份：发送者必须 /bind 过；报单人角色一律不能操作
 *   4. 限流：每人每分钟 RATE_LIMIT_PER_MIN 条
 *   5. 权限：与网页端同一套 —— 按 ticketScopeWhereFor 取得到这张单才能动（网页端评论与改状态
 *      的门禁就是这一条，见 routes/tickets.ts loadTicketInScope），写入走同一个 service
 */
import { tr } from '../../../lib/locale'
import { prisma } from '../../../lib/prisma'
import { logger } from '../../../lib/logger'
import { stripNul } from '../../../lib/nul-bytes'
import { getRedisConnection } from '../../../lib/redis'
import { eventBus } from '../../../lib/event-bus'
import { CLOSURE_NOTE_MAX } from '../../closure'
import { writeAuditLog } from '../../audit'
import { ticketScopeWhereFor } from '../../access-scope'
import { changeTicketStatus, type StatusTicket } from '../../ticket-lifecycle'
import { canTransition, type TicketStatus } from '../../ticket-state-machine'
import { postTicketComment } from '../../ticket-comment-post'
import { describeOwnershipChange, loadUserNames, ownershipMetadata, type OwnershipChange } from '../../ownership-change'
import { triggerNotification } from '../../notification'
import { enqueueAutomation, buildTicketFacts } from '../../automation-events'
import { sendText, tgCall, type TgMessage } from './api'
import { allowChatReply, hintOnce } from './throttle'
import { resolveTicketOperator, shouldHintUnbound, UNBOUND_MSG } from './binding'
import { recordBotMessage, ticketOfBotMessage } from './bot-messages'
import type { TelegramChannel } from './channels'
import { CLOSURE_LABEL, commandRest, parseClosureCode, STATUS_LABEL, type ParsedCommand } from './format'

/** 必须挂在工单卡片下的命令；其余命令（/bind /status /ai_pause …）在 inbound.ts 处理 */
export const CARD_COMMANDS: ReadonlySet<string> = new Set(['public', 'ack', 'resolve', 'close', 'reopen', 'ask'])

/** 每个 SignalDesk 用户每分钟最多操作几次（普通回复也算） */
export const RATE_LIMIT_PER_MIN = 20
/** 同一个人在同一张单上同时挂着的 PENDING 追问上限 */
export const FOLLOWUP_PENDING_MAX = 3
export const ASK_QUESTION_MAX = 2000
export const REOPEN_REASON_MAX = 500

export const CMD_MSG = {
  notOnCard: '请在工单卡片下回复（回复那条工单通报消息）。',
  reporter: '报单人账号不能在群里操作工单。',
  noTicket: '你没有这张工单的权限，或工单已删除。',
  rateLimited: `操作太频繁，每分钟最多 ${RATE_LIMIT_PER_MIN} 条，请稍后再试。`,
  publicUsage: '用法：/public <对外回复内容>',
  resolveUsage: '用法：/resolve <结案码> <说明>',
  closeUsage: '用法：/close <结案码> <说明>',
  reopenUsage: '用法：/reopen <原因>',
  askUsage: '用法：/ask <问题>',
  badClosureCode:
    '结案码不对。可用：TRUE_POSITIVE、BENIGN_TRUE_POSITIVE、FALSE_POSITIVE、DUPLICATE、OPS_RESOLVED、NO_ACTION_NEEDED，' +
    '或中文：误报、真实事件、良性、重复、已恢复、无需处理。',
  noteTooLong: `说明太长，最多 ${CLOSURE_NOTE_MAX} 字。`,
  reasonTooLong: `原因太长，最多 ${REOPEN_REASON_MAX} 字。`,
  askTooLong: `问题太长，最多 ${ASK_QUESTION_MAX} 字。`,
  askLimit: `你在这张工单上已有 ${FOLLOWUP_PENDING_MAX} 个追问还没有回复，请等有结果后再问。`,
  notAssignable: '你的账号不属于这个租户，不能被指派为处理人。',
  /**
   * /ask 受理后附的提示。why：追问原文经开放接口原样交给客户侧的 AI 调查，
   * 追问里新写的账号名、主机名不会被脱敏（按客户给的说法），所以提醒用 IP 或告警里已有的对象指代。英文版在 server/lib/messages.ts
   */
  askHint: '追问请用 IP 或告警里已有的对象指代，避免写新的账号名 / 主机名（这些不会脱敏）。',
} as const

/** 操作没执行时回复的前缀，后面接具体原因 */
export const FAIL_PREFIX = '操作未执行：'
/** /ack 指派成功、状态变更失败时的前缀 */
export const ACK_ASSIGNED_ONLY_PREFIX = '已指派给你，但状态未变更：'

const STATUS_TARGET = { ack: 'IN_PROGRESS', resolve: 'RESOLVED', close: 'CLOSED', reopen: 'REOPENED' } as const

type Operator = { userId: string; name: string; role: string; assignmentGroups: string[] }

interface CardContext {
  token: string
  ch: TelegramChannel
  msg: TgMessage
  user: Operator
  ticket: StatusTicket & { assignmentGroup: string | null; source: string | null }
  /** 并进时间线 / 审计 metadata 的来源标记：网页时间线据此显示「来自 Telegram」 */
  origin: { source: 'telegram'; chatId: string; messageId: string }
}

/**
 * 回复触发的那条消息。传了 ticket 的（已经定位到工单）把回复也记进 ChatBotMessage：
 * 群里的人常常直接回复 bot 的确认，再接着操作同一张单
 */
async function reply(token: string, msg: TgMessage, text: string, ticket?: { ch: TelegramChannel; ticketId: string }) {
  // 命令回复受单群节流（throttle.ts）：超出的不回，操作本身照常生效
  if (!(await allowChatReply(String(msg.chat.id), String(msg.from?.id ?? '')))) return
  const res = await sendText(token, String(msg.chat.id), text, {
    threadId: msg.is_topic_message ? msg.message_thread_id : null,
    replyTo: msg.message_id,
  })
  if (res.ok && ticket) {
    await recordBotMessage({
      tenantId: ticket.ch.tenantId,
      channelId: ticket.ch.id,
      chatId: String(msg.chat.id),
      messageId: res.result.message_id,
      ticketId: ticket.ticketId,
    })
  }
}

/** 已定位到工单后的回复 */
function say(c: CardContext, text: string) {
  return reply(c.token, c.msg, text, { ch: c.ch, ticketId: c.ticket.id })
}

/**
 * 消息挂在哪张工单上：回复的是某张单的根消息、或 bot 在这张单下发过的任何一条（ChatBotMessage），
 * 或消息就在某张单独占的话题里。只查本渠道、本租户、本群；已结案关闭的话题也认（/reopen 就发在结案的单上）。
 */
export async function locateTicketThread(ch: TelegramChannel, msg: TgMessage) {
  const base = { tenantId: ch.tenantId, channelId: ch.id, externalChatId: String(msg.chat.id) }
  const replied = msg.reply_to_message?.message_id
  if (replied) {
    const th = await prisma.chatThread.findFirst({
      where: { ...base, rootMessageId: String(replied) },
      select: { ticketId: true },
    })
    if (th) return th
    const bot = await ticketOfBotMessage(ch.tenantId, ch.id, String(msg.chat.id), replied)
    if (bot) return bot
  }
  // 话题模式下话题里的每条消息都带 message_thread_id；指定话题（sharedThreadId）是公用的，不能按它认单
  if (msg.is_topic_message && msg.message_thread_id) {
    return prisma.chatThread.findFirst({
      where: { ...base, externalThreadId: String(msg.message_thread_id) },
      select: { ticketId: true },
    })
  }
  return null
}

/**
 * 占位去重：插入成功 = 第一次见到这条消息；撞唯一约束 = 重放（Telegram 重投、offset 丢失、换实例接手）。
 *
 * why 用数据库唯一约束而不是 Redis SETNX：重放的主要来源恰恰是 Redis —— offset 存在 Redis 里，
 * Redis 重启丢数据或主从切换时 offset 回退，同一批 update 会被再取一遍；把去重标记也放在 Redis，
 * 会和 offset 一起丢，挡不住这种重放。数据库里的行不会跟着丢。
 * why 先占位再执行（而不是写完再记）：备注、改状态各有自己的事务，没法和占位放进同一个事务；
 * 先占位的代价是「占了位、执行到一半进程崩溃」时这条消息丢失（至多一次），与 poller「先推进 offset 再处理」
 * 同一取向 —— 群里的人看不到确认消息会重发，而重复写备注、重复结案没法自动撤回。
 * 业务上失败（非法流转、无权限）也算处理过：重放不会再回一遍失败原因。
 */
export async function claimInboundMessage(tenantId: string, chatId: string, messageId: string): Promise<boolean> {
  // ON CONFLICT DO NOTHING：重放是预期内的情况，不走异常（Prisma 会把 P2002 当错误打日志）
  const res = await prisma.chatInboundMessage.createMany({
    data: [{ tenantId, channelType: 'TELEGRAM', chatId, messageId }],
    skipDuplicates: true,
  })
  return res.count === 1
}

const rateKey = (tenantId: string, userId: string, minute: number) => `soc:tg:cmd-rate:${tenantId}:${userId}:${minute}`

/**
 * 固定窗口计数（按分钟）。返回 'ok' / 'first-over'（本分钟第一次超限，回一句提示）/ 'over'（继续超限，静默）。
 * why 只在第一次超限时回复：刷屏的人每条都回一句「太频繁」，等于 bot 帮他刷屏。
 */
export async function checkRateLimit(tenantId: string, userId: string, now = Date.now()): Promise<'ok' | 'first-over' | 'over'> {
  const redis = getRedisConnection()
  const key = rateKey(tenantId, userId, Math.floor(now / 60_000))
  const n = await redis.incr(key)
  if (n === 1) await redis.expire(key, 120)
  if (n <= RATE_LIMIT_PER_MIN) return 'ok'
  return n === RATE_LIMIT_PER_MIN + 1 ? 'first-over' : 'over'
}

/**
 * 卡片下的消息（普通文本或 CARD_COMMANDS 里的命令）。cmd 为 null 表示普通文本。
 * 返回前已经在群里回复过（成功确认或失败原因），调用方不用再处理。
 */
export async function handleCardMessage(
  token: string,
  ch: TelegramChannel,
  msg: TgMessage,
  cmd: ParsedCommand | null
): Promise<void> {
  if (!msg.from || !msg.text) return
  const thread = await locateTicketThread(ch, msg)
  if (!thread) {
    // 普通聊天不是卡片回复：不打扰；命令发错地方要告诉他，但同一个人 10 分钟只提示一次
    if (cmd && (await hintOnce('not-on-card', ch.tenantId, String(msg.from.id)))) await reply(token, msg, CMD_MSG.notOnCard)
    return
  }

  const chatId = String(msg.chat.id)
  const messageId = String(msg.message_id)
  if (!(await claimInboundMessage(ch.tenantId, chatId, messageId))) return
  const rec = { ch, ticketId: thread.ticketId }

  const op = await resolveTicketOperator(ch.tenantId, String(msg.from.id))
  if (op.kind === 'unbound') {
    // 同一个人 10 分钟内只提示一次：没绑定的人在卡片下聊天，不能每句都招来一条提示
    if (await shouldHintUnbound(ch.tenantId, String(msg.from.id))) await reply(token, msg, UNBOUND_MSG, rec)
    return
  }
  if (op.kind === 'reporter') {
    await reply(token, msg, CMD_MSG.reporter, rec)
    return
  }
  const user = op.user

  const rate = await checkRateLimit(ch.tenantId, user.userId)
  if (rate !== 'ok') {
    if (rate === 'first-over') await reply(token, msg, CMD_MSG.rateLimited, rec)
    return
  }

  // 可见范围与网页端同一个函数：GROUP 模式下看不到的单子，在群里也动不了
  const ticket = await prisma.ticket.findFirst({
    where: { id: thread.ticketId, tenantId: ch.tenantId, isDeleted: false, ...(await ticketScopeWhereFor(user, ch.tenantId)) },
  })
  if (!ticket) {
    await reply(token, msg, CMD_MSG.noTicket, rec)
    return
  }

  const c: CardContext = {
    token,
    ch,
    msg,
    user,
    ticket: ticket as unknown as CardContext['ticket'],
    origin: { source: 'telegram', chatId, messageId },
  }
  // 群消息可能带 NUL（PG 的 text 列不收），去掉再写；不然这条消息占了位、写库失败，就悄无声息地丢了
  const text = stripNul(cmd ? commandRest(msg.text) : msg.text.trim())
  if (!text && !cmd) return

  switch (cmd?.name ?? null) {
    case null:
      return addComment(c, text, true)
    case 'public':
      if (!text) return void (await say(c, CMD_MSG.publicUsage))
      return addComment(c, text, false)
    case 'ack':
      return ack(c)
    case 'resolve':
    case 'close':
      return closeTicket(c, cmd!.name as 'resolve' | 'close', text)
    case 'reopen':
      return reopen(c, text)
    case 'ask':
      return ask(c, text)
    default:
      return
  }
}

// ================================================================
// 各命令
// ================================================================

async function addComment(c: CardContext, content: string, internal: boolean) {
  const { user, ticket } = c
  await postTicketComment(c.ch.tenantId, user, ticket, {
    content,
    isInternal: internal,
    timelineMetadata: c.origin,
  })
  writeAuditLog({
    tenantId: c.ch.tenantId,
    userId: user.userId,
    userName: user.name,
    type: 'TICKET_UPDATE',
    action: internal ? '通过 Telegram 添加内部备注' : '通过 Telegram 对外回复',
    description: `工单 ${ticket.ticketNumber}`,
    resourceType: 'Ticket',
    resourceId: ticket.id,
    resourceName: ticket.ticketNumber,
    metadata: c.origin,
  })
  if (internal) {
    // 普通回复记成备注后不回文字，给原消息打个表情：值班群里大部分消息是普通回复，每条都回一句确认会把
    // 群消息量翻倍、撞 Telegram 单群限流（throttle.ts）。打不上（权限、版本）就算了，不补发文字
    // maxRetries 0：429 时不在这里等 retry_after —— 这是轮询循环里同步发的，等了就把整条轮询拖住
    const r = await tgCall(
      c.token,
      'setMessageReaction',
      { chat_id: String(c.msg.chat.id), message_id: c.msg.message_id, reaction: [{ type: 'emoji', emoji: NOTE_REACTION }] },
      { maxRetries: 0 }
    )
    // 不记 chat_id（与 channels.ts 同一口径）
    if (!r.ok) logger.debug({ status: r.status, desc: r.description }, '[Telegram] 备注确认表情没打上')
    return
  }
  await say(c, `${user.name} 已对外回复 ${ticket.ticketNumber}`)
}

/**
 * 记成备注的确认表情：U+270D（写字的手），Bot API 允许的反应表情之一。
 * 用转义写：产品界面不用 emoji（tests/client/no-emoji.test.ts），这是发给 Telegram 的数据，不是界面图标
 */
export const NOTE_REACTION = '\u270D'

/** changeTicketStatus 的失败原因翻成群里看得懂的中文 */
function failReason(r: { code: string; reason: string }, from: string, to: string): string {
  if (r.code === 'INVALID_TRANSITION') return `不能从「${STATUS_LABEL[from] ?? from}」转为「${STATUS_LABEL[to] ?? to}」`
  return r.reason
}

async function setStatus(
  c: CardContext,
  to: TicketStatus,
  opts: { reason?: string; closure?: { code: string; note: string } },
  failPrefix: string = FAIL_PREFIX
) {
  const r = await changeTicketStatus(c.ch.tenantId, c.user, c.ticket, to, { ...opts, origin: c.origin })
  if (!r.ok) {
    await say(c, failPrefix + failReason(r, c.ticket.status, to))
    return false
  }
  return true
}

/** /ack：处理人设为自己 + 转处理中。先判状态机，过不去就什么都不改 */
async function ack(c: CardContext) {
  const { user, ticket } = c
  const to = STATUS_TARGET.ack
  const needStatus = ticket.status !== to
  if (needStatus && !canTransition(ticket.status, to)) {
    await say(c, FAIL_PREFIX + failReason({ code: 'INVALID_TRANSITION', reason: '' }, ticket.status, to))
    return
  }
  const needAssign = ticket.assigneeId !== user.userId
  if (!needStatus && !needAssign) {
    await say(c, `${user.name} 已在处理 ${ticket.ticketNumber}`)
    return
  }
  if (needAssign) {
    const ok = await assignSelf(c)
    if (!ok) return
  }
  if (needStatus) {
    // 状态流转按指派后的快照走：绩效计数、通知都要认新的处理人
    // 指派已经生效、状态没改成（乐观锁撞了、关单审批等）：要说清楚两件事各自的结果
    const ok = await setStatus(
      { ...c, ticket: { ...ticket, assigneeId: user.userId } },
      to,
      {},
      needAssign ? ACK_ASSIGNED_ONLY_PREFIX : FAIL_PREFIX
    )
    if (!ok) return
  }
  await say(c, `${user.name} 已认领 ${ticket.ticketNumber}，状态：${STATUS_LABEL[to]}`)
}

/**
 * 指派给自己。与网页端改负责人同一口径：只能指派给本租户在职的非报单人（routes/tickets.ts
 * assertAssigneeInTenant），时间线记 ASSIGNED（从谁转给谁），发指派通知、触发自动化与 SSE。
 * 条件更新带上读到的旧负责人：两个人同时 /ack，只有一个改得动
 */
async function assignSelf(c: CardContext): Promise<boolean> {
  const { user, ticket } = c
  const tenantId = c.ch.tenantId
  const self = await prisma.user.findFirst({
    where: { id: user.userId, tenantId, isDeleted: false, isActive: true },
    select: { id: true },
  })
  if (!self) {
    await say(c, FAIL_PREFIX + CMD_MSG.notAssignable)
    return false
  }
  const names = await loadUserNames(tenantId, [ticket.assigneeId])
  const change: OwnershipChange = {
    fromAssigneeId: ticket.assigneeId,
    fromAssigneeName: ticket.assigneeId ? names.get(ticket.assigneeId) ?? null : null,
    toAssigneeId: user.userId,
    toAssigneeName: user.name,
    fromGroup: ticket.assignmentGroup,
    toGroup: ticket.assignmentGroup,
  }
  const claimed = await prisma.$transaction(async (tx) => {
    const res = await tx.ticket.updateMany({
      where: { id: ticket.id, tenantId, isDeleted: false, assigneeId: ticket.assigneeId },
      data: { assigneeId: user.userId },
    })
    if (res.count === 0) return false
    await tx.ticketTimeline.create({
      data: {
        ticketId: ticket.id,
        action: 'ASSIGNED',
        description: describeOwnershipChange(change),
        performedById: user.userId,
        performedByName: user.name,
        metadata: { ...ownershipMetadata(change), ...c.origin },
      },
    })
    return true
  })
  if (!claimed) {
    await say(c, FAIL_PREFIX + '工单负责人已被其他人变更，请刷新后重试')
    return false
  }
  writeAuditLog({
    tenantId,
    userId: user.userId,
    userName: user.name,
    type: 'TICKET_UPDATE',
    action: '通过 Telegram 认领工单',
    description: `工单 ${ticket.ticketNumber}：${describeOwnershipChange(change)}`,
    resourceType: 'Ticket',
    resourceId: ticket.id,
    resourceName: ticket.ticketNumber,
    metadata: c.origin,
  })
  triggerNotification('TICKET_ASSIGNED', {
    id: ticket.id,
    tenantId,
    ticketNumber: ticket.ticketNumber,
    title: ticket.title,
    priority: ticket.priority,
    status: ticket.status,
    assigneeId: user.userId,
    assigneeName: user.name,
    createdById: ticket.createdById,
    actorId: user.userId,
  })
  enqueueAutomation({
    tenantId,
    trigger: 'TICKET_UPDATED',
    entityType: 'TICKET',
    entityId: ticket.id,
    facts: { ...buildTicketFacts({ ...ticket, assigneeId: user.userId }), createdById: ticket.createdById },
    depth: 0,
  })
  eventBus.emit(tenantId, {
    type: 'TICKET_UPDATED',
    payload: { ticketId: ticket.id, ticketNumber: ticket.ticketNumber, title: ticket.title, priority: ticket.priority, status: ticket.status },
  })
  return true
}

/** /resolve、/close：<结案码> <说明>，说明必填 */
async function closeTicket(c: CardContext, name: 'resolve' | 'close', text: string) {
  const usage = name === 'resolve' ? CMD_MSG.resolveUsage : CMD_MSG.closeUsage
  const m = /^(\S+)\s+([\s\S]+)$/.exec(text)
  if (!m) {
    // 只给了码没给说明，或什么都没给
    if (text && !parseClosureCode(text.split(/\s+/)[0])) return void (await say(c, FAIL_PREFIX + CMD_MSG.badClosureCode))
    return void (await say(c, usage))
  }
  const code = parseClosureCode(m[1])
  if (!code) return void (await say(c, FAIL_PREFIX + CMD_MSG.badClosureCode))
  const note = m[2].trim()
  if (note.length > CLOSURE_NOTE_MAX) return void (await say(c, FAIL_PREFIX + CMD_MSG.noteTooLong))

  const to = STATUS_TARGET[name]
  if (!(await setStatus(c, to, { closure: { code, note } }))) return
  await say(c, `${c.user.name} 已将 ${c.ticket.ticketNumber} 标记为${STATUS_LABEL[to]}（${CLOSURE_LABEL[code]}）`)
}

async function reopen(c: CardContext, reason: string) {
  if (!reason) return void (await say(c, CMD_MSG.reopenUsage))
  if (reason.length > REOPEN_REASON_MAX) return void (await say(c, FAIL_PREFIX + CMD_MSG.reasonTooLong))
  if (!(await setStatus(c, STATUS_TARGET.reopen, { reason }))) return
  await say(c, `${c.user.name} 已重新打开 ${c.ticket.ticketNumber}`)
}

/** 追问的短编号：群里回「#xxxxxxxx」，与开放接口返回的 id 对得上（id 的末 8 位） */
export function followupShortId(id: string): string {
  return id.slice(-8)
}

/**
 * /ask：只记一条 PENDING 追问，不在平台侧调 AI —— 调查由客户 Splunk 主机上的同步程序做
 * （它只能出站访问平台），拉到追问后经开放接口把回答写成评论。
 * 上限按「同一人 × 同一张单 × PENDING」计：同步程序挂了时追问只会堆积，不会无限增长
 */
async function ask(c: CardContext, question: string) {
  const { user, ticket } = c
  const tenantId = c.ch.tenantId
  if (!question) return void (await say(c, CMD_MSG.askUsage))
  if (question.length > ASK_QUESTION_MAX) return void (await say(c, FAIL_PREFIX + CMD_MSG.askTooLong))
  const pending = await prisma.ticketFollowup.count({
    where: { tenantId, ticketId: ticket.id, requesterUserId: user.userId, status: 'PENDING' },
  })
  if (pending >= FOLLOWUP_PENDING_MAX) return void (await say(c, CMD_MSG.askLimit))

  const f = await prisma.ticketFollowup.create({
    data: {
      tenantId,
      ticketId: ticket.id,
      question,
      requesterUserId: user.userId,
      requesterName: user.name,
      chatId: c.origin.chatId,
      messageId: c.origin.messageId,
    },
    select: { id: true },
  })
  await prisma.ticketTimeline.create({
    data: {
      ticketId: ticket.id,
      action: 'AI_FOLLOWUP_REQUESTED',
      description:
        tr(`${user.name} 发起 AI 追问：`, `${user.name} asked the AI a follow-up: `) +
        (question.length > 200 ? question.slice(0, 199) + '…' : question),
      performedById: user.userId,
      performedByName: user.name,
      metadata: { followupId: f.id, ...c.origin },
    },
  })
  writeAuditLog({
    tenantId,
    userId: user.userId,
    userName: user.name,
    type: 'TICKET_UPDATE',
    action: '通过 Telegram 发起 AI 追问',
    description: `工单 ${ticket.ticketNumber}，追问 ${f.id}`,
    resourceType: 'Ticket',
    resourceId: ticket.id,
    resourceName: ticket.ticketNumber,
    metadata: { followupId: f.id, ...c.origin },
  })
  // 只回受理编号与固定提示，不发「调查中」这类过程话；结果回在这条追问下
  await say(c, `已记下追问 #${followupShortId(f.id)}\n${CMD_MSG.askHint}`)
}
