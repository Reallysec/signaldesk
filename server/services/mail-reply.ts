// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 邮件建单的出站回信：服务台在「外部发件人邮件建单」的工单上发对外评论时，
 * 给建单时的原始发件地址回一封邮件。
 *
 * why 需要它：邮件建单的单子 createdById 为空（发件人不是本租户用户，见 inbound-mail.ts
 * createTicketFromMail），通知链路里没有「报单人」可发 —— 分析员在系统里写的对外回复，
 * 客户一个字也收不到，邮件往来是单向的。门户报单人的单子不走这里：他们有 TICKET_COMMENTED 通知。
 *
 * 不变量（每一条都有测试钉着）：
 *  1. 只回给建单那封信的发件地址（ProcessedInboundMail outcome=created 的 fromAddr）。
 *     不看 customerName（可被编辑）、不看后续回信人 —— 冒充回信者的信落内部评论，本来就不触发这里，
 *     即便以后有人把它改成对外，收件人也还是原始发件人。不抄送、不扩散给任何关注人。
 *  2. 主题带 `[工单号]`：对方回复时 inbound-mail 的 decideMailAction 按主题归档回同一张单。
 *     In-Reply-To / References 只是让客户端串成同一会话，不是归档依据。
 *  3. 署名统一「服务台」，不带分析员姓名与个人签名。
 *  4. 异步投递（BullMQ），评论接口不等 SMTP；发信失败只记日志与时间线，评论照常 201。
 *  5. 幂等：jobId 按评论去重入队；发送前查时间线有没有这条评论的「已邮件回复」记录。
 *     Message-ID 按评论确定性生成，极端情况下（发完、写时间线前崩溃）重发的也是同一个 Message-ID，
 *     收件端客户端会把它当成同一封。
 *
 * 队列放在本模块而不是 lib/queue.ts：大量测试按清单 mock lib/queue，往那里加导出会让它们全部报
 * 「mock 上没有这个导出」；另外懒创建，import（含测试）时不连 Redis。与 ee/soc/investigation/queue.ts 同一做法。
 */
import { UnrecoverableError, Worker, type Job, type Queue } from 'bullmq'
import { eventBus } from '../lib/event-bus'
import { logger } from '../lib/logger'
import { prisma } from '../lib/prisma'
import { getRedisConnection } from '../lib/redis'
import { JobQueue } from '../lib/job-queue'
import { trackWorker } from '../lib/shutdown'
import { stripNul } from '../lib/nul-bytes'
import { serverLang, tr } from '../lib/locale'
import { loadEmailBrand, sendEmail, type EmailPayload, type SmtpConfig } from './email'
import { EMAIL_TEXT } from './email-text'
import { isMailAddress } from '../domain/mail-address'

export const MAIL_REPLY_QUEUE = 'mail-reply'
export const MAIL_REPLY_JOB = 'mail-reply'
/** 时间线动作：前端 ticket-trace.tsx 的 ACTION_META 与 tickets/api.ts 的 mailReplyStatusOf 认这两个 */
export const MAIL_REPLY_SENT = 'EMAIL_REPLY_SENT'
export const MAIL_REPLY_FAILED = 'EMAIL_REPLY_FAILED'

export interface MailReplyJobData {
  tenantId: string
  ticketId: string
  commentId: string
}

/** 正文上限（字符）。评论接口不限长，一封几 MB 的信会被很多收件服务器直接拒收 */
const MAX_BODY_CHARS = 20_000
/** 主题里原标题部分的上限；工单号前缀不计入，保证截断后仍能归档 */
const SUBJECT_MAX = 200
/** References 最多带几个 ID：首封 + 最近若干封。RFC 5322 不限，但超长头会被部分网关截断 */
const MAX_REFERENCES = 10

/**
 * 发信速率上限（每小时）。
 * why 两级：单张工单的上限挡「分析员 / 脚本对一张单连发」把客户邮箱刷屏；租户上限挡整体失控
 * （批量脚本、自动化误配）把租户的 SMTP 账号送进对方的垃圾邮件黑名单 —— 那样所有通知邮件都会一起进垃圾箱。
 */
export function mailReplyLimits(): { perTicketPerHour: number; perTenantPerHour: number } {
  const num = (raw: string | undefined, fallback: number) => {
    const n = Number(raw)
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
  }
  return {
    perTicketPerHour: num(process.env.MAIL_REPLY_MAX_PER_TICKET_HOUR, 20),
    perTenantPerHour: num(process.env.MAIL_REPLY_MAX_PER_TENANT_HOUR, 300),
  }
}

const noReplyAddress = () =>
  tr(
    '收件箱没有回信地址：客户的回复不会回到收件箱，请先在收件箱设置 Reply-To',
    'The mailbox has no reply address, so customer replies would not come back. Set Reply-To on the mailbox first.'
  )

/** 不重试的失败：配置缺失、收件人非法、超速。重试只会在同样的条件下再失败几次 */
export class MailReplyError extends Error {}

// ================================================================
// 纯函数（头部清洗、线程头、正文）
// ================================================================

// U+2028 / U+2029 用 fromCharCode 拼：源码里直接写这两个字符会被当成换行，正则字面量会断开
const HEADER_BREAKS = new RegExp(`[\\x00-\\x1f\\x7f${String.fromCharCode(0x2028, 0x2029)}]+`, 'g')

/**
 * 去掉会拆开邮件头的字符。
 * why 不只去 CR/LF：U+2028/2029 与其它 C0 控制字符在部分 MTA / 客户端里同样被当成行分隔，
 * 工单标题来自外部邮件主题，是攻击者可控的。
 */
export function stripHeaderBreaks(value: string): string {
  return value.replace(HEADER_BREAKS, ' ').replace(/\s{2,}/g, ' ').trim()
}

// 本地部分与域名都不允许空白、尖括号、逗号、分号、引号 —— 这些字符能把一个地址变成多个收件人或拼出新头
/** 收件人地址校验：只接受一个干净的裸地址，否则返回 null（不发）。规则与前端共用 domain/mail-address.ts */
export function safeMailAddress(raw: string | null | undefined): string | null {
  const addr = (raw ?? '').trim()
  return addr && isMailAddress(addr) ? addr : null
}

const MESSAGE_ID_RE = /^<[^<>\s@]{1,250}@[^<>\s@]{1,250}>$/

/** Message-ID 校验。缺 Message-ID 时 inbound-mail 记的是 `no-msgid:<hash>` 替代键，它不是真 ID，这里会被滤掉 */
export function safeMessageId(raw: string | null | undefined): string | null {
  const id = (raw ?? '').trim()
  return MESSAGE_ID_RE.test(id) ? id : null
}

const REPLY_PREFIX_RE = /^\s*((re|fw|fwd|aw|sv|回复|答复|转发)\s*[:：]\s*)+/i

/**
 * 回信主题：`Re: [TKT-...] 工单标题`。
 *
 * why 用工单标题而不是原邮件主题：两者建单时相同，但标题可以由分析员编辑 —— 外部来信的主题是
 * 攻击者可控的（钓鱼话术、冒充其它机构），分析员改掉标题就能让后续回信不再复述它。
 * 标题里已有的工单号先摘掉再统一加在最前面：截断只截标题部分，工单号永远在 —— 少了它，
 * 对方的回复会被 inbound-mail 当成新邮件再建一张单。
 */
export function replySubject(ticketNumber: string, title: string): string {
  const base = stripHeaderBreaks(title)
    .replace(REPLY_PREFIX_RE, '')
    .split(`[${ticketNumber}]`).join('')
    .split(ticketNumber).join('')
    .replace(/\s{2,}/g, ' ')
    .trim()
  const clipped = base.length > SUBJECT_MAX ? base.slice(0, SUBJECT_MAX) + '…' : base
  return `Re: [${stripHeaderBreaks(ticketNumber)}]${clipped ? ' ' + clipped : ''}`
}

/**
 * 线程头。ids 按时间先后排列（建单那封最早）。
 * In-Reply-To = 最近一封；References = 首封 + 最近 MAX_REFERENCES-1 封（RFC 5322 §3.6.4 的常见截法：
 * 保留根，丢中间）。非法 ID 一律丢弃。
 */
export function threadHeaders(ids: Array<string | null | undefined>): { inReplyTo?: string; references?: string[] } {
  const seen = new Set<string>()
  const clean: string[] = []
  for (const raw of ids) {
    const id = safeMessageId(raw)
    if (id && !seen.has(id)) {
      seen.add(id)
      clean.push(id)
    }
  }
  if (!clean.length) return {}
  const references = clean.length <= MAX_REFERENCES ? clean : [clean[0], ...clean.slice(-(MAX_REFERENCES - 1))]
  return { inReplyTo: clean[clean.length - 1], references }
}

/** 本封回信的 Message-ID：按评论确定性生成，重试时不变（见文件头不变量 5） */
export function replyMessageId(commentId: string, fromAddress: string): string {
  const domain = (fromAddress.split('@')[1] ?? '').toLowerCase().replace(/[^a-z0-9.-]/g, '')
  const local = commentId.replace(/[^A-Za-z0-9_-]/g, '')
  return `<sd-reply-${local}@${domain || 'signaldesk.local'}>`
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] as string)
}

/**
 * 正文：评论原文 + 署名「服务台」+ 回复提示。纯文本评论，HTML 版只做转义与保留换行。
 * 不带工单卡片、门户链接：外部发件人多半没有门户账号，链接点进去只是登录页。
 */
export function buildReplyBody(
  content: string,
  strings: { serviceDesk: string; keepSubject: string; truncated: string }
): { text: string; html: string } {
  const body = content.length > MAX_BODY_CHARS ? `${content.slice(0, MAX_BODY_CHARS)}\n\n${strings.truncated}` : content
  const text = `${body}\n\n-- \n${strings.serviceDesk}\n\n${strings.keepSubject}`
  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"></head>
<body style="margin:0;padding:16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;color:#18181b">
  <div style="white-space:pre-wrap;line-height:1.6">${escapeHtml(body)}</div>
  <p style="margin:16px 0 0;color:#52525b">-- <br>${escapeHtml(strings.serviceDesk)}</p>
  <p style="margin:16px 0 0;font-size:12px;color:#a1a1aa">${escapeHtml(strings.keepSubject)}</p>
</body></html>`
  return { text, html }
}

/**
 * 一封回信的全部内容（纯函数，单测直接喂给 nodemailer 看原始头）。
 * Reply-To 与发件地址相同时不重复写。
 */
export function buildReplyPayload(input: {
  to: string
  ticketNumber: string
  title: string
  content: string
  commentId: string
  fromAddress: string
  replyTo: string | null
  threadIds: Array<string | null | undefined>
  lang: keyof typeof EMAIL_TEXT
}): EmailPayload {
  const T = EMAIL_TEXT[input.lang] ?? EMAIL_TEXT.zh
  const body = buildReplyBody(input.content, {
    serviceDesk: T.serviceDesk,
    keepSubject: T.mailReplyKeepSubject,
    truncated: T.mailReplyTruncated,
  })
  const replyTo = safeMailAddress(input.replyTo)
  return {
    to: input.to,
    subject: replySubject(input.ticketNumber, input.title),
    text: body.text,
    html: body.html,
    fromName: T.serviceDesk,
    messageId: replyMessageId(input.commentId, input.fromAddress),
    ...threadHeaders(input.threadIds),
    ...(replyTo && replyTo.toLowerCase() !== input.fromAddress.toLowerCase() ? { replyTo } : {}),
  }
}

// ================================================================
// 查询
// ================================================================

/**
 * 这张单能不能、该回给谁。返回 null = 不是外部发件人邮件建单的单子，不走出站回信。
 *
 * 判定只认 ProcessedInboundMail 里建单那条记录：createdById 为空的单还可能来自告警 / API，
 * customerName 可被编辑 —— 两者都不能当「这是邮件单、回给这个地址」的依据。
 */
export async function mailReplyTarget(
  tenantId: string,
  ticket: { id: string; createdById: string | null; source?: string | null }
): Promise<{
  to: string
  /** 建单那封信的发件人认证结论（mailAuthVerdict） */
  senderAuth: MailAuthVerdict
  mailbox: {
    id: string
    replyEnabled: boolean
    replyToAddress: string | null
    username: string
    trustedAuthservId: string | null
  } | null
} | null> {
  // 门户报单人 / 匹配到本租户用户的发件人：已有 TICKET_COMMENTED 通知，不再重复发一封。
  // 邮件单的 source 恒为 CUSTOMER（inbound-mail.ts）；这两条不用查库就能排除绝大多数工单
  if (ticket.createdById) return null
  if (ticket.source && ticket.source !== 'CUSTOMER') return null
  const origin = await prisma.processedInboundMail.findFirst({
    where: { tenantId, ticketId: ticket.id, outcome: 'created' },
    orderBy: { createdAt: 'asc' },
    select: { mailboxId: true, fromAddr: true, authResults: true },
  })
  if (!origin) return null
  const to = safeMailAddress(origin.fromAddr)
  if (!to) return null
  const mailbox = await prisma.inboundMailbox.findFirst({
    where: { id: origin.mailboxId, tenantId },
    select: { id: true, replyEnabled: true, replyToAddress: true, username: true, trustedAuthservId: true },
  })
  return {
    to,
    senderAuth: mailAuthVerdict(origin.authResults, mailbox?.trustedAuthservId ?? null, to),
    mailbox,
  }
}

/** pass：通过；fail：未通过或可信服务器没给出结论；unverifiable：收件箱没配可信认证服务器，无从判断 */
export type MailAuthVerdict = 'pass' | 'fail' | 'unverifiable'

/** 入站时每条 Authentication-Results 之间的分隔（inbound-mail.ts 存全部条目，一条一行） */
export const AUTH_RESULTS_SEPARATOR = '\n'

/** 两个域名是否「对齐」：相同，或一方是另一方的子域（组织域名对齐的简化，不查公共后缀表） */
export function domainsAligned(a: string, b: string): boolean {
  const x = a.trim().toLowerCase().replace(/\.$/, '')
  const y = b.trim().toLowerCase().replace(/\.$/, '')
  if (!x || !y) return false
  return x === y || x.endsWith('.' + y) || y.endsWith('.' + x)
}

/** 一条 Authentication-Results 拆成 authserv-id 与各方法的结果（RFC 8601 §2.2，忽略括号注释） */
export function parseAuthResults(header: string): {
  authservId: string
  results: Array<{ method: string; result: string; props: Record<string, string> }>
} {
  const clean = header.replace(/\([^()]*\)/g, ' ')
  const [head, ...rest] = clean.split(';')
  // authserv-id 后面可以跟版本号（「mx.example.com 1」），只取第一个词
  const authservId = (head ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? ''
  const results = rest
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const tokens = part.split(/\s+/)
      const [method = '', result = ''] = (tokens[0] ?? '').toLowerCase().split('=')
      const props: Record<string, string> = {}
      for (const tok of tokens.slice(1)) {
        const eq = tok.indexOf('=')
        if (eq > 0) props[tok.slice(0, eq).toLowerCase()] = tok.slice(eq + 1).replace(/^"|"$/g, '')
      }
      return { method, result, props }
    })
  return { authservId, results }
}

/**
 * 发件人认证结论（收件方 MTA 写的 Authentication-Results，RFC 8601）。
 *
 * 只认 authserv-id 与收件箱上配置的「可信认证服务器标识」一致的那条：这个头谁都能写，
 * 发件方可以自己塞一条「dmarc=pass」进来；只有本方收件服务器写的那条才有意义（RFC 8601 §5）。
 * 没配可信标识 → unverifiable，界面显示「无法验证发件人」，绝不显示通过。
 *
 * 判定：有 dmarc 结果时只认 dmarc=pass（DMARC 本身已含 From 域对齐）；没有时要求 dkim=pass 且
 * header.d 与 From 域名对齐，或 spf=pass 且 smtp.mailfrom 的域名与 From 域名对齐 —— 不对齐的 pass
 * 只说明「某个域」签过名，攻击者用自己的域签名、From 写成受害者的域照样能拿到 pass。
 *
 * why 建单只作警示不拦截（回信冒充报单人则落内部评论，见 inbound-mail.ts）：很多企业内网邮件服务器根本不写这个头，拦掉等于整个功能不可用；
 * 伪造发件人建的单，回信会发给被冒用的真实地址 —— 让分析员回复前看到提示就够了。
 */
export function mailAuthVerdict(
  stored: string | null | undefined,
  trustedAuthservId: string | null | undefined,
  fromAddress: string
): MailAuthVerdict {
  const trusted = (trustedAuthservId ?? '').trim().toLowerCase()
  if (!trusted) return 'unverifiable'
  const header = (stored ?? '')
    .split(AUTH_RESULTS_SEPARATOR)
    .map(parseAuthResults)
    .find((h) => h.authservId === trusted)
  if (!header) return 'fail'
  const fromDomain = fromAddress.split('@')[1] ?? ''
  const of = (method: string) => header.results.filter((r) => r.method === method)
  const dmarc = of('dmarc')
  if (dmarc.length) return dmarc.some((r) => r.result === 'pass') ? 'pass' : 'fail'
  const dkimOk = of('dkim').some((r) => r.result === 'pass' && domainsAligned(r.props['header.d'] ?? '', fromDomain))
  const spfOk = of('spf').some((r) => {
    if (r.result !== 'pass') return false
    const mailfrom = r.props['smtp.mailfrom'] ?? ''
    return domainsAligned(mailfrom.includes('@') ? mailfrom.split('@')[1] : mailfrom, fromDomain)
  })
  return dkimOk || spfOk ? 'pass' : 'fail'
}

/** 回信的 Reply-To：收件箱配了就用；没配时 IMAP 用户名像邮箱地址就用它（多数邮箱用户名就是地址） */
export function mailboxReplyAddress(mailbox: { replyToAddress: string | null; username: string }): string | null {
  return safeMailAddress(mailbox.replyToAddress) ?? safeMailAddress(mailbox.username)
}

/**
 * 发信渠道：复用租户已有的 EMAIL 通知渠道，不另配一套 SMTP。
 * 优先选发件地址就是 Reply-To（收件箱自己的地址）的那个 —— 客户直接点回复就落回收件箱；
 * 没有就取最早建的那个启用渠道。
 */
async function pickReplyChannel(
  tenantId: string,
  replyTo: string | null
): Promise<{ id: string; name: string; config: SmtpConfig } | null> {
  const channels = await prisma.notificationChannel.findMany({
    where: { tenantId, type: 'EMAIL', enabled: true },
    orderBy: { createdAt: 'asc' },
    select: { id: true, name: true, config: true },
  })
  const usable = channels
    .map((c) => ({ id: c.id, name: c.name, config: c.config as unknown as SmtpConfig }))
    .filter((c) => c.config?.host && safeMailAddress(c.config.fromAddress))
  const same = replyTo ? usable.find((c) => c.config.fromAddress.toLowerCase() === replyTo.toLowerCase()) : undefined
  return same ?? usable[0] ?? null
}

/** 详情页提示用：对外评论会发给谁。null = 不会发 */
export interface MailReplyHint {
  to: string
  /** 发件人认证：fail 提示可能是伪造；unverifiable 提示无法验证（收件箱没配可信认证服务器） */
  senderAuth: MailAuthVerdict
  /** 不会发：收件箱推不出 Reply-To，客户的回复回不到收件箱 */
  blocked: 'no-reply-to' | null
}

/** 详情页提示与入队判定共用：对外评论会不会发、发给谁。null = 不走出站回信 */
export async function mailReplyHint(
  tenantId: string,
  ticket: { id: string; createdById: string | null; source?: string | null }
): Promise<MailReplyHint | null> {
  const target = await mailReplyTarget(tenantId, ticket)
  if (!target?.mailbox?.replyEnabled) return null
  return {
    to: target.to,
    senderAuth: target.senderAuth,
    blocked: mailboxReplyAddress(target.mailbox) ? null : 'no-reply-to',
  }
}

function commentEntry(ticketId: string, action: string, commentId: string) {
  return prisma.ticketTimeline.findFirst({
    where: { ticketId, action, metadata: { path: ['commentId'], equals: commentId } },
    select: { id: true },
  })
}

/** 线程里已有的 Message-ID，按时间排：建单那封、原始发件人后续的回信、我们发出的回信 */
async function threadIds(tenantId: string, ticketId: string, to: string): Promise<string[]> {
  const [inbound, sent] = await Promise.all([
    prisma.processedInboundMail.findMany({
      where: {
        tenantId,
        ticketId,
        outcome: { in: ['created', 'commented'] },
        // 只串原始发件人的信：第三方回信的 Message-ID 不进 References，免得把对方不知道的人带进会话
        fromAddr: { equals: to, mode: 'insensitive' },
      },
      orderBy: { createdAt: 'asc' },
      take: 50,
      select: { messageId: true, createdAt: true },
    }),
    prisma.ticketTimeline.findMany({
      where: { ticketId, action: MAIL_REPLY_SENT },
      orderBy: { createdAt: 'asc' },
      take: 50,
      select: { metadata: true, createdAt: true },
    }),
  ])
  return [
    ...inbound.map((m) => ({ id: m.messageId, at: m.createdAt.getTime() })),
    ...sent.map((t) => ({ id: String((t.metadata as { messageId?: unknown } | null)?.messageId ?? ''), at: t.createdAt.getTime() })),
  ]
    .sort((a, b) => a.at - b.at)
    .map((x) => x.id)
}

/**
 * 速率计数：按小时窗口 INCR。超限抛 MailReplyError（不重试）。
 * Redis 不可用时放行而不是拦死 —— 计数只是护栏，真发信还要过 SMTP，Redis 抖动不该让客户收不到回复。
 */
async function checkRate(tenantId: string, ticketId: string): Promise<void> {
  const { perTicketPerHour, perTenantPerHour } = mailReplyLimits()
  const hour = Math.floor(Date.now() / 3_600_000)
  const redis = getRedisConnection()
  const tenantKey = `mail-reply:rate:t:${tenantId}:${hour}`
  const ticketKey = `mail-reply:rate:k:${tenantId}:${ticketId}:${hour}`
  let counts: number[]
  try {
    const res = await redis.multi().incr(tenantKey).expire(tenantKey, 3600).incr(ticketKey).expire(ticketKey, 3600).exec()
    counts = [Number(res?.[0]?.[1] ?? 0), Number(res?.[2]?.[1] ?? 0)]
  } catch (err) {
    logger.warn({ err: (err as Error).message }, '[MailReply] 速率计数不可用，放行')
    return
  }
  if (counts[0] > perTenantPerHour) throw new MailReplyError(tr(`超出租户发信上限（每小时 ${perTenantPerHour} 封）`, `Tenant sending limit reached (${perTenantPerHour} emails per hour)`))
  if (counts[1] > perTicketPerHour) throw new MailReplyError(tr(`超出单张工单发信上限（每小时 ${perTicketPerHour} 封）`, `Sending limit for this ticket reached (${perTicketPerHour} emails per hour)`))
}

async function writeTimeline(
  tenantId: string,
  ticketId: string,
  action: string,
  description: string,
  metadata: Record<string, string | null>
): Promise<void> {
  await prisma.ticketTimeline.create({
    data: stripNul({ ticketId, action, description, performedByName: null, isAutomatic: true, metadata }),
  })
  // 详情页的「已邮件回复 / 发送失败」靠时间线；推一下让开着详情的人立即看到
  eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId } })
}

/** 记一条发送失败（同一评论只记一次）。自身失败只打日志：它是收尾动作，不能掩盖原始错误 */
export async function recordMailReplyFailure(data: MailReplyJobData, to: string | null, reason: string): Promise<void> {
  try {
    if (await commentEntry(data.ticketId, MAIL_REPLY_FAILED, data.commentId)) return
    await writeTimeline(
      data.tenantId,
      data.ticketId,
      MAIL_REPLY_FAILED,
      tr(`邮件回复发送失败${to ? `（${to}）` : ''}：${reason}`, `Email reply failed${to ? ` (${to})` : ''}: ${reason}`).slice(0, 500),
      { commentId: data.commentId, to, reason: reason.slice(0, 300) }
    )
  } catch (err) {
    logger.error({ ticketId: data.ticketId, err: (err as Error).message }, '[MailReply] 记录发送失败时出错')
  }
}

// ================================================================
// 投递
// ================================================================

export type MailReplyResult =
  | { status: 'sent'; to: string; messageId: string }
  | { status: 'skipped'; reason: string }

/**
 * 处理一个回信任务。
 * finalAttempt：这是最后一次尝试 —— 瞬时错误（SMTP 超时、对端 4xx）只有到最后一次才记时间线，
 * 否则一次网络抖动就在时间线上留一条「发送失败」，随后又成功，分析员看了反而困惑。
 */
export async function processMailReply(
  data: MailReplyJobData,
  opts: { finalAttempt: boolean; firstAttempt?: boolean }
): Promise<MailReplyResult> {
  const { tenantId, ticketId, commentId } = data

  if (await commentEntry(ticketId, MAIL_REPLY_SENT, commentId)) return { status: 'skipped', reason: 'already-sent' }

  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, tenantId, isDeleted: false },
    select: { id: true, ticketNumber: true, title: true, createdById: true, source: true },
  })
  if (!ticket) return { status: 'skipped', reason: 'ticket-gone' }
  const comment = await prisma.ticketComment.findFirst({
    where: { id: commentId, ticketId },
    select: { content: true, isInternal: true },
  })
  // 入队后评论被删 / 被改成内部（目前没有这种接口，防以后）：不发
  if (!comment || comment.isInternal) return { status: 'skipped', reason: 'comment-not-public' }

  const target = await mailReplyTarget(tenantId, ticket)
  if (!target) return { status: 'skipped', reason: 'not-mail-ticket' }

  try {
    if (!target.mailbox) throw new MailReplyError(tr('来源收件箱已删除', 'The source mailbox was deleted'))
    // 管理员关掉了这个收件箱的回信：按配置不发，也不算失败
    if (!target.mailbox.replyEnabled) return { status: 'skipped', reason: 'reply-disabled' }

    const replyTo = mailboxReplyAddress(target.mailbox)
    // 推不出收件箱地址：客户点「回复」会回到发信渠道的地址，而那个信箱没人轮询，回复就丢了。
    // 宁可不发，界面上已提示先配 Reply-To（mailReplyHint.blocked）
    if (!replyTo) throw new MailReplyError(noReplyAddress())
    const channel = await pickReplyChannel(tenantId, replyTo)
    if (!channel) throw new MailReplyError(tr('没有可用的邮件发信渠道（集成 → 邮件服务）', 'No outgoing email channel is available (Integrations → Email)'))
    // 原始发件人是本系统自己的发件地址：那封信本该被 inbound-mail 当自发信丢掉，回过去就是自己给自己发
    if (channel.config.fromAddress.toLowerCase() === target.to.toLowerCase()) {
      throw new MailReplyError(tr('收件人是本系统的发件地址', 'The recipient is an address this system sends from'))
    }


    // 速率只在首次尝试计数：SMTP 抖动导致的重试不是多发了一封，不该把配额吃掉
    if (opts.firstAttempt ?? true) await checkRate(tenantId, ticketId)

    const brand = await loadEmailBrand(tenantId)
    const payload = buildReplyPayload({
      to: target.to,
      ticketNumber: ticket.ticketNumber,
      title: ticket.title,
      content: comment.content,
      commentId,
      fromAddress: channel.config.fromAddress,
      replyTo,
      threadIds: await threadIds(tenantId, ticketId, target.to),
      // 与 emailServiceDeskName 同一取法：租户门户语言，没设用实例默认语言
      lang: brand.lang || serverLang(),
    })
    const messageId = payload.messageId as string

    await sendEmail(channel.id, channel.config, payload)

    await writeTimeline(tenantId, ticketId, MAIL_REPLY_SENT, tr(`已邮件回复 ${target.to}`, `Email reply sent to ${target.to}`), {
      commentId,
      to: target.to,
      messageId,
      channelId: channel.id,
    })
    logger.info({ ticketId, channel: channel.name }, '[MailReply] 回信已发送')
    return { status: 'sent', to: target.to, messageId }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    const permanent = err instanceof MailReplyError
    logger.error({ ticketId, commentId, err: reason, permanent, finalAttempt: opts.finalAttempt }, '[MailReply] 回信发送失败')
    if (permanent || opts.finalAttempt) await recordMailReplyFailure(data, target.to, reason)
    // 配置类错误不重试（UnrecoverableError 让 BullMQ 直接进 failed）
    throw permanent ? new UnrecoverableError(reason) : err
  }
}

// ================================================================
// 队列
// ================================================================

let queue: Queue | null = null
let worker: Worker | null = null
/** 仅测试用：隔离的键前缀与缩短的重试间隔。生产不传 */
let keyPrefix: string | undefined
let backoffMs = 30_000

function getQueue(): Queue {
  if (!queue) {
    queue = new JobQueue(MAIL_REPLY_QUEUE, {
      connection: getRedisConnection(),
      ...(keyPrefix ? { prefix: keyPrefix } : {}),
      defaultJobOptions: {
        // 30s / 60s / 120s：覆盖 SMTP 短时不可用、对端灰名单（greylisting 通常要求几分钟后重投）
        attempts: 4,
        backoff: { type: 'exponential', delay: backoffMs },
        removeOnComplete: 200,
        removeOnFail: 500,
      },
    })
  }
  return queue
}

/** BullMQ 的自定义 jobId 不能含「:」（除三段式外），用连字符 */
export function mailReplyJobId(commentId: string): string {
  return `mail-reply-${commentId}`
}

/**
 * 评论落库后调用。不 await SMTP；入队本身失败（Redis 不可用）也只记日志与时间线，
 * 绝不让评论接口因此 500 —— 评论已经落库，客户收不到邮件是可补救的，分析员看到 500 重发一遍才是事故。
 */
export async function enqueueMailReply(
  tenantId: string,
  ticket: { id: string; createdById: string | null; source?: string | null },
  commentId: string
): Promise<void> {
  const data: MailReplyJobData = { tenantId, ticketId: ticket.id, commentId }
  try {
    // 门户 / 内部建的单在 mailReplyTarget 里不查库就返回，不碰 Redis
    const hint = await mailReplyHint(tenantId, ticket)
    if (!hint) return
    // 收件箱推不出回信地址：不发（评论框已提示），时间线留一条，免得分析员以为客户收到了
    if (hint.blocked) {
      await recordMailReplyFailure(data, hint.to, noReplyAddress())
      return
    }
    await getQueue().add(MAIL_REPLY_JOB, data, { jobId: mailReplyJobId(commentId) })
  } catch (err) {
    const reason = (err as Error).message
    logger.error({ ticketId: ticket.id, commentId, err: reason }, '[MailReply] 回信入队失败')
    await recordMailReplyFailure(data, null, tr(`入队失败：${reason}`, `Could not be queued: ${reason}`))
  }
}

export async function runMailReplyJob(job: Job<MailReplyJobData>): Promise<MailReplyResult> {
  // attemptsMade 是已经失败过的次数，本次是第 attemptsMade+1 次
  const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1)
  return processMailReply(job.data, { finalAttempt, firstAttempt: job.attemptsMade === 0 })
}

export function startMailReplyWorker(opts: { prefix?: string; backoffMs?: number } = {}): void {
  if (worker) return
  if (opts.prefix || opts.backoffMs) {
    // 队列已按默认参数建好再换，入队与消费就落在两套键上了
    if (queue) throw new Error('startMailReplyWorker: prefix / backoffMs 必须在第一次入队之前设置')
    keyPrefix = opts.prefix
    if (opts.backoffMs) backoffMs = opts.backoffMs
  }
  worker = trackWorker(
    new Worker<MailReplyJobData>(MAIL_REPLY_QUEUE, runMailReplyJob, {
      connection: getRedisConnection(),
      ...(keyPrefix ? { prefix: keyPrefix } : {}),
      concurrency: 2,
    })
  )
  worker.on('failed', (job, err) => {
    logger.error(
      { ticketId: job?.data?.ticketId, attempt: job?.attemptsMade, maxAttempts: job?.opts?.attempts, err: err.message },
      '[MailReply] 任务失败'
    )
  })
  logger.info('[MailReply] Worker 已启动，并发: 2')
}

/** 仅测试用：关掉 worker 与队列 */
export async function stopMailReplyWorkerForTest(): Promise<void> {
  await worker?.close()
  await queue?.close()
  worker = null
  queue = null
}
