// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { tr } from '../lib/locale'
import { createHash } from 'node:crypto'
import { HTTPException } from 'hono/http-exception'
import type { ParsedMail } from 'mailparser'
import { logger } from '../lib/logger'
import { stripNul } from '../lib/nul-bytes'
import { getTenantSettings } from './tenant-settings'
import { prisma } from '../lib/prisma'
import { slaAttachQueue } from '../lib/queue'
import { decryptSecret } from '../lib/secret-box'
import { generateTicketNumber } from '../lib/ticket-number'
import { afterTicketCreated, changeTicketStatus, type StatusTicket } from './ticket-lifecycle'
import { createTicketComment } from './ticket-comment'
import { mailHostError, mailLookup } from '../lib/outbound-url'
import { mailAuthVerdict } from './mail-reply'
import { buildTicketFacts, enqueueAutomation } from './automation-events'
import { triggerNotification } from './notification'

/**
 * 邮件建单（inbound email → ticket）：轮询 IMAP 收件箱，把新邮件变成工单，
 * 把带工单号的回信追加成评论。
 *
 * why 这个文件里绝大多数代码是「不建单」的逻辑：邮件建单的经典事故不是建不出单，
 * 是建出太多单 —— 系统发确认信 → 对方休假自动回复 → 又建一单 → 又发确认，
 * 一夜之间几千张工单。所有拦截判断集中在 decideMailAction 这一个不碰 IO 的
 * 纯函数里，因为那是全部风险所在，必须能被单测穷举。
 */

export const INBOUND_MAIL_JOB = 'inbound-mail-poll'
export const INBOUND_MAIL_SCHEDULER_ID = 'inbound-mail:poll'

/** 轮询间隔（分钟），默认 2 分钟 */
export function inboundPollMinutes(): number {
  const raw = Number(process.env.INBOUND_MAIL_POLL_MINUTES)
  return Number.isFinite(raw) && raw > 0 ? raw : 2
}

/** 正文入库上限。邮件正文可以是几 MB 的引用堆叠，全量落库既撑爆列表页也没人看。 */
const MAX_BODY_LEN = 10_000

/** 单次轮询最多处理的邮件数 —— 积压几千封时不要在一个 job 里跑到超时 */
const MAX_PER_POLL = 50

// ================================================================
// 纯决策（无 IO，全部风险都在这里）
// ================================================================

/** 决策函数的输入：一封邮件里所有会影响「怎么处理」的头，全部小写化前的原值 */
export interface InboundMailHeaders {
  messageId?: string | null
  subject?: string | null
  fromAddress?: string | null
  returnPath?: string | null
  autoSubmitted?: string | null
  autoResponseSuppress?: string | null
  precedence?: string | null
  listId?: string | null
  /** X-Autoreply / X-Autorespond / X-Auto-Reply 任一非空（非标准但常见的自动回复标记） */
  autoReplyHeader?: string | null
}

export interface MailDecisionContext {
  /** 本租户所有邮件通道的发件地址。系统自己发出的信绝不能再被自己收进来建单。 */
  selfAddresses: string[]
  /** 设置 → 通用 → 允许的邮箱域名。空 = 不限制。只拦新建单，回信追加评论不受它约束 */
  allowedDomains?: string[]
}

export type MailDecision =
  | { action: 'create' }
  /** autoReply：休假自动回复 / 退信类。落内部评论、不重开、不当成报单人发言 */
  | { action: 'comment'; ticketNumber: string; autoReply?: true }
  | { action: 'ignore'; reason: string }

/**
 * 主题里的工单号。
 *
 * why 用主题匹配而不是 In-Reply-To / References：那两个头在真实世界里非常不可靠，
 * Outlook 网页版、部分手机客户端、经过工单系统转发的邮件都会丢掉它们，
 * 结果就是每一次回信都新建一张单。主题里的 `[TKT-...]` 是人和客户端都会原样
 * 带上的东西（前缀 Re:/转发 都不影响），这才是能跑通闭环的锚点。
 *
 * 格式与 lib/ticket-number.ts 的 generateTicketNumber 对齐：TKT-YYYYMM-NNNNNN。
 * 序号用 {6,}：padStart(6) 只保证下限，一个租户单月超过 99 万张单时会变 7 位。
 */
const TICKET_NUMBER_RE = /\bTKT-\d{6}-\d{6,}\b/

/**
 * 自动回复 / 退信的主题前缀，允许出现在 Re: / 回复: 之后（「Re: Automatic reply: ...」很常见）。
 * 后面必须跟冒号、括号、空白或结尾 —— 「Auto-Reply 功能坏了」这种真人报单的主题不误伤。
 */
const AUTO_REPLY_SUBJECT_RE =
  /^\s*(?:(?:re|fw|fwd|aw|sv|回复|答复|转发)\s*[:：]\s*)*(?:automatic reply|auto[- ]?reply|auto[- ]?response|autoreply|out of (?:the )?office|自动回复|自动答复|undeliverable|undelivered mail|delivery status notification|delivery failure|mail delivery failed|无法投递|退信)\s*(?:[:：(（[]|$)/i

export function isAutoReplySubject(subject: string | null | undefined): boolean {
  return AUTO_REPLY_SUBJECT_RE.test(subject ?? '')
}

/** 退信 / 系统信箱的本地部分。这些地址发来的东西回复它只会再弹一次。 */
const DAEMON_LOCAL_PARTS = new Set(['mailer-daemon', 'postmaster'])

function localPart(addr: string): string {
  return addr.split('@')[0] ?? ''
}

/**
 * 决定一封信怎么处理。纯函数，不查库不发包。
 *
 * 判定顺序是有讲究的：先排除「这封信根本不该进来」（自己发的、退信、自动回复），
 * 再谈它属于哪张单。反过来的话，一封主题带工单号的休假自动回复会被追加成评论，
 * 而评论会再触发一封通知邮件 —— 循环照样成立，只是换成了评论刷屏。
 */
export function decideMailAction(
  mail: InboundMailHeaders,
  ctx: MailDecisionContext
): MailDecision {
  const from = (mail.fromAddress ?? '').trim().toLowerCase()

  // 1. 系统自己的发件地址 —— 通知邮件被投递回收件箱（转发规则配错、
  //    发件箱与收件箱是同一个账号）时的第一道闸
  if (from && ctx.selfAddresses.some((a) => a.trim().toLowerCase() === from)) {
    return { action: 'ignore', reason: 'self-sent: 发件人是本系统的发件地址' }
  }

  // 2. 退信。空 Return-Path（`<>`）是 RFC 规定的退信标志；
  //    发件人为空的信没有人可以回复，建单只会留下一张没法处置的孤儿单。
  if ((mail.returnPath ?? '').trim() === '<>') {
    return { action: 'ignore', reason: 'bounce: Return-Path 为空（退信）' }
  }
  if (!from) {
    return { action: 'ignore', reason: 'bounce: 发件人为空' }
  }
  if (DAEMON_LOCAL_PARTS.has(localPart(from))) {
    return { action: 'ignore', reason: `bounce: 发件人是 ${localPart(from)}` }
  }

  // 3. Auto-Submitted（RFC 3834）。值不是 no 就是自动生成的信。
  //    值形如 `auto-replied; owner=x`，只取分号前的部分。
  const autoSubmitted = (mail.autoSubmitted ?? '').split(';')[0]?.trim().toLowerCase()
  if (autoSubmitted && autoSubmitted !== 'no') {
    return { action: 'ignore', reason: `auto: Auto-Submitted=${autoSubmitted}` }
  }

  // 4. X-Auto-Response-Suppress（Exchange 系）。发件方在明说「别回我」，
  //    而建单必然伴随一封确认信 —— 照它的意思办就是不处理。
  if ((mail.autoResponseSuppress ?? '').trim()) {
    return { action: 'ignore', reason: 'auto: 带 X-Auto-Response-Suppress' }
  }

  // 5. Precedence: bulk / auto_reply / list —— 群发与自动回复的老约定
  const precedence = (mail.precedence ?? '').trim().toLowerCase()
  if (precedence && ['bulk', 'auto_reply', 'auto-reply', 'list', 'junk'].includes(precedence)) {
    return { action: 'ignore', reason: `auto: Precedence=${precedence}` }
  }

  // 6. 邮件列表。收件箱订阅了某个列表时，列表里的每一封信都会被当成报单。
  if ((mail.listId ?? '').trim()) {
    return { action: 'ignore', reason: 'list: 带 List-Id（邮件列表）' }
  }

  /*
   * 6.5 非标准的自动回复标记（X-Autoreply 系列头、「Automatic reply / 自动回复 / Undeliverable」主题）。
   * why 不像上面那样直接丢：这些头 / 主题不像 Auto-Submitted 那样有 RFC 背书，误判的代价更高；
   * 而且「对方在休假、地址已失效」本身是分析员需要知道的信息。带工单号就落成内部评论（不重开、
   * 不算客户发言，也就不会触发任何发给对方的邮件，循环不成立）；不带工单号的不建单。
   */
  const autoReply = Boolean((mail.autoReplyHeader ?? '').trim()) || isAutoReplySubject(mail.subject)

  // 7. 主题带工单号 → 追加评论
  const matched = TICKET_NUMBER_RE.exec(mail.subject ?? '')
  if (matched) {
    return autoReply
      ? { action: 'comment', ticketNumber: matched[0], autoReply: true }
      : { action: 'comment', ticketNumber: matched[0] }
  }
  if (autoReply) {
    return { action: 'ignore', reason: 'auto: 自动回复 / 退信（X-Autoreply 头或主题前缀）' }
  }

  // 8. 域名白名单：陌生域名发来的新单不建，但留 ignored 记录可查
  const allowed = ctx.allowedDomains ?? []
  if (allowed.length > 0) {
    const domain = from.split('@')[1] ?? ''
    if (!allowed.includes(domain)) {
      return { action: 'ignore', reason: `domain: 发件域名 ${domain || '(空)'} 不在允许列表` }
    }
  }

  return { action: 'create' }
}

/**
 * 邮件缺 Message-ID 时的替代键。
 *
 * why 不直接忽略这类信：Message-ID 不是强制头，少数客户端和网关确实不写。
 * 但没有它就没有幂等键 —— IMAP 在标记已读前崩掉，下一轮会重新拉到同一封。
 * 用「发件人 + 主题 + 日期」的哈希当键：同一封信重复拉取算出同一个键，
 * 幂等仍然成立；两封内容完全一样的不同信被误判成同一封是可接受的代价
 * （宁可少建一张，不可无限建单）。
 */
export function fallbackMessageId(mail: {
  fromAddress?: string | null
  subject?: string | null
  date?: Date | null
}): string {
  const seed = `${mail.fromAddress ?? ''}|${mail.subject ?? ''}|${mail.date?.toISOString() ?? ''}`
  return `no-msgid:${createHash('sha256').update(seed).digest('hex').slice(0, 32)}`
}

/**
 * HTML 降级成纯文本。只在没有 text/plain 时用。
 * 输入是任何人都能寄来的邮件，正则必须是线性的：未闭合的 script / style 一次吃到结尾，
 * 标签里不许再出现 <。否则一封几百 KB 全是 < 的信就能把事件循环占住几分钟。
 * 结束标签按浏览器的规则认：</style > 这样带空白的也算，认不出来后面的正文会被整段吃掉。
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)(?=[\s/>])[\s\S]*?(?:<\/\1(?=[\s/>])[^<>]*>|$)/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^<>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function truncateBody(text: string): string {
  return text.length <= MAX_BODY_LEN ? text : text.slice(0, MAX_BODY_LEN) + '…'
}

// ================================================================
// 落地（IO）
// ================================================================

/** 解析后的一封信，decideMailAction 的输入再加上正文 */
export interface ParsedInboundMail extends InboundMailHeaders {
  fromName?: string | null
  date?: Date | null
  body: string
  /**
   * 全部 Authentication-Results，一条一行（authResultsOf）。哪条可信由收件箱的 trustedAuthservId 决定，
   * 而它可能在邮件到达之后才配 —— 所以全存，判定推迟到用的时候（mail-reply.ts mailAuthVerdict）
   */
  authResults?: string | null
}

/**
 * 本租户所有启用中的邮件通道的发件地址。
 *
 * why 每次轮询都查一遍而不缓存：这是循环防护的关键输入，管理员刚改完发件地址
 * 就应该立刻生效。一次轮询查一行配置的成本远小于「缓存没过期导致继续循环建单」。
 */
async function selfAddresses(tenantId: string): Promise<string[]> {
  const channels = await prisma.notificationChannel.findMany({
    where: { tenantId, type: 'EMAIL', enabled: true },
    select: { config: true },
  })
  return channels
    .map((c) => (c.config as { fromAddress?: string } | null)?.fromAddress)
    .filter((a): a is string => typeof a === 'string' && a.length > 0)
}

/** 记一条处理结果。幂等靠 (tenantId, messageId) 唯一约束，重复写直接吞掉。 */
async function record(entry: {
  tenantId: string
  mailboxId: string
  messageId: string
  subject?: string | null
  fromAddr?: string | null
  authResults?: string | null
  outcome: 'created' | 'commented' | 'ignored'
  ticketId?: string | null
  reason?: string | null
}): Promise<void> {
  try {
    // 处理失败时的 reason 里带着原始报错文本，可能含 NUL；留痕写不进去这封信会一直卡在未读
    await prisma.processedInboundMail.create({ data: stripNul(entry) })
  } catch (err) {
    // P2002 = 另一个并发轮询已经记过这封信。参考 routes/alerts.ts 告警去重：
    // 真正的不变量在数据库唯一约束上，先查后写只是快路径。
    if ((err as { code?: string })?.code !== 'P2002') throw err
  }
}

/**
 * 按邮件建一张工单。
 *
 * 下游链路照抄 services/recurring-ticket.ts 的 createTicketFromRule ——
 * 工单号 → SLA 挂载 → 自动分派 → 通知 → 自动化规则。邮件报的单和手工报的单
 * 在系统里必须是同一种东西，少挂一条就意味着「邮件来的单不走 SLA」。
 *
 * AI 分诊与自动分派走 afterTicketCreated：邮件正文是自由文本，正是分诊的用武之地。
 */
async function createTicketFromMail(
  mailbox: { id: string; tenantId: string; templateId: string | null; defaultPriority: string },
  mail: ParsedInboundMail
): Promise<string> {
  const tenantId = mailbox.tenantId

  // 模板可选：配了就用模板的分类/标签打底，没配就是一张纯邮件单
  const template = mailbox.templateId
    ? await prisma.ticketTemplate.findFirst({
        where: { id: mailbox.templateId, tenantId, isActive: true },
      })
    : null

  const defaults = (template?.defaultValues ?? {}) as {
    priority?: string
    category?: string
    tags?: string[]
  }

  const ticketNumber = await generateTicketNumber(tenantId)
  const fromAddr = mail.fromAddress ?? ''

  /*
   * 发件人匹配不到本租户的 User 时：**照样建单**，把邮件地址记进 customerName，
   * 不去凭空造一个账号。
   *
   * why 不硬造账号：报单人往往是外部客户、供应商、或者用私人邮箱发信的同事。
   * 自动建 User 会让用户表被邮件地址污染（还牵扯默认角色、许可证席位、
   * SSO 用户重名合并），而这些都是为了一个可能只发一次信的地址。
   * why 也不丢弃：丢弃就等于「我发了邮件没建单」，而这正是邮件建单最怕的黑洞。
   * createdById 留空、customerName 记地址，工单照样能被处置和回信。
   */
  // 邮箱大小写不敏感：客户端常把 Alice@Corp.com 和 alice@corp.com 混着发
  const reporter = fromAddr
    ? await prisma.user.findFirst({
        where: { tenantId, email: { equals: fromAddr, mode: 'insensitive' }, isActive: true },
        select: { id: true, name: true },
      })
    : null

  const displayName = mail.fromName?.trim() || fromAddr
  const subject = (mail.subject ?? '').trim()

  const ticket = await prisma.ticket.create({
    data: {
      tenantId,
      ticketNumber,
      // Ticket.title/description 非空；空主题/空正文的信也得建得出来
      title: subject || `邮件报单 - ${displayName}`,
      description: mail.body || subject || '(邮件正文为空)',
      priority: (defaults.priority || mailbox.defaultPriority || 'P3') as never,
      source: 'CUSTOMER',
      status: 'NEW',
      category: defaults.category ?? template?.category,
      tags: defaults.tags ?? [],
      customFields: {},
      templateId: template?.id,
      createdById: reporter?.id,
      customerName: reporter?.name ?? fromAddr,
      currentLevel: 'L1',
      timeline: {
        create: {
          action: 'CREATED',
          description: tr(`工单由邮件建单创建，来自 ${fromAddr}`, `Created from an email sent by ${fromAddr}`),
          performedByName: reporter?.name ?? displayName,
        },
      },
    },
    include: { assignee: { select: { id: true, name: true, avatar: true } } },
  })

  await slaAttachQueue.add('attach', { ticketId: ticket.id, tenantId })

  await afterTicketCreated(ticket.id, tenantId)

  triggerNotification('TICKET_CREATED', {
    id: ticket.id,
    tenantId,
    ticketNumber: ticket.ticketNumber,
    title: ticket.title,
    priority: ticket.priority,
    status: ticket.status,
    description: ticket.description,
    assigneeId: ticket.assigneeId ?? undefined,
    assigneeName: ticket.assignee?.name,
  })

  enqueueAutomation({
    tenantId,
    trigger: 'TICKET_CREATED',
    entityType: 'TICKET',
    entityId: ticket.id,
    facts: buildTicketFacts(ticket),
    depth: 0,
  })

  return ticket.id
}

/** 发件地址 / 显示名的长度上限：RFC 5321 地址最长 320 字符；显示名同样截，免得一封畸形邮件把作者名、时间线撑爆 */
const SENDER_MAX = 320

function clipSender<T extends { fromAddress?: string | null; fromName?: string | null }>(mail: T): T {
  return {
    ...mail,
    fromAddress: mail.fromAddress ? mail.fromAddress.slice(0, SENDER_MAX) : mail.fromAddress,
    fromName: mail.fromName ? mail.fromName.slice(0, SENDER_MAX) : mail.fromName,
  }
}

/**
 * 回信的发件人是不是这张单的报单人。邮箱比较大小写不敏感。
 *  - 单子由本租户报单人（CUSTOMER_USER）提交：发件地址必须正是他的邮箱，才挂 authorId（门户显示「我」）；
 *    内部人员的地址不算 —— 分析员要回复客户应在系统里回，冒充分析员地址的信更不能当成服务台发言
 *  - 单子由邮件建单、发件人不是本租户用户（createdById 为空）：与建单那封信的发件地址相同的回信算。
 *    认 ProcessedInboundMail 的建单记录而不是 customerName —— customerName 可以被编辑，
 *    出站回信（services/mail-reply.ts）也只发给这个地址，两边必须是同一个来源
 * 其余都不算。
 */
async function mailFromRequester(
  tenantId: string,
  ticket: { id: string; createdById: string | null },
  fromAddress: string | null | undefined
): Promise<{ isRequester: boolean; userId: string | null }> {
  const addr = fromAddress?.trim().toLowerCase()
  if (!addr) return { isRequester: false, userId: null }
  if (ticket.createdById) {
    const creator = await prisma.user.findFirst({
      where: { id: ticket.createdById, tenantId, role: 'CUSTOMER_USER' },
      select: { id: true, email: true },
    })
    return creator && creator.email.toLowerCase() === addr
      ? { isRequester: true, userId: creator.id }
      : { isRequester: false, userId: null }
  }
  const origin = await prisma.processedInboundMail.findFirst({
    where: { tenantId, ticketId: ticket.id, outcome: 'created' },
    orderBy: { createdAt: 'asc' },
    select: { fromAddr: true },
  })
  return { isRequester: (origin?.fromAddr ?? '').trim().toLowerCase() === addr, userId: null }
}

/**
 * 处理一封已解析的邮件。返回落库的处理结果。
 *
 * 幂等：先按 (tenantId, messageId) 查一次（快路径），写入靠唯一约束兜底并发。
 * IMAP 在标记已读之前崩掉，下一轮必然重新拉到同一封信 —— 没有这一层，
 * 一次 worker 崩溃就是一批重复工单。
 */
export async function processInboundMail(
  mailbox: {
    id: string
    tenantId: string
    templateId: string | null
    defaultPriority: string
    trustedAuthservId?: string | null
  },
  rawMail: ParsedInboundMail,
  ctx: MailDecisionContext
): Promise<{ outcome: 'created' | 'commented' | 'ignored'; ticketId?: string; reason?: string }> {
  const tenantId = mailbox.tenantId
  // 邮件里的 NUL（二进制附件误判成正文、截断的编码）Postgres 存不了：不剥的话建单失败，
  // 这封信只能记 ignored 跳过 —— 等于丢了客户的报单。剥掉一个不可见字符照常建单
  const mail = clipSender(stripNul(rawMail))
  const messageId = mail.messageId?.trim() || fallbackMessageId(mail)

  const seen = await prisma.processedInboundMail.findFirst({
    where: { tenantId, messageId },
    select: { outcome: true, ticketId: true },
  })
  if (seen) {
    return { outcome: seen.outcome as 'created', ticketId: seen.ticketId ?? undefined, reason: 'duplicate' }
  }

  const decision = decideMailAction(mail, ctx)

  if (decision.action === 'ignore') {
    // 忽略也要落一条：否则「我发了邮件为什么没建单」这个问题永远查不清，
    // 只能靠人去翻 IMAP 收件箱猜。reason 就是给排错用的。
    await record({
      tenantId,
      mailboxId: mailbox.id,
      messageId,
      subject: mail.subject,
      fromAddr: mail.fromAddress,
      authResults: mail.authResults?.slice(0, AUTH_RESULTS_MAX) ?? null,
      outcome: 'ignored',
      reason: decision.reason,
    })
    return { outcome: 'ignored', reason: decision.reason }
  }

  if (decision.action === 'comment') {
    const ticket = await prisma.ticket.findFirst({
      where: { ticketNumber: decision.ticketNumber, tenantId, isDeleted: false },
      select: {
        id: true, ticketNumber: true, title: true, priority: true, status: true,
        assigneeId: true, createdById: true, customerId: true, customerName: true,
        createdAt: true, slaStatus: true,
      },
    })
    /*
     * 工单号在本租户查不到（属于别的租户、已被删除、或者对方手打错了）→ 降级建新单。
     *
     * why 不忽略：那封信是真人写的真实诉求，只是引用的编号不对。忽略等于把一个
     * 客户的请求静默扔掉。建新单最差也只是多一张可以合并的单。
     * why 绝不跨租户去找：那是横向越权 —— 别的租户的工单号在本租户就是不存在。
     */
    if (ticket) {
      const content = mail.body || '(邮件正文为空)'
      const authorName = mail.fromName?.trim() || mail.fromAddress || 'unknown'
      // 自动回复不算报单人发言：即便来自原始发件人，也不对外、不重开、不通知报单人
      const autoReply = decision.autoReply === true
      const claimed = autoReply
        ? { isRequester: false, userId: null }
        : await mailFromRequester(tenantId, ticket, mail.fromAddress)
      // 地址对得上、但可信收件服务器判定认证没过：多半是冒充报单人，按非报单人处理。
      // 没配可信服务器标识时无从判断（unverifiable），照旧按地址认 —— 否则没配的部署全都收不到客户回信
      const spoofed =
        claimed.isRequester &&
        mailAuthVerdict(mail.authResults, mailbox.trustedAuthservId, mail.fromAddress ?? '') === 'fail'
      const requester = spoofed ? { isRequester: false, userId: null } : claimed
      /*
       * 只有本单报单人的回信才算客户发言：对外评论、可重开已结案的单。
       * 其他人（转发链上的同事、抄送的第三方、伪造成分析员地址的信）一律落内部评论：
       * 发件地址是可以伪造的，按地址挂 authorId 的话，冒充分析员的信在门户里会显示成「服务台」的回复。
       * 内部评论由分析员看过再决定是否转述给客户；也不重开已结案的单 —— 不是报单人说的「没解决」，
       * 不能替他把单子翻回来，只通知负责人去看。
       */
      const comment = await createTicketComment(tenantId, {
        ticketId: ticket.id,
        content,
        authorId: requester.userId,
        authorName,
        isInternal: !requester.isRequester,
      })
      // 评论表没有「来源」列（不为此加迁移）：来源记在时间线上，metadata.commentId 指回评论。
      // 内部视图据此给评论标「来自邮件：地址」—— authorName 只是信里自报的显示名，冒充同事的信不能看起来像同事写的
      await prisma.ticketTimeline.create({
        data: {
          ticketId: ticket.id,
          action: 'EMAIL_REPLIED',
          description: autoReply
            ? tr(`收到自动回复 / 退信：${mail.fromAddress ?? ''}（已存为内部评论）`, `Automatic reply or bounce received: ${mail.fromAddress ?? ''} (saved as an internal comment)`)
            : spoofed
              ? tr(
                  `收到邮件回信：${mail.fromAddress ?? ''}（发件人认证未通过，或邮件服务器没有给出认证结果，无法确认是本人，已存为内部评论）`,
                  `Email reply received: ${mail.fromAddress ?? ''} (sender authentication failed or the mail server gave no result, so the sender is unconfirmed; saved as an internal comment)`
                )
              : requester.isRequester
              ? tr(`收到报单人邮件回信：${mail.fromAddress ?? ''}`, `Email reply received from the requester: ${mail.fromAddress ?? ''}`)
              : tr(`收到邮件回信：${mail.fromAddress ?? ''}（不是本单报单人，已存为内部评论）`, `Email reply received: ${mail.fromAddress ?? ''} (not the requester of this ticket; saved as an internal comment)`),
          performedByName: authorName,
          isAutomatic: true,
          metadata: { commentId: comment.id, from: mail.fromAddress ?? null, fromRequester: requester.isRequester, ...(autoReply ? { autoReply: true } : {}), ...(spoofed ? { authFailed: true } : {}) },
        },
      })
      // 已结案（RESOLVED / CLOSED）的单收到报单人回信 → 重开：客户在结案后还回信，
      // 就是「没解决」，只落一条评论没人会再看。走 changeTicketStatus 同一条链路
      // （乐观锁、时间线、审计、自动化、SSE）；抢不到锁或状态机不允许就只留评论，
      // 不让一封邮件的处理因此失败。
      let status = ticket.status
      if (requester.isRequester && (ticket.status === 'RESOLVED' || ticket.status === 'CLOSED')) {
        const reopened = await changeTicketStatus(
          tenantId,
          { userId: null, name: authorName },
          ticket as StatusTicket,
          'REOPENED',
          // origin 标出来源：状态通报里操作人写「客户邮件回信」，不把发件人的名字 / 邮箱发进群
          { reason: tr('客户邮件回信', 'Customer replied by email'), origin: { source: 'mail_reply' } }
        )
        if (reopened.ok) status = 'REOPENED'
        else logger.warn({ ticketId: ticket.id, reason: reopened.reason }, '[InboundMail] 回信重开失败，仅追加评论')
      }
      // 与手工评论同一条通知链路：客户回信落成评论却没人收到通知，等于没回。
      // 机器触发不传 actorId（见 notification.ts TicketContext）。
      // 内部评论不能通知到报单人（内容他看不到）：不传 createdById，只发负责人与关注人
      triggerNotification('TICKET_COMMENTED', {
        id: ticket.id,
        tenantId,
        ticketNumber: ticket.ticketNumber,
        title: ticket.title,
        priority: ticket.priority,
        status,
        assigneeId: ticket.assigneeId,
        createdById: requester.isRequester ? ticket.createdById : null,
      }, { authorName, commentPreview: content })
      await record({
        tenantId,
        mailboxId: mailbox.id,
        messageId,
        subject: mail.subject,
        fromAddr: mail.fromAddress,
        authResults: mail.authResults?.slice(0, AUTH_RESULTS_MAX) ?? null,
        outcome: 'commented',
        ticketId: ticket.id,
      })
      return { outcome: 'commented', ticketId: ticket.id }
    }
  }

  const ticketId = await createTicketFromMail(mailbox, mail)
  await record({
    tenantId,
    mailboxId: mailbox.id,
    messageId,
    subject: mail.subject,
    fromAddr: mail.fromAddress,
    authResults: mail.authResults?.slice(0, AUTH_RESULTS_MAX) ?? null,
    outcome: 'created',
    ticketId,
    reason: decision.action === 'comment' ? '主题工单号在本租户不存在，已新建' : null,
  })
  return { outcome: 'created', ticketId }
}

// ================================================================
// IMAP
// ================================================================

export interface ImapCredentials {
  host: string
  port: number
  secure: boolean
  username: string
  password: string
}

/**
 * 建一个 IMAP 客户端。
 *
 * logger: false 是硬要求 —— ImapFlow 默认把整个 IMAP 会话（含 LOGIN 明文口令）
 * 打进 stdout。
 */
async function connect(creds: ImapCredentials) {
  // 字面 IP 在这里判；主机名由 lookup 对实际要连的地址再判一次
  const blocked = await mailHostError(creds.host, 'IMAP')
  if (blocked) throw new Error(blocked)
  const { ImapFlow } = await import('imapflow')
  const client = new ImapFlow({
    host: creds.host,
    port: creds.port,
    secure: creds.secure,
    auth: { user: creds.username, pass: creds.password },
    logger: false,
    // tls 选项会并进 net / tls 的 connect 参数，明文连接同样生效
    tls: { ...mailLookup },
  })
  await client.connect()
  return client
}

/** Authentication-Results 落库上限：最多 MAX_AUTH_HEADERS 条、每条 1000 字符 */
const MAX_AUTH_HEADERS = 5
const AUTH_RESULTS_MAX = MAX_AUTH_HEADERS * 1001

/**
 * 多值头（mailparser 给数组）全部取出，一条一行。条目内的折行压成空格，换行只用作条目分隔。
 * 一封信头部堆几十条是攻击者干的事（想把真实那条挤出去）；只留最上面几条，真实那条离收件方最近，在最上面
 */
export function authResultsOf(v: unknown): string | null {
  const items = (Array.isArray(v) ? v : [v])
    .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    .slice(0, MAX_AUTH_HEADERS)
    // 先截断再替换：头是外来的，这条正则遇到很长的空白串会按平方增长
    .map((x) => x.slice(0, 2000).replace(/\s*[\r\n]+\s*/g, ' ').trim().slice(0, 1000))
  return items.length ? items.join('\n') : null
}

/** 测试连接。只连、只开一次信箱，不动任何邮件。 */
export async function testMailboxConnection(
  creds: ImapCredentials,
  folder: string
): Promise<{ ok: true; total: number }> {
  const client = await connect(creds)
  try {
    const box = await client.mailboxOpen(folder, { readOnly: true })
    return { ok: true, total: box.exists }
  } finally {
    await client.logout().catch(() => {})
  }
}

/**
 * 拉取并处理一个邮箱的未读邮件。返回本轮各结果的计数。
 *
 * why 用「未读」当游标而不是记 UID：客户可能同时用邮件客户端看这个信箱，
 * 也可能重建信箱导致 UID 全变。已读标记是所有 IMAP 服务端都支持、
 * 且人类肉眼可核对的状态。真正的幂等不靠它，靠 ProcessedInboundMail。
 */
export async function pollMailbox(mailboxId: string, tenantId: string): Promise<{
  created: number
  commented: number
  ignored: number
} | null> {
  const mailbox = await prisma.inboundMailbox.findFirst({
    where: { id: mailboxId, tenantId, enabled: true },
  })
  if (!mailbox) return null

  const stats = { created: 0, commented: 0, ignored: 0 }

  try {
    const ctx: MailDecisionContext = {
      selfAddresses: await selfAddresses(tenantId),
      allowedDomains: (await getTenantSettings(tenantId)).allowedEmailDomains,
    }
    const { simpleParser } = await import('mailparser')
    const client = await connect({
      host: mailbox.host,
      port: mailbox.port,
      secure: mailbox.secure,
      username: mailbox.username,
      password: decryptSecret(mailbox.password),
    })

    try {
      const lock = await client.getMailboxLock(mailbox.folder)
      try {
        // 先 search 出 UID 列表再逐封 fetchOne：imapflow 在 fetch 的 for-await 流还没走完时
        // 不允许再发别的命令，处理完一封紧接着 messageFlagsAdd 会报 "Connection not available"，
        // 整轮 502、这封信永远标不上已读、下一轮又从它开始（本机 GreenMail 实测，真 IMAP 同理）。
        const unseen = (await client.search({ seen: false }, { uid: true })) || []
        const uids = Array.isArray(unseen) ? unseen.slice(0, MAX_PER_POLL) : []
        for (const uid of uids) {
          const msg = await client.fetchOne(String(uid), { source: true, uid: true }, { uid: true })
          if (!msg || !msg.source) continue

          // simpleParser 的类型声明带 callback 重载，直接 await 会得到 void &
          // Promise<ParsedMail>。收窄成 Promise 版本，而不是把 parsed 放成 any。
          const parse = simpleParser as (s: Buffer) => Promise<ParsedMail>
          const parsed = await parse(msg.source)
          const header = (name: string) => {
            const v = parsed.headers.get(name)
            return typeof v === 'string' ? v : null
          }
          const from = parsed.from?.value?.[0]

          const mail: ParsedInboundMail = {
            messageId: parsed.messageId,
            subject: parsed.subject,
            fromAddress: from?.address ?? null,
            fromName: from?.name ?? null,
            date: parsed.date ?? null,
            returnPath: header('return-path'),
            autoSubmitted: header('auto-submitted'),
            autoResponseSuppress: header('x-auto-response-suppress'),
            precedence: header('precedence'),
            listId: parsed.headers.get('list-id') ? 'yes' : null,
            autoReplyHeader: header('x-autoreply') || header('x-autorespond') || header('x-auto-reply'),
            authResults: authResultsOf(parsed.headers.get('authentication-results')),
            body: truncateBody(
              (parsed.text ?? '').trim() || htmlToText(typeof parsed.html === 'string' ? parsed.html : '')
            ),
            /*
             * 附件本版**不落地**。取舍理由：附件要走 services/assets.ts 的对象存储、
             * 要限大小/类型、要防病毒，是独立一块工作量；而邮件建单没有附件也已经
             * 完整可用（正文里的信息才是工单内容）。代价是客户随信发来的截图会丢，
             * 这一条写在交付报告和设置页说明里，不是被忘掉的。
             */
          }

          try {
            const result = await processInboundMail(mailbox, mail, ctx)
            if (result.reason !== 'duplicate') stats[result.outcome]++
          } catch (err) {
            // 一封信处理失败（模板被删、正文撞库错误）不能中断整轮：不标已读的话
            // 下一轮又从这封信开始再失败，这个邮箱就被一封毒信永久堵死。
            // 先落一条 ignored 留痕再标已读；留痕本身失败（库不可用）就原样抛出，
            // 这封信保持未读等下一轮，因为这种错误不是这封信的问题。
            const reason = err instanceof Error ? err.message : String(err)
            logger.error({ err: reason, messageId: mail.messageId }, '[InboundMail] 邮件处理失败，已跳过')
            await record({
              tenantId,
              mailboxId: mailbox.id,
              messageId: mail.messageId?.trim() || fallbackMessageId(mail),
              subject: mail.subject,
              fromAddr: mail.fromAddress,
              outcome: 'ignored',
              reason: `处理失败: ${reason}`.slice(0, 500),
            })
            stats.ignored++
          }

          // 标记已读放在处理成功之后：先标记再处理的话，处理中崩掉这封信就永远
          // 不会被再拉到（未读游标已经走过去了）。反过来最差是重复拉取，
          // 而重复拉取有 ProcessedInboundMail 兜着。
          await client.messageFlagsAdd({ uid: msg.uid }, ['\\Seen'], { uid: true })
        }
      } finally {
        lock.release()
      }
    } finally {
      await client.logout().catch(() => {})
    }

    await prisma.inboundMailbox.updateMany({
      where: { id: mailbox.id, tenantId },
      data: {
        lastPolledAt: new Date(),
        lastError: null,
        totalCreated: { increment: stats.created },
      },
    })
    return stats
  } catch (err) {
    // 失败原因落进 lastError：worker 那侧只有一行日志，运维真正会看的是
    // 设置页上那个邮箱的红字（口令过期、证书过期、信箱名写错都长这样）
    const message = err instanceof Error ? err.message : String(err)
    await prisma.inboundMailbox
      .updateMany({
        where: { id: mailbox.id, tenantId },
        data: { lastPolledAt: new Date(), lastError: stripNul(message) },
      })
      .catch(() => {})
    throw new HTTPException(502, { message: `邮箱拉取失败: ${message}` })
  }
}

/** 轮询所有启用中的邮箱。worker 的 tick 入口。 */
export async function pollAllMailboxes(): Promise<void> {
  const boxes = await prisma.inboundMailbox.findMany({
    where: { enabled: true },
    select: { id: true, tenantId: true, name: true },
  })
  for (const box of boxes) {
    await pollMailbox(box.id, box.tenantId).catch((err) =>
      // 一个邮箱连不上不该拖累其它租户的邮箱，逐个吞掉继续
      logger.error({ err: err.message }, `[InboundMail] 邮箱「${box.name}」拉取失败`)
    )
  }
}
