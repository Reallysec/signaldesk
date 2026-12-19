// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { AsyncLocalStorage } from 'node:async_hooks'
import nodemailer, { type Transporter } from 'nodemailer'

import { decryptSecret } from '../lib/secret-box'
import { smtpGetSocket, smtpHostError } from '../lib/outbound-url'
import { serverLang, serverTimezone } from '../lib/locale'
import { DATE_LOCALE } from './ai-prompts'
import { EMAIL_TEXT, PRIORITY_LABELS, SLA_NODE_LABELS, STATUS_LABELS } from './email-text'
import { getTenantSettings } from './tenant-settings'

// ========== 类型 ==========

export interface SmtpConfig {
  host: string
  port: number
  secure: boolean
  username: string
  password: string
  fromAddress: string
  fromName?: string
}

/**
 * 附件。content 只收字符串（CSV / JSON 这类文本报表）—— 二进制附件要走
 * Buffer/base64，等真有需求再扩，现在收窄类型比留个 any 口子安全。
 */
export interface EmailAttachment {
  filename: string
  content: string
  contentType?: string
}

export interface EmailPayload {
  to: string | string[]
  subject: string
  html: string
  text?: string
  attachments?: EmailAttachment[]
  /**
   * 线程相关头，只有邮件建单的出站回信用（services/mail-reply.ts）。
   * 值由调用方先过滤成合法的 `<id@host>` / 地址，这里原样交给 nodemailer
   */
  messageId?: string
  inReplyTo?: string
  references?: string[]
  replyTo?: string
  /** 覆盖渠道配置里的发件显示名（回信统一署「服务台」，不用渠道名） */
  fromName?: string
}

// ========== Transporter 缓存 ==========

// 按 channelId 缓存 Transporter，避免每封邮件都创建新连接
const transporterCache = new Map<string, { transporter: Transporter; createdAt: number }>()
const CACHE_TTL = 10 * 60_000 // 10 分钟

function getTransporter(channelId: string, config: SmtpConfig): Transporter {
  const cached = transporterCache.get(channelId)
  if (cached && Date.now() - cached.createdAt < CACHE_TTL) {
    return cached.transporter
  }

  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: {
      user: config.username,
      // 落库的是 secret-box 密文；历史明文行 decryptSecret 原样放行
      pass: decryptSecret(config.password),
    },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
    getSocket: smtpGetSocket,
  })

  transporterCache.set(channelId, { transporter, createdAt: Date.now() })
  return transporter
}

// ========== 发送邮件 ==========

export async function sendEmail(
  channelId: string,
  config: SmtpConfig,
  payload: EmailPayload
): Promise<{ messageId: string }> {
  // 发送前按解析结果拦环回 / 链路本地（写入时的校验见 routes/configs.ts）
  const hostErr = await smtpHostError(config.host)
  if (hostErr) throw new Error(`SMTP 主机不允许：${hostErr}`)
  const transporter = getTransporter(channelId, config)

  const fromName = payload.fromName ?? config.fromName
  const info = await transporter.sendMail({
    from: fromName ? `"${fromName}" <${config.fromAddress}>` : config.fromAddress,
    to: Array.isArray(payload.to) ? payload.to.join(', ') : payload.to,
    subject: payload.subject,
    html: payload.html,
    text: payload.text,
    ...(payload.attachments?.length ? { attachments: payload.attachments } : {}),
    ...(payload.messageId ? { messageId: payload.messageId } : {}),
    ...(payload.inReplyTo ? { inReplyTo: payload.inReplyTo } : {}),
    ...(payload.references?.length ? { references: payload.references } : {}),
    ...(payload.replyTo ? { replyTo: payload.replyTo } : {}),
  })

  return { messageId: info.messageId }
}

// ========== 验证 SMTP 连接 ==========

export async function verifySmtpConnection(config: SmtpConfig): Promise<boolean> {
  const hostErr = await smtpHostError(config.host)
  if (hostErr) throw new Error(`SMTP 主机不允许：${hostErr}`)
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: config.username, pass: decryptSecret(config.password) },
    connectionTimeout: 10_000,
    getSocket: smtpGetSocket,
  })

  await transporter.verify()
  return true
}

// ========== 邮件模板 ==========

interface TicketInfo {
  /** 工单 id：详情页链接按它拼（见 ticketUrl） */
  id: string
  ticketNumber: string
  title: string
  priority: string
  status: string
  assigneeName?: string
  description?: string
}

/**
 * 内置模板的语言。邮件从 worker 里发出，没有请求上下文 —— 取实例默认值。
 * 每个 render* 内部各取一次，调用点因此一行不用改。
 */
/**
 * 租户品牌（设置 → 通用）：页眉名字与底色、页脚门户链接、语言。
 *
 * why 用 AsyncLocalStorage 而不是给 8 个 render* 各加一个参数：渲染在
 * deliverNotification 的一段 async 里发生，中间还有 await（评价链接），
 * 模块级变量会被并发的另一封邮件覆盖；ALS 按调用链隔离。没进 run() 的调用
 * （单测、旧调用点）拿到 undefined，走默认品牌，行为与此前一字不差。
 */
export interface EmailBrand {
  name?: string
  color?: string
  portalUrl?: string
  lang?: 'zh' | 'en'
}
const brandStore = new AsyncLocalStorage<EmailBrand>()
export function withEmailBrand<T>(brand: EmailBrand, fn: () => T): T {
  return brandStore.run(brand, fn)
}

/** 租户的邮件品牌（设置 → 通用），通知与系统邮件（密码重置 / 报表 / SMTP 测试）共用 */
export async function loadEmailBrand(tenantId: string): Promise<EmailBrand> {
  const ts = await getTenantSettings(tenantId)
  return {
    name: ts.displayName,
    color: ts.brandColor || undefined,
    portalUrl: ts.portalUrl || undefined,
    lang: ts.portalLanguage || undefined,
  }
}

/** 主题前缀里的品牌名：默认 SignalDesk */
function brandName(): string {
  return brandStore.getStore()?.name?.trim() || 'SignalDesk'
}

function text() {
  const lang = brandStore.getStore()?.lang || serverLang()
  return { lang, T: EMAIL_TEXT[lang] }
}

/** 「服务台」按当前邮件语言（在 withEmailBrand 里调用才拿得到租户的门户语言） */
export function emailServiceDeskName(): string {
  return text().T.serviceDesk
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] as string)
}

function baseLayout(title: string, body: string, websiteDomain: string): string {
  const { T } = text()
  const brand = brandStore.getStore()
  const headerBg = brand?.color && /^#[0-9a-f]{6}$/i.test(brand.color) ? brand.color : '#18181b'
  const brandName = escapeHtml(brand?.name?.trim() || 'SignalDesk')
  const portalLine = brand?.portalUrl
    ? `<div style="margin-top:6px"><a href="${escapeHtml(brand.portalUrl)}" style="color:#18181b;text-decoration:none">${T.portalLink}</a></div>`
    : ''
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f4f4f5">
  <div style="max-width:600px;margin:24px auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.1)">
    <div style="background:${headerBg};padding:16px 24px">
      <span style="color:#fff;font-size:16px;font-weight:600">${brandName}</span>
      <span style="color:rgba(255,255,255,.7);font-size:13px;margin-left:8px">${title}</span>
    </div>
    <div style="padding:24px">
      ${body}
    </div>
    <div style="padding:12px 24px;background:#fafafa;border-top:1px solid #e4e4e7;font-size:12px;color:#71717a;text-align:center">
      ${T.footer(escapeHtml(websiteDomain))}${portalLine}
    </div>
  </div>
</body>
</html>`
}

function ticketCard(t: TicketInfo, actionUrl?: string): string {
  const { lang, T } = text()
  const btn = actionUrl
    ? `<a href="${escapeHtml(actionUrl)}" style="display:inline-block;margin-top:16px;padding:8px 20px;background:#18181b;color:#fff;text-decoration:none;border-radius:6px;font-size:13px">${T.viewTicket}</a>`
    : ''
  return `
    <table style="width:100%;border-collapse:collapse;margin-bottom:12px">
      <tr><td style="padding:4px 0;color:#71717a;width:80px;font-size:13px">${T.fieldTicketNumber}</td><td style="font-size:13px;font-family:monospace">${escapeHtml(t.ticketNumber)}</td></tr>
      <tr><td style="padding:4px 0;color:#71717a;font-size:13px">${T.fieldTitle}</td><td style="font-size:13px;font-weight:600">${escapeHtml(t.title)}</td></tr>
      <tr><td style="padding:4px 0;color:#71717a;font-size:13px">${T.fieldPriority}</td><td style="font-size:13px">${escapeHtml(PRIORITY_LABELS[lang][t.priority] || t.priority)}</td></tr>
      <tr><td style="padding:4px 0;color:#71717a;font-size:13px">${T.fieldStatus}</td><td style="font-size:13px">${escapeHtml(STATUS_LABELS[lang][t.status] || t.status)}</td></tr>
      ${t.assigneeName ? `<tr><td style="padding:4px 0;color:#71717a;font-size:13px">${T.fieldAssignee}</td><td style="font-size:13px">${escapeHtml(t.assigneeName)}</td></tr>` : ''}
    </table>
    ${btn}`
}

/**
 * 邮件里「查看工单」的地址。必须按 id：前端详情路由 /tickets/$ticketId 与后端 GET /api/tickets/:id
 * 都只认 id，此前按工单号拼，收件人点开就是 404
 */
export function ticketUrl(websiteDomain: string, ticket: { id: string }): string {
  return `${websiteDomain.replace(/\/+$/, '')}/tickets/${encodeURIComponent(ticket.id)}`
}

// ========== 各事件邮件渲染 ==========

export function renderTicketCreated(ticket: TicketInfo, websiteDomain: string): EmailPayload {
  const { lang, T } = text()
  const actionUrl = ticketUrl(websiteDomain, ticket)
  const body = `
    <h2 style="margin:0 0 16px;font-size:18px;color:#18181b">${T.createdHeading}</h2>
    ${ticketCard(ticket, actionUrl)}
    ${ticket.description ? `<div style="margin-top:16px;padding:12px;background:#fafafa;border-radius:6px;font-size:13px;color:#3f3f46;white-space:pre-wrap">${escapeHtml(truncate(ticket.description, 300))}</div>` : ''}
  `
  return {
    to: [],
    subject: T.createdSubject(ticket.ticketNumber, ticket.title),
    html: baseLayout(T.createdBanner, body, websiteDomain),
    text: T.createdText(
      ticket.ticketNumber,
      ticket.title,
      PRIORITY_LABELS[lang][ticket.priority] || ticket.priority
    ),
  }
}

export function renderTicketAssigned(
  ticket: TicketInfo,
  assigneeName: string,
  websiteDomain: string
): EmailPayload {
  const { T } = text()
  const actionUrl = ticketUrl(websiteDomain, ticket)
  const body = `
    <h2 style="margin:0 0 16px;font-size:18px;color:#18181b">${T.assignedHeading}</h2>
    <p style="color:#52525b;font-size:14px;margin:0 0 16px">${T.assignedLead(escapeHtml(ticket.ticketNumber), escapeHtml(assigneeName))}</p>
    ${ticketCard(ticket, actionUrl)}
  `
  return {
    to: [],
    subject: T.assignedSubject(ticket.ticketNumber, ticket.title),
    html: baseLayout(T.assignedBanner, body, websiteDomain),
    text: T.assignedText(ticket.ticketNumber, assigneeName),
  }
}

/**
 * 结案邮件。带 surveyUrl 时附一段评分入口。
 *
 * why 评分链接由调用方传进来而不是在这里现取：本文件是纯渲染，一个 render*
 * 函数开始查库就会变成「发邮件顺便写库」。是否该发评价的判定也不在这里 ——
 * 那是 services/survey.ts 的 shouldSurvey，SOC 自建自结的单没有评价对象。
 * 传空就是不附，渲染层不做判断。
 */
export function renderTicketResolved(
  ticket: TicketInfo,
  websiteDomain: string,
  surveyUrl?: string
): EmailPayload {
  const { T } = text()
  const actionUrl = ticketUrl(websiteDomain, ticket)
  const surveyBlock = surveyUrl
    ? `
    <div style="margin:20px 0 0;padding:16px;border:1px solid #e4e4e7;border-radius:8px">
      <p style="color:#52525b;font-size:14px;margin:0 0 12px">${T.surveyPrompt}</p>
      <a href="${escapeHtml(surveyUrl)}" style="display:inline-block;padding:8px 16px;background:#18181b;color:#fff;border-radius:6px;font-size:14px;text-decoration:none">${T.surveyCta}</a>
    </div>
  `
    : ''
  const body = `
    <h2 style="margin:0 0 16px;font-size:18px;color:#18181b">${T.resolvedHeading}</h2>
    <p style="color:#52525b;font-size:14px;margin:0 0 16px">${T.resolvedLead(escapeHtml(ticket.ticketNumber))}</p>
    ${ticketCard(ticket, actionUrl)}
    ${surveyBlock}
  `
  return {
    to: [],
    subject: T.resolvedSubject(ticket.ticketNumber, ticket.title),
    html: baseLayout(T.resolvedBanner, body, websiteDomain),
    text: surveyUrl
      ? `${T.resolvedText(ticket.ticketNumber, ticket.title)}\n\n${T.surveyPrompt}\n${surveyUrl}`
      : T.resolvedText(ticket.ticketNumber, ticket.title),
  }
}

export function renderTicketCommented(
  ticket: TicketInfo,
  authorName: string,
  commentPreview: string,
  websiteDomain: string
): EmailPayload {
  const { T } = text()
  const actionUrl = ticketUrl(websiteDomain, ticket)
  const body = `
    <h2 style="margin:0 0 16px;font-size:18px;color:#18181b">${T.commentedHeading}</h2>
    <p style="color:#52525b;font-size:14px;margin:0 0 12px">${T.commentedLead(escapeHtml(authorName), escapeHtml(ticket.ticketNumber))}</p>
    <div style="padding:12px;background:#fafafa;border-left:3px solid #a1a1aa;border-radius:4px;font-size:13px;color:#3f3f46;white-space:pre-wrap">${escapeHtml(truncate(commentPreview, 500))}</div>
    <div style="margin-top:16px">${ticketCard(ticket, actionUrl)}</div>
  `
  return {
    to: [],
    subject: T.commentedSubject(ticket.ticketNumber, authorName, ticket.title),
    html: baseLayout(T.commentedBanner, body, websiteDomain),
    text: T.commentedText(authorName, ticket.ticketNumber, commentPreview.slice(0, 200)),
  }
}

export function renderSlaWarning(
  ticket: TicketInfo,
  node: string,
  dueAt: string,
  websiteDomain: string
): EmailPayload {
  const { lang, T } = text()
  const actionUrl = ticketUrl(websiteDomain, ticket)
  const label = SLA_NODE_LABELS[lang][node] || node
  // 时区此前写死 Asia/Shanghai —— 海外客户收到的截止时间差 8 小时，
  // 而一封 SLA 预警邮件的全部价值就是这个时间点。
  const due = new Date(dueAt).toLocaleString(DATE_LOCALE[lang], { timeZone: serverTimezone() })
  const body = `
    <h2 style="margin:0 0 16px;font-size:18px;color:#f59e0b">${T.slaWarningHeading}</h2>
    <p style="color:#52525b;font-size:14px;margin:0 0 16px">${T.slaWarningLead(escapeHtml(ticket.ticketNumber), escapeHtml(label))}</p>
    <p style="color:#52525b;font-size:13px;margin:0 0 16px">${T.slaWarningDue(escapeHtml(due))}</p>
    ${ticketCard(ticket, actionUrl)}
  `
  return {
    to: [],
    subject: T.slaWarningSubject(ticket.ticketNumber, label, ticket.title),
    html: baseLayout(T.slaWarningBanner, body, websiteDomain),
    text: T.slaWarningText(ticket.ticketNumber, label, due),
  }
}

export function renderSlaBreached(
  ticket: TicketInfo,
  node: string,
  delayMinutes: number,
  websiteDomain: string
): EmailPayload {
  const { lang, T } = text()
  const actionUrl = ticketUrl(websiteDomain, ticket)
  const label = SLA_NODE_LABELS[lang][node] || node
  const body = `
    <h2 style="margin:0 0 16px;font-size:18px;color:#ef4444">${T.slaBreachedHeading}</h2>
    <p style="color:#52525b;font-size:14px;margin:0 0 16px">${T.slaBreachedLead(escapeHtml(ticket.ticketNumber), escapeHtml(label), delayMinutes)}</p>
    ${ticketCard(ticket, actionUrl)}
  `
  return {
    to: [],
    subject: T.slaBreachedSubject(ticket.ticketNumber, label, ticket.title),
    html: baseLayout(T.slaBreachedBanner, body, websiteDomain),
    text: T.slaBreachedText(ticket.ticketNumber, label, delayMinutes),
  }
}

/**
 * 工单升级通知
 */
export function renderTicketEscalated(
  ticket: TicketInfo,
  fromLevel: string,
  toLevel: string,
  reason: string,
  websiteDomain: string
): EmailPayload {
  const { T } = text()
  const actionUrl = ticketUrl(websiteDomain, ticket)
  const body = `
    <h2 style="margin:0 0 16px;font-size:18px;color:#f97316">${T.escalatedHeading}</h2>
    <p style="color:#52525b;font-size:14px;margin:0 0 16px">${T.escalatedLead(escapeHtml(ticket.ticketNumber), escapeHtml(fromLevel), escapeHtml(toLevel))}</p>
    ${reason ? `<p style="color:#52525b;font-size:14px;margin:0 0 16px">${T.escalatedReason(escapeHtml(reason))}</p>` : ''}
    ${ticketCard(ticket, actionUrl)}
  `
  return {
    to: [],
    subject: T.escalatedSubject(ticket.ticketNumber, fromLevel, toLevel, ticket.title),
    html: baseLayout(T.escalatedBanner, body, websiteDomain),
    text: T.escalatedText(ticket.ticketNumber, fromLevel, toLevel, reason),
  }
}

/**
 * 自定义模板邮件。
 *
 * bodyHtml 已经由 notification-template 渲染完毕（变量值已转义），
 * 这里只负责套上与内置模板一致的外壳 + 工单卡片，让自定义文案和默认文案
 * 在收件箱里长得一样，而不是一封裸 HTML。
 */
export function renderCustomEmail(
  subject: string,
  bodyHtml: string,
  ticket: TicketInfo,
  websiteDomain: string
): EmailPayload {
  const actionUrl = ticketUrl(websiteDomain, ticket)
  const body = `
    <div style="font-size:14px;color:#3f3f46;line-height:1.7">${bodyHtml}</div>
    <div style="margin-top:16px">${ticketCard(ticket, actionUrl)}</div>
  `
  /*
   * 主题里必须带工单号。内置模板的 *Subject 全部以 `[编号]` 开头，唯独自定义模板
   * 的主题是管理员自由填的 —— 而邮件建单靠主题里的工单号把回信落回原工单
   * （见 services/inbound-mail.ts 的 decideMailAction）。少了它，客户回复一封
   * 自定义通知邮件就会新建一张单，闭环从这里断掉。
   * 管理员已经在主题里写了编号就不重复加。
   */
  const withNumber = subject.includes(ticket.ticketNumber)
    ? subject
    : `[${ticket.ticketNumber}] ${subject}`

  return {
    to: [],
    subject: withNumber,
    html: baseLayout(escapeHtml(subject), body, websiteDomain),
    text: bodyHtml.replace(/<[^>]+>/g, '').trim(),
  }
}

// ========== 系统邮件（非工单事件）==========

const BUTTON_STYLE =
  'display:inline-block;margin-top:8px;padding:10px 20px;background:#18181b;color:#fff;text-decoration:none;border-radius:6px;font-size:13px'
const MUTED = 'color:#71717a;font-size:13px'

export function renderPasswordReset(userName: string, resetUrl: string, websiteDomain: string): EmailPayload {
  const { T } = text()
  const body = `
    <h2 style="margin:0 0 12px;font-size:18px;color:#18181b">${T.passwordResetHeading}</h2>
    <p style="font-size:14px;color:#3f3f46">${T.passwordResetGreeting(escapeHtml(userName))}</p>
    <p style="font-size:14px;color:#3f3f46">${T.passwordResetBody}</p>
    <p><a href="${escapeHtml(resetUrl)}" style="${BUTTON_STYLE}">${T.passwordResetButton}</a></p>
    <p style="${MUTED}">${T.passwordResetHint}</p>`
  return {
    to: [],
    subject: T.passwordResetSubject(brandName()),
    html: baseLayout(T.passwordResetHeading, body, websiteDomain),
    text: T.passwordResetText(resetUrl),
  }
}

export function renderInvite(
  userName: string,
  inviterName: string,
  acceptUrl: string,
  websiteDomain: string
): EmailPayload {
  const { T } = text()
  const brand = escapeHtml(brandName())
  const body = `
    <h2 style="margin:0 0 12px;font-size:18px;color:#18181b">${T.inviteHeading}</h2>
    <p style="font-size:14px;color:#3f3f46">${T.inviteGreeting(escapeHtml(userName))}</p>
    <p style="font-size:14px;color:#3f3f46">${T.inviteBody(brand, escapeHtml(inviterName))}</p>
    <p><a href="${escapeHtml(acceptUrl)}" style="${BUTTON_STYLE}">${T.inviteButton}</a></p>
    <p style="${MUTED}">${T.inviteHint}</p>`
  return {
    to: [],
    subject: T.inviteSubject(brandName()),
    html: baseLayout(T.inviteHeading, body, websiteDomain),
    text: T.inviteText(acceptUrl),
  }
}

export function renderSmtpTest(
  channelName: string,
  smtp: { host: string; port?: number },
  recipient: string,
  websiteDomain: string
): EmailPayload {
  const { lang, T } = text()
  const server = `${smtp.host}${smtp.port ? ':' + smtp.port : ''}`
  const body = `
    <h2 style="margin:0 0 12px;font-size:18px;color:#18181b">${T.smtpTestHeading}</h2>
    <p style="font-size:14px;color:#3f3f46">${T.smtpTestBody(escapeHtml(channelName))}</p>
    <p style="${MUTED}">${T.smtpTestServer}: ${escapeHtml(server)}</p>
    <p style="${MUTED}">${T.smtpTestSentAt}: ${new Date().toLocaleString(DATE_LOCALE[lang], { timeZone: serverTimezone() })}</p>
    <p style="${MUTED}">${T.smtpTestRecipient}: ${escapeHtml(recipient)}</p>
    <hr style="border:none;border-top:1px solid #e4e4e7;margin:16px 0">
    <p style="color:#a1a1aa;font-size:12px">${T.smtpTestOk}</p>`
  return {
    to: [recipient],
    subject: T.smtpTestSubject(brandName()),
    html: baseLayout(T.smtpTestHeading, body, websiteDomain),
    text: T.smtpTestText(channelName, smtp.host),
  }
}

export function renderReportDelivered(
  report: { name: string; recipients: string[] },
  m: {
    period: { start: string; end: string }
    tickets: { totalCreated: number; totalResolved: number; avgResolutionMinutes: number; slaComplianceRate: number }
    alerts: { totalReceived: number }
  },
  file: { filename: string; content: string },
  websiteDomain: string
): EmailPayload {
  const { T } = text()
  const name = escapeHtml(report.name)
  const body = `
    <p style="font-size:14px;color:#3f3f46">${T.reportBody(name, m.period.start.slice(0, 10), m.period.end.slice(0, 10))}</p>
    <ul style="font-size:14px;color:#3f3f46;line-height:1.8">
      <li>${T.reportCreated}: ${m.tickets.totalCreated}</li>
      <li>${T.reportResolved}: ${m.tickets.totalResolved}</li>
      <li>${T.reportAvgResolution(m.tickets.avgResolutionMinutes)}</li>
      <li>${T.reportSlaCompliance}: ${m.tickets.slaComplianceRate}%</li>
      <li>${T.reportAlerts}: ${m.alerts.totalReceived}</li>
    </ul>
    <p style="${MUTED}">${T.reportAttachment(escapeHtml(file.filename))}</p>`
  return {
    to: report.recipients,
    subject: T.reportSubject(brandName(), report.name),
    html: baseLayout(name, body, websiteDomain),
    text: `${report.name}\n\n${file.content.slice(0, 2000)}`,
  }
}

function truncate(str: string, max: number): string {
  if (str.length <= max) return str
  return str.slice(0, max) + '…'
}
