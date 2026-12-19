// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Telegram 官方 Bot API 的最小客户端（https://api.telegram.org/bot<token>/<method>）。
 *
 * why 自己写 fetch 而不是引 SDK：只用到十来个方法，SDK 会带进 webhook 服务器、文件上传等
 * 一堆用不上的东西；而且我们要严格控制 token 不进日志 —— SDK 抛出的错误对象里常带完整 URL。
 *
 * 约定：这里的函数一律不抛错，失败返回 { ok: false }。调用方挂在建单 / 状态流转的主路径上，
 * 通报失败不能把主流程打成 5xx。
 */
import { createHash } from 'node:crypto'

export const DEFAULT_TELEGRAM_API_BASE = 'https://api.telegram.org'

/**
 * Bot API 根地址，可用环境变量 TELEGRAM_API_BASE 覆盖（默认 https://api.telegram.org）。
 *
 * why 要能覆盖：大陆机房直连不了 api.telegram.org，需要走自建反代；E2E 环境要指向假 Bot API。
 * 注意 token 在 URL 路径里（/bot<token>/<method>）：覆盖成谁，谁就拿到 bot token。
 * 只能指向自己控制的可信基础设施，并且应当是 https；明文 http 只适合同一网络命名空间里的 mock。
 * 这是部署方写的环境变量，不是管理员在界面里填的值，所以不走 outbound-url 的出站校验。
 * 值不是干净的 http(s) 地址时回落默认，不让一个拼错的变量把 token 拼进查询串或发到奇怪的地方。
 */
export function resolveTelegramApiBase(raw: string | undefined): string {
  const v = raw?.trim()
  if (!v) return DEFAULT_TELEGRAM_API_BASE
  let url: URL
  try {
    url = new URL(v)
  } catch {
    return DEFAULT_TELEGRAM_API_BASE
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return DEFAULT_TELEGRAM_API_BASE
  if (url.search || url.hash || url.username || url.password) return DEFAULT_TELEGRAM_API_BASE
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '')
}

export const TELEGRAM_API_BASE = resolveTelegramApiBase(process.env.TELEGRAM_API_BASE)

/** sendMessage 单条文本上限（Telegram 限制 4096 个字符） */
export const TG_TEXT_LIMIT = 4096

/** 429 时最多等多久再重试；超过就放弃这条，不让一条通报把调用方卡住几分钟 */
const MAX_RETRY_AFTER_SEC = 30
const DEFAULT_TIMEOUT_MS = 15_000

export type TgResult<T> =
  | { ok: true; result: T }
  | { ok: false; status: number; description: string; retryAfter?: number }

export interface TgMessage {
  message_id: number
  message_thread_id?: number
  chat: { id: number; type: string; title?: string }
  from?: TgUser
  text?: string
  is_topic_message?: boolean
  /** 被回复的那条消息（Telegram 只带一层，不嵌套）。群命令靠它定位工单卡片 */
  reply_to_message?: TgMessage
}

export interface TgUser {
  id: number
  is_bot?: boolean
  first_name?: string
  last_name?: string
  username?: string
}

export interface TgCallbackQuery {
  id: string
  from: TgUser
  data?: string
  message?: TgMessage
}

export interface TgUpdate {
  update_id: number
  message?: TgMessage
  callback_query?: TgCallbackQuery
}

/** inline_keyboard 按钮：回调按钮（审批、值班呼叫确认）或 URL 按钮（卡片底部的「查看工单」「打开 Splunk」） */
export type TgInlineButton = { text: string; callback_data: string } | { text: string; url: string }

/** 测试替换用：429 的等待不真睡 */
export const tgDeps = {
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  fetch: (...args: Parameters<typeof fetch>) => fetch(...args),
}

/** 日志 / Redis 键里用来区分 bot 的指纹；绝不把 token 本身写出去 */
export function tokenFingerprint(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 16)
}

/**
 * 调一个 Bot API 方法。遇到 429 按 retry_after 等一次再试（上限 MAX_RETRY_AFTER_SEC），
 * 其余错误直接返回。网络错误、超时、非 JSON 响应都折成 { ok: false }，错误文本里不带 URL。
 */
export async function tgCall<T>(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  opts: { signal?: AbortSignal; timeoutMs?: number; maxRetries?: number } = {}
): Promise<TgResult<T>> {
  const maxRetries = opts.maxRetries ?? 1
  for (let attempt = 0; ; attempt++) {
    const res = await callOnce<T>(token, method, params, opts)
    if (res.ok || res.status !== 429 || attempt >= maxRetries) return res
    const wait = Math.max(1, res.retryAfter ?? 1)
    if (wait > MAX_RETRY_AFTER_SEC) return res
    if (opts.signal?.aborted) return res
    await tgDeps.sleep(wait * 1000)
  }
}

async function callOnce<T>(
  token: string,
  method: string,
  params: Record<string, unknown>,
  opts: { signal?: AbortSignal; timeoutMs?: number }
): Promise<TgResult<T>> {
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  let res: Response
  try {
    res = await tgDeps.fetch(`${TELEGRAM_API_BASE}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal,
    })
  } catch (err) {
    // fetch 的错误信息通常只有 "fetch failed" / AbortError，不含 URL；仍只取 name 保险
    const raw = err instanceof Error ? err.name : ''
    const name = raw === 'TimeoutError' || raw === 'AbortError' ? raw : 'NetworkError'
    return { ok: false, status: 0, description: name }
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 外部 JSON，下面逐字段判类型
  let body: any = null
  try {
    body = await res.json()
  } catch {
    // 非 JSON（网关错误页等）
  }
  if (body && body.ok === true) return { ok: true, result: body.result as T }
  return {
    ok: false,
    status: typeof body?.error_code === 'number' ? body.error_code : res.status,
    description: String(body?.description ?? `HTTP ${res.status}`).slice(0, 200),
    retryAfter: typeof body?.parameters?.retry_after === 'number' ? body.parameters.retry_after : undefined,
  }
}

export interface SendTextOptions {
  threadId?: number | null
  replyTo?: number | null
  buttons?: TgInlineButton[][]
  /**
   * 只给固定模板用（format.ts 的根卡片 renderTicketCard 与值班笔记 renderInvestigationNote / renderFollowupNote）：调用方保证文本里
   * 所有动态内容都已 escapeHtml。其余消息一律纯文本
   */
  parseMode?: 'HTML'
}

/**
 * 发消息，默认纯文本。why 默认不用 parse_mode：正文里有告警标题、主机名这类攻击者可控的内容，
 * 走 Markdown/HTML 就得逐字转义，漏一处就能伪造链接或排版；纯文本没有这个面。
 * 例外是根卡片与值班笔记（parseMode: 'HTML'），它们是固定模板，动态部分逐字转义过。
 * 关掉链接预览：别让 Telegram 去抓告警里出现的恶意 URL（卡片里的「查看工单」也不需要预览）。
 */
export async function sendText(token: string, chatId: string, text: string, opts: SendTextOptions = {}) {
  const params: Record<string, unknown> = {
    chat_id: chatId,
    text: clampText(text),
    link_preview_options: { is_disabled: true },
  }
  if (opts.threadId) params.message_thread_id = opts.threadId
  if (opts.replyTo) params.reply_parameters = { message_id: opts.replyTo, allow_sending_without_reply: true }
  if (opts.buttons?.length) params.reply_markup = { inline_keyboard: opts.buttons }
  if (opts.parseMode) params.parse_mode = opts.parseMode
  let res = await tgCall<TgMessage>(token, 'sendMessage', params)
  // 按钮被拒（BUTTON_URL_INVALID 等，常见于 Telegram 不认的内网 / 私网地址）：去掉按钮重发一次，
  // URL 按钮改写成正文末尾的链接。why：整张卡因为一个按钮发不出去，值班群就丢了这张单
  let cur = params
  if (opts.buttons?.length && isMarkupError(res)) {
    const { reply_markup: _markup, ...rest } = params
    cur = { ...rest, text: withLinkFallback(text, opts.buttons, opts.parseMode) }
    res = await tgCall<TgMessage>(token, 'sendMessage', cur)
  }
  // HTML 解析失败（模板或截断出了问题，Telegram 回 400 can't parse entities）：去标签、反转义后按纯文本重发一次，
  // 沿用上一步（若有）已经去掉按钮、补好链接与提示的参数。
  // why 兜这一层：根卡片发不出去，话题里就没有锚点，后续所有进展都挂不上；宁可少了链接样式，也要把内容送到
  if (opts.parseMode && isEntityParseError(res)) {
    const { parse_mode: _drop, ...plain } = cur
    return tgCall<TgMessage>(token, 'sendMessage', { ...plain, text: clampText(htmlToPlain(String(cur.text))) })
  }
  return res
}

/** 按钮 / 键盘相关的 400（BUTTON_URL_INVALID、BUTTON_DATA_INVALID、reply markup is too long …） */
function isMarkupError(res: { ok: boolean; status?: number; description?: string }): boolean {
  const d = res.description ?? ''
  // 「message is not modified: specified new message content and reply markup are exactly the same」也带 reply markup 字样，不算
  return !res.ok && res.status === 400 && !/message is not modified/i.test(d) && /BUTTON_|reply.?markup|inline.?keyboard/i.test(d)
}

/** 编辑时内容与现在完全一样 */
function isNotModified(res: { ok: boolean; description?: string }): boolean {
  return !res.ok && /message is not modified/i.test(res.description ?? '')
}

/** 回调按钮（审批、值班呼叫确认）被拒、去掉键盘后补在正文末尾的提示 */
export const BUTTONS_UNAVAILABLE_NOTE = '按钮不可用，请在网页处理'

/** 只给属性值、正文用的最小转义（format.ts 引用了本文件，这里不反向引用它） */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** 按钮退回成链接时，单个地址最长多少（与 format.ts EXTERNAL_LINK_MAX 同口径） */
const LINK_FALLBACK_HREF_MAX = 1024

/**
 * 去掉按钮后的正文：HTML 消息在末尾补一行「查看工单 · 打开 Splunk」链接（href 超长的不放，属性值转义）；
 * 纯文本消息不补（纯文本里的链接没有意义）。补上之后超过单条上限就不补，保证仍是完整的 HTML
 */
export function withLinkFallback(text: string, buttons: TgInlineButton[][], parseMode?: 'HTML'): string {
  const flat = buttons.flat()
  const html = parseMode === 'HTML'
  const extra: string[] = []
  if (html) {
    const links = flat
      .filter((b): b is { text: string; url: string } => 'url' in b && typeof b.url === 'string' && b.url.length <= LINK_FALLBACK_HREF_MAX)
      .map((b) => `<a href="${esc(b.url)}">${esc(b.text)}</a>`)
    if (links.length) extra.push(links.join(' · '))
  }
  // 回调按钮（审批「批准 / 驳回」、呼叫「确认」）没法改写成链接：告诉群里的人去网页上处理，免得以为点不了就不管了
  if (flat.some((b) => 'callback_data' in b)) extra.push(html ? esc(BUTTONS_UNAVAILABLE_NOTE) : BUTTONS_UNAVAILABLE_NOTE)
  if (!extra.length) return clampText(text)
  const out = `${text}\n${extra.join('\n')}`
  return out.length <= TG_TEXT_LIMIT ? out : clampText(text)
}

/** HTML 解析失败（Telegram 400 can't parse entities） */
function isEntityParseError(res: { ok: boolean; status?: number; description?: string }): boolean {
  return !res.ok && res.status === 400 && /can't parse entities/i.test(res.description ?? '')
}

/** 编辑结果：ok = 改成了（含「内容没变」）；gone = 这条消息改不了（找不到 / 不可编辑 / 群迁移），调用方应改发新卡 */
export type EditResult = { ok: true } | { ok: false; gone: boolean; status: number; description: string }

/**
 * 原地编辑一条消息的文本（卡片）。throttle / 429 退避同 tgCall。
 *  - 「message is not modified」当成功：卡片按最新状态整张重渲染，和现在一样就是没变化
 *  - 找不到、不可编辑、群已迁移 → gone=true，调用方退回发一张新卡
 *  - HTML 解析失败：去标签、反转义后按纯文本再改一次
 */
export async function editText(
  token: string,
  chatId: string,
  messageId: number,
  text: string,
  opts: { parseMode?: 'HTML'; buttons?: TgInlineButton[][] } = {}
): Promise<EditResult> {
  const params: Record<string, unknown> = {
    chat_id: chatId,
    message_id: messageId,
    text: clampText(text),
    link_preview_options: { is_disabled: true },
    // 不带 reply_markup 会把原有按钮清掉；按钮全由卡片渲染决定，空数组即「没有按钮」
    reply_markup: { inline_keyboard: opts.buttons ?? [] },
  }
  if (opts.parseMode) params.parse_mode = opts.parseMode
  let cur = params
  let res = await tgCall<unknown>(token, 'editMessageText', cur)
  // 「内容没变」最先判：卡片按最新状态整张重渲染，和现在一样就是成功。不能让它落进下面的按钮 / HTML 退回 ——
  // 那会白白去掉按钮再改一次（Telegram 的原文里带着「reply markup」字样）
  if (isNotModified(res)) return { ok: true }
  // 按钮被拒：清掉按钮再改一次，URL 按钮改写成正文末尾的链接（同 sendText）。否则卡片会停在旧状态
  if (opts.buttons?.length && isMarkupError(res)) {
    cur = { ...cur, reply_markup: { inline_keyboard: [] }, text: withLinkFallback(text, opts.buttons, opts.parseMode) }
    res = await tgCall<unknown>(token, 'editMessageText', cur)
    if (isNotModified(res)) return { ok: true }
  }
  // HTML 解析失败：按纯文本再改一次，沿用上一步已经去掉按钮、补好链接的参数
  if (opts.parseMode && isEntityParseError(res)) {
    const { parse_mode: _drop, ...plain } = cur
    res = await tgCall<unknown>(token, 'editMessageText', { ...plain, text: clampText(htmlToPlain(String(cur.text))) })
  }
  if (res.ok || isNotModified(res)) return { ok: true }
  const gone = /message to edit not found|message can't be edited|message_id_invalid|chat not found|upgraded to a supergroup|migrate/i.test(
    res.description
  )
  return { ok: false, gone, status: res.status, description: res.description }
}

/**
 * 模板 HTML → 纯文本：链接写成「文字 地址」，去掉其余标签，反转义 &lt; &gt; &quot; &amp;（&amp; 最后反转义，
 * 免得「&amp;lt;」被还原成「<」）
 */
export function htmlToPlain(html: string): string {
  return html
    .replace(/<a\s+href="([^"]*)">([\s\S]*?)<\/a>/g, (_m, href: string, label: string) => `${label} ${href}`)
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
}

/** 日志用的错误摘要；catch 到的可能不是 Error */
export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function clampText(text: string): string {
  return text.length <= TG_TEXT_LIMIT ? text : text.slice(0, TG_TEXT_LIMIT - 1) + '…'
}
