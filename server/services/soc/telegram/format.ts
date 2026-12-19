// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Telegram 消息文本的纯函数：工单卡片、状态行、命令与回调数据解析。
 * 不碰网络与数据库，便于单测。
 */
import { HUMAN_CLOSURE_CODES, type HumanClosureCodeValue } from '../../../domain/enums'
import type { AlertAiInsight } from '../../alert-ai'
import { TG_TEXT_LIMIT } from './api'

export const STATUS_LABEL: Record<string, string> = {
  NEW: '新建',
  TRIAGE: '研判中',
  IN_PROGRESS: '处理中',
  PENDING: '挂起',
  RESOLVED: '已解决',
  CLOSED: '已关闭',
  REOPENED: '重新打开',
}

export interface NoticeTicket {
  ticketNumber: string
  title: string
  priority: string
}

// ================================================================
// 卡片的输入
// ================================================================

export interface CardAlert {
  title: string
  ruleName: string | null
  severity: string
  usernames: string[]
  sourceIps: string[]
  destIps?: string[]
  /** Splunk ES 风险类 notable 的 risk_object（从原始报文里取，见 notifier.ts riskObjectOf） */
  riskObject: string | null
  alertTime: Date
  ai: AlertAiInsight | null
  /** Splunk 告警动作报文里的 results_link（rawPayload.results_link，见 alert-normalize.ts）；只进值班群卡片 */
  resultsLink?: string | null
}

export interface CardTicket {
  id: string
  ticketNumber: string
  title: string
  priority: string
}

/**
 * Telegram HTML parse_mode 的转义：文本里只需转义 & < >，属性值里另转 "。
 * 卡片里所有动态内容（规则名、实体、研判、建议）都来自告警报文，攻击者可控，一律过这里
 */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/**
 * 「查看工单」链接：只用部署方配置的 WEBSITE_DOMAIN 拼本平台的详情页地址（前端路由 /tickets/$ticketId，按 id）。
 * 域名不是干净的 http(s) 地址时不出链接 —— 宁可少一行，也不拼出指向别处或带参数的地址
 */
export function ticketLink(websiteDomain: string | undefined, ticketId: string): string | null {
  if (!websiteDomain) return null
  let url: URL
  try {
    url = new URL(websiteDomain.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.search || url.hash || url.username || url.password) return null
  const base = `${url.origin}${url.pathname}`.replace(/\/+$/, '')
  return `${base}/tickets/${encodeURIComponent(ticketId)}`
}

/** 对象行：取第一个非空的实体，user= / src= / risk_object= 依次优先 */
function objectOf(a: Pick<CardAlert, 'usernames' | 'sourceIps' | 'riskObject'>): string | null {
  const user = a.usernames.find((v) => v.trim())
  if (user) return `user=${oneLine(user, 128)}`
  const src = a.sourceIps.find((v) => v.trim())
  if (src) return `src=${oneLine(src, 128)}`
  if (a.riskObject?.trim()) return `risk_object=${oneLine(a.riskObject, 128)}`
  return null
}

/** 同一行里几段之间的分隔：全角空格；转义写，源码里不放不可见字符 */
const FIELD_SEP = String.fromCharCode(0x3000)

/** 卡片末尾的链接文字（HTML 消息里包成 <a>） */
const LINK_TEXT: Record<NoteLang, string> = { zh: '查看工单 →', en: 'Open ticket →' }

// ================================================================
// 工单卡片（飞书卡片样式）：每张工单每个群一张卡，状态变化时原地编辑（editMessageText）。
// 卡片按工单「最新状态」整张重渲染，不做增量：并发编辑时谁后写都是最新的样子（notifier.ts refreshTicketCards 串行）
// ================================================================

/** 卡片上用的符号：用码点写，源码里不放 emoji（tests/client/no-emoji.test.ts） */
const ICON = {
  P1: String.fromCodePoint(0x1f534),
  P2: String.fromCodePoint(0x1f7e0),
  P3: String.fromCodePoint(0x1f7e1),
  LOW: String.fromCodePoint(0x26aa),
  CLOSED: String.fromCodePoint(0x1f7e2),
  WORKING: String.fromCodePoint(0x1f504),
  DONE: String.fromCodePoint(0x2705),
}
/** 标题下的分隔线：14 个 U+2501 */
const CARD_RULE = String.fromCharCode(0x2501).repeat(14)

/** 级别颜色：P1 红、P2 橙、P3 黄、P4 及以下白；闭环一律绿 */
export function levelIcon(priority: string): string {
  return priority === 'P1' ? ICON.P1 : priority === 'P2' ? ICON.P2 : priority === 'P3' ? ICON.P3 : ICON.LOW
}

/** 卡片的阶段：处理中 / 重新处理中 / 已闭环 */
export type CardPhase = 'open' | 'reopened' | 'closed'

/** 渲染一张卡需要的全部数据（都是最新状态；文本字段未转义，渲染时统一转义） */
export interface CardState {
  ticketId: string
  ticketNumber: string
  priority: string
  /** 卡片标题：规则名，没有就用告警标题 / 工单标题 */
  rule: string
  /** 主实体（src → user → dest），没有为 null */
  entity: string | null
  /** 主实体取的是目的 IP：卡片上标「目标」，否则标「来源」 */
  entityIsTarget?: boolean
  phase: CardPhase
  /** 已闭环时的结论（closureConclusion 算好的） */
  conclusion: string
  /** 值班群用：研判 / 建议 / 待补充（已清洗；空串表示不显示） */
  analysis?: { judgement: string; advice: string; missing: string } | null
  /** 值班群用：Splunk results_link（未校验，渲染时过 safeExternalLink） */
  resultsLink?: string | null
}

/** 主实体：来源 IP → 账号 → 目的 IP，取第一个非空；target 表示取到的是目的 IP（卡片上标「目标」） */
export function primaryEntity(a: { sourceIps: string[]; usernames: string[]; destIps?: string[] }): { value: string; target: boolean } | null {
  const pick = (xs?: string[]) => xs?.find((v) => v.trim())?.trim()
  const src = pick(a.sourceIps) ?? pick(a.usernames)
  if (src) return { value: src, target: false }
  const dest = pick(a.destIps)
  return dest ? { value: dest, target: true } : null
}

/** 一行「标签 + 全角空格 + 值」 */
const row = (label: string, value: string) => `${label}${FIELD_SEP}${value}`

/** 两类群共用的上半部分；值班群再往后加研判 / 建议 / 待补充 */
function cardHead(s: CardState, ruleMax: number, entityMax: number): string[] {
  const closed = s.phase === 'closed'
  const lines = [
    closed ? `${ICON.CLOSED} <b>安全告警 · 已闭环</b>` : `${levelIcon(s.priority)} <b>安全告警 · ${escapeHtml(s.priority)}</b>`,
    CARD_RULE,
    `<b>${escapeHtml(oneLine(s.rule, ruleMax))}</b>`,
    row('工单', escapeHtml(s.ticketNumber)),
  ]
  if (closed) {
    if (s.conclusion) lines.push(row('结论', escapeHtml(s.conclusion)))
    lines.push(row('状态', `${ICON.DONE} 告警与工单已关闭`))
  } else {
    if (s.entity) lines.push(row(s.entityIsTarget ? '目标' : '来源', escapeHtml(oneLine(s.entity, entityMax))))
    lines.push(row('状态', `${ICON.WORKING} ${s.phase === 'reopened' ? '重新处理中' : '处理中'}`))
  }
  return lines
}

/**
 * 客户群卡片（HTML）。不放按钮、链接、操作人、研判；规则名等动态内容一律转义。
 * 规则名极端（全是要转义的字符）时压到 60 字，保证 ≤4096
 */
export function renderCustomerCard(s: CardState): string {
  const text = cardHead(s, 200, 128).join('\n')
  return text.length <= TG_TEXT_LIMIT ? text : cardHead(s, 60, 32).join('\n')
}

/** inline_keyboard 的 URL 按钮 */
export interface UrlButton {
  text: string
  url: string
}

/**
 * 值班群卡片底部的按钮：「查看工单」→ 本平台工单页；「打开 Splunk」→ results_link。
 * 两个地址都要是干净的 http(s) 且 href ≤1024（safeExternalLink），不合格的那个按钮不出
 */
export function staffCardButtons(s: CardState, websiteDomain: string | undefined, withSplunk = true): UrlButton[][] {
  const row: UrlButton[] = []
  const ticket = safeExternalLink(ticketLink(websiteDomain, s.ticketId))
  if (ticket) row.push({ text: '查看工单', url: ticket })
  const splunk = withSplunk ? safeExternalLink(s.resultsLink) : null
  if (splunk) row.push({ text: '打开 Splunk', url: splunk })
  return row.length ? [row] : []
}

/** 研判 / 建议 / 待补充三行（有才显示） */
function analysisLines(a: CardState['analysis'], max: number): string[] {
  if (!a || max <= 0) return []
  const out: string[] = []
  if (a.judgement) out.push(row('研判', escapeHtml(oneLine(a.judgement, max))))
  if (a.advice) out.push(row('建议', escapeHtml(oneLine(a.advice, max))))
  if (a.missing) out.push(row('待补充', escapeHtml(oneLine(a.missing, max))))
  return out
}

/** 值班群卡片的收缩档：研判等每行最多多少字；0 = 不放 */
const STAFF_CARD_BUDGETS = [200, 120, 60, 0]

/**
 * 值班群卡片（HTML + URL 按钮）：排版与客户群相同，另加研判 / 建议 / 待补充。
 * 超长时（第七轮 H1 的兜底同样适用）：先去掉 Splunk 按钮，再逐级收紧研判等三行，最后压短标题与实体，保证 ≤4096
 */
export function renderStaffCard(s: CardState, websiteDomain: string | undefined): { text: string; buttons: UrlButton[][] } {
  const full = [...cardHead(s, 200, 128), ...analysisLines(s.analysis, STAFF_CARD_BUDGETS[0])].join('\n')
  if (full.length <= TG_TEXT_LIMIT) return { text: full, buttons: staffCardButtons(s, websiteDomain) }
  for (const max of STAFF_CARD_BUDGETS) {
    const text = [...cardHead(s, 200, 128), ...analysisLines(s.analysis, max)].join('\n')
    if (text.length <= TG_TEXT_LIMIT) return { text, buttons: staffCardButtons(s, websiteDomain, false) }
  }
  return { text: cardHead(s, 60, 32).join('\n'), buttons: staffCardButtons(s, websiteDomain, false) }
}

/** 客户群闭环 / 重开时回复卡片的那一句（编辑不触发提醒，靠这句通知客户） */
export function customerClosedReply(ticketNumber: string): string {
  return `${ICON.DONE} ${ticketNumber} 已闭环`
}

export function customerReopenedReply(ticketNumber: string): string {
  return `${ticketNumber} 重新处理中`
}

/**
 * 值班群状态变化时回复卡片的一句短消息，带操作人：「张三 已认领」「张三 已解决：误报」「张三 已关闭」「张三 已重开」。
 * 系统路径与开放接口统一署名「服务台」（与门户口径一致）；人名压成一行截断，免得伪造排版
 */
export function staffStatusReply(input: {
  actorUserId: string | null
  actorName: string
  actorSource?: string | null
  to: string
  closureCode: string | null
}): string {
  const who = input.actorUserId ? oneLine(input.actorName, 64) || '服务台' : apiServiceDeskName(input.actorName, input.actorSource)
  switch (input.to) {
    case 'IN_PROGRESS':
      return `${who} 已认领`
    case 'RESOLVED':
      return input.closureCode ? `${who} 已解决：${closureLabelAny(input.closureCode)}` : `${who} 已解决`
    case 'CLOSED':
      return `${who} 已关闭`
    case 'REOPENED':
      return `${who} 已重开`
    default:
      return `${who} 已改为「${STATUS_LABEL[input.to] ?? input.to}」`
  }
}

/**
 * 系统路径署名「服务台」；开放接口写「服务台（API：Key 名）」—— 值班的人要知道是哪把 Key 改的。
 * Key 名取开放接口现有署名（apiAuthorName：「<名字>（API：<Key 名>）」或「API：<Key 名>」），取不到就只写「服务台」
 */
function apiServiceDeskName(actorName: string, actorSource?: string | null): string {
  if (actorSource !== 'open_api') return '服务台'
  const m = /（API：([^（）]+)）\s*$/.exec(actorName) ?? /^API：(.+)$/.exec(actorName.trim())
  const key = m ? oneLine(m[1], 64) : ''
  return key ? `服务台（API：${key}）` : '服务台'
}

/**
 * 卡片阶段：工单在终态 → 已闭环；REOPENED → 重新处理中；其余 → 处理中。
 * 以 notify=false 批量结案的单，客户群的卡片保持「处理中」不变：调用方已声明这次不推送，重渲染也要一致
 */
export function cardPhase(status: string, opts: { customer: boolean; closedSilently?: boolean }): CardPhase {
  if (status === 'RESOLVED' || status === 'CLOSED') return opts.customer && opts.closedSilently ? 'open' : 'closed'
  return status === 'REOPENED' ? 'reopened' : 'open'
}

/**
 * 外部链接最长多少，按规范化后的 href 计（Splunk 的 results_link 通常一两百字符）。
 * why 不按原始长度：URL 解析会把非 ASCII 百分号编码，一个汉字变成 9 个字符，原始 2000 字能涨到一万多（审查 H1）
 */
export const EXTERNAL_LINK_MAX = 1024

/**
 * 告警报文里带来的外部链接（Splunk results_link）：攻击者可控，只放行干净的 http(s) 地址 ——
 * javascript: / data: / 带账号密码 / 解析不了 / href 超长的一律不出链接。返回规范化后的地址（URL.href），由调用方再转义
 */
export function safeExternalLink(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null
  const s = raw.trim()
  // 原始长度先粗筛一道，免得解析一个几 MB 的串
  if (!s || s.length > EXTERNAL_LINK_MAX * 4) return null
  let url: URL
  try {
    url = new URL(s)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.username || url.password) return null
  if (isLocalHost(url.hostname)) return null
  return url.href.length <= EXTERNAL_LINK_MAX ? url.href : null
}

/**
 * Telegram 一定不收的主机：localhost、127.0.0.0/8、::1、不带点的主机名（内网短名）。
 * 私网 IP（10.x、192.168.x …）不在这里拦：有的客户 Splunk 就在私网地址上，Telegram 拒收时由 api.ts 的按钮退回兜底
 */
function isLocalHost(host: string): boolean {
  const h = host.toLowerCase()
  if (h.startsWith('[')) return h === '[::1]'
  if (h === 'localhost' || h.endsWith('.localhost')) return true
  if (/^127(?:\.\d{1,3}){3}$/.test(h)) return true
  return !h.includes('.')
}

/** 结案码 → 给客户看的短语；系统码一并给 */
export const CLOSURE_PHRASE: Record<string, string> = {
  TRUE_POSITIVE: '已处置的攻击',
  BENIGN_TRUE_POSITIVE: '确认为正常运维操作',
  FALSE_POSITIVE: '误报',
  OPS_RESOLVED: '已修复',
  DUPLICATE: '与已有工单合并',
  NO_ACTION_NEEDED: '无需处理',
  AUTO_RECOVERED: '告警已恢复',
  AUTO_CLOSED: '系统自动关闭',
}

/** 闭环结论最多多少字（按代码点） */
export const CLOSURE_CONCLUSION_MAX = 60

/** 取第一句（句号 / 问叹号 / 分号 / 换行 / 英文句点后接空白为界），去掉句末标点 */
function firstSentence(s: string): string {
  const first = s
    .trim()
    .split(/(?<=[。！？；!?;])|\n|(?<=\.)\s+/)
    .map((x) => x.trim())
    .find((x) => /[\p{L}\p{N}]/u.test(x))
  return (first ?? '').replace(/[。！？；!?;.，,、\s]+$/u, '')
}

/**
 * 闭环结论：结案说明第一句 + 结案码短语，总长不超过 60 字（按代码点截断）。
 *  - 机器写的结案说明（开放接口 / AI）先过清洗，人写的照旧；都只取第一句
 *  - 两者都有：「<短语>（<第一句>）」—— 外面的模板已经有「已处理完毕：」，再用冒号就是两个冒号连着，读着别扭；
 *    括号里的第一句按剩余字数截断，括号始终完整
 *  - 只有一样就用那一样；都没有返回空串
 */
export function closureConclusion(code: string | null, note: string | null, machineWritten: boolean, ids: string[] = []): string {
  const phrase = code ? (CLOSURE_PHRASE[code] ?? '') : ''
  // 人写的、机器写的都去掉内部 id（本单的工单 / 告警 id，以及带前缀的 cuid）：客户群里不出内部 ID
  const source = note?.trim() ? (machineWritten ? cleanAnalystField(note, 500, ids) : scrubInternalIds(note, ids)) : ''
  const sentence = source ? firstSentence(source) : ''
  if (phrase && sentence) {
    const room = CLOSURE_CONCLUSION_MAX - Array.from(phrase).length - 2
    return room >= 4 ? `${phrase}（${oneLine(sentence, room)}）` : phrase
  }
  const text = phrase || sentence
  return text ? oneLine(text, CLOSURE_CONCLUSION_MAX) : ''
}

// ================================================================
// 值班笔记：调查结论、追问回复（回复在卡片下，HTML parse_mode）
// ================================================================

export type NoteLang = 'zh' | 'en'

/**
 * 调查结论的结构化短笔记。由模型按字段输出（investigation/prompts.ts 的 brief），代码拼卡片；
 * 不信任模型的自由文本 —— 每个字段仍过 cleanAnalystField 兜底。
 */
export interface AnalystBrief {
  /** 研判：一句话结论与关键依据 */
  judgement: string
  /** 建议：每条一句 */
  advice: string[]
  /** 待补充：缺的信息，名词短语 */
  missing: string[]
}

/** 笔记最多几行（含末行工单号与链接）：一眼看完的值班记录，完整分析在工单里 */
export const NOTE_MAX_LINES = 8
const NOTE_FIELD_MAX = 200
const NOTE_ITEM_MAX = 80
const NOTE_ITEMS = 3

const NOTE_LABEL: Record<NoteLang, { judgement: string; advice: string; missing: string; noInfo: string; followup: string; seeTicket: string }> = {
  zh: {
    judgement: '研判：',
    advice: '建议：',
    missing: '待补充：',
    noInfo: '现有材料不足以研判',
    followup: '追问回复',
    seeTicket: '详细内容见工单',
  },
  en: {
    judgement: 'Assessment: ',
    advice: 'Next steps: ',
    missing: 'Missing: ',
    noInfo: 'not enough information to assess',
    followup: 'Follow-up reply',
    seeTicket: 'Full details are on the ticket',
  },
}

/** 末行：只留工单号与「查看工单 →」链接（没配域名时只有工单号） */
function noteFooter(ticketNumber: string, ticketId: string, websiteDomain: string | undefined, lang: NoteLang): string {
  const link = ticketLink(websiteDomain, ticketId)
  const num = escapeHtml(ticketNumber)
  return link ? `${num}${FIELD_SEP}<a href="${escapeHtml(link)}">${LINK_TEXT[lang]}</a>` : num
}

function joinItems(items: string[], lang: NoteLang, sep: string, ids?: string[], max = NOTE_ITEM_MAX, count = NOTE_ITEMS): string {
  return items
    .map((s) => cleanAnalystField(s, max, ids))
    .filter(Boolean)
    .slice(0, count)
    .join(lang === 'zh' ? sep : '; ')
}

/**
 * 调查结论的口径，由代码按 verdict 枚举生成，不交给模型写：群里的结论必须和工单上的 verdict 一致，
 * 自由文本被清洗掉也照样有这一句。不写置信度、不写百分比
 */
const VERDICT_PREFIX: Record<NoteLang, Record<string, string>> = {
  zh: { TRUE_POSITIVE: '判断为真实攻击', FALSE_POSITIVE: '疑似误报', UNDETERMINED: '无法判定' },
  en: { TRUE_POSITIVE: 'Assessed as a true positive', FALSE_POSITIVE: 'Likely false positive', UNDETERMINED: 'Undetermined' },
}

/**
 * 调查结论笔记（HTML），总共不超过 4 行：
 *   判断为真实攻击：<研判>          ← 结论前缀按 verdict 生成；研判全被滤掉时只剩前缀
 *   建议：…
 *   待补充：…
 *   TKT-…  查看工单 →
 * 无法判定且研判、建议都没有（信息不够）时只写一行「无法判定，待补充：…」。
 * brief 为 null（模型没按字段输出、解析失败）时用 fallbackText（模型的 summary）兜底：清洗后取前两句当研判，不贴原文。
 * internalIds：本次调查涉及的工单 / 告警 / 调查 id，出现在文本里就精确删掉（兜底正则之外再加一道）
 */
export function renderInvestigationNote(input: {
  ticketNumber: string
  ticketId: string
  verdict: string
  brief: AnalystBrief | null
  fallbackText?: string
  /** 额外的待补充项（如预算用完：查证未完成） */
  extraMissing?: string[]
  internalIds?: string[]
  lang: NoteLang
  websiteDomain: string | undefined
}): string {
  // 转义会把文本撑长（一个 " 变 6 个字符），极端内容下逐级收紧字段长度，保证单段 HTML 不超过 4096
  for (const [fieldMax, itemMax] of NOTE_BUDGETS) {
    const text = buildInvestigationNote(input, fieldMax, itemMax)
    if (text.length <= TG_TEXT_LIMIT) return text
  }
  return buildInvestigationNote(input, 0, 0)
}

const NOTE_BUDGETS: ReadonlyArray<[number, number]> = [
  [NOTE_FIELD_MAX, NOTE_ITEM_MAX],
  [120, 50],
  [60, 30],
]

function buildInvestigationNote(
  input: Parameters<typeof renderInvestigationNote>[0],
  fieldMax: number,
  itemMax: number
): string {
  const L = NOTE_LABEL[input.lang]
  const ids = input.internalIds
  const brief = input.brief
  let judgement = brief && fieldMax ? cleanAnalystField(brief.judgement, fieldMax, ids) : ''
  if (!judgement && input.fallbackText && fieldMax) {
    judgement = oneLine(
      cleanAnalystLines(input.fallbackText, { maxLines: 2, maxLineChars: fieldMax, ids }).reduce(joinSentence, ''),
      fieldMax
    )
  }
  const advice = itemMax ? joinItems(brief?.advice ?? [], input.lang, '；', ids, itemMax) : ''
  const missing = itemMax
    ? joinItems([...(brief?.missing ?? []), ...(input.extraMissing ?? [])], input.lang, '、', ids, itemMax)
    : ''
  const prefix = VERDICT_PREFIX[input.lang][input.verdict] ?? VERDICT_PREFIX[input.lang].UNDETERMINED
  const colon = input.lang === 'zh' ? '：' : ': '
  const lines: string[] = []
  if (input.verdict !== 'TRUE_POSITIVE' && input.verdict !== 'FALSE_POSITIVE' && !judgement && !advice) {
    const sep = input.lang === 'zh' ? '，' : '; '
    lines.push(`${prefix}${sep}${L.missing}${escapeHtml(missing || L.noInfo)}`)
  } else {
    lines.push(judgement ? `${prefix}${colon}${escapeHtml(judgement)}` : prefix)
    if (advice) lines.push(L.advice + escapeHtml(advice))
    if (missing) lines.push(L.missing + escapeHtml(missing))
  }
  lines.push(noteFooter(input.ticketNumber, input.ticketId, input.websiteDomain, input.lang))
  return lines.join('\n')
}

/**
 * 值班群卡片上的研判 / 建议 / 待补充（纯文本，未转义；卡片渲染时转义）。口径与调查笔记一致：
 *  - 研判以按 verdict 生成的结论前缀开头（判断为真实攻击 / 疑似误报 / 无法判定），自由文本全被滤掉也有这一句
 *  - 建议最多 2 条，用「；」连接；待补充有才显示
 *  - 无法判定且研判、建议都没有：研判只写「无法判定」，待补充写缺什么（没写就是「现有材料不足以研判」）
 * 没有调查结果时（verdict 为 null）用告警报文里客户侧给的 ai 字段：研判不加结论前缀，疑似误报时以「疑似误报」开头
 */
export function cardAnalysis(input: {
  verdict: string | null
  brief: AnalystBrief | null
  fallbackText?: string
  extraMissing?: string[]
  internalIds?: string[]
  /** 告警 ai 字段标的疑似误报（只在 verdict 为 null 时用） */
  likelyFalsePositive?: boolean
}): { judgement: string; advice: string; missing: string } {
  const ids = input.internalIds
  const brief = input.brief
  let text = brief ? cleanAnalystField(brief.judgement, NOTE_FIELD_MAX, ids) : ''
  if (!text && input.fallbackText) {
    text = oneLine(cleanAnalystLines(input.fallbackText, { maxLines: 2, maxLineChars: NOTE_FIELD_MAX, ids }).reduce(joinSentence, ''), NOTE_FIELD_MAX)
  }
  const advice = joinItems(brief?.advice ?? [], 'zh', '；', ids, NOTE_ITEM_MAX, 2)
  const missing = joinItems([...(brief?.missing ?? []), ...(input.extraMissing ?? [])], 'zh', '、', ids)
  if (input.verdict === null) {
    const prefix = input.likelyFalsePositive ? VERDICT_PREFIX.zh.FALSE_POSITIVE : ''
    return { judgement: prefix && text ? `${prefix}：${text}` : prefix || text, advice, missing }
  }
  const prefix = VERDICT_PREFIX.zh[input.verdict] ?? VERDICT_PREFIX.zh.UNDETERMINED
  if (input.verdict !== 'TRUE_POSITIVE' && input.verdict !== 'FALSE_POSITIVE' && !text && !advice) {
    return { judgement: prefix, advice: '', missing: missing || NOTE_LABEL.zh.noInfo }
  }
  return { judgement: text ? `${prefix}：${text}` : prefix, advice, missing }
}

/** 逐级收紧每行长度：转义会把文本撑长，HTML 消息不能分段（可能截在标签中间），必须单段发出 */
const COMMENT_LINE_BUDGETS = [NOTE_FIELD_MAX, 120, 60, 30]

/**
 * 评论笔记（HTML）：开放接口写进来的评论（追问回答或普通评论）推到群里时只发清洗后的前几行，
 * 全文在工单评论里。对接方写的常是整段模型输出，与调查结论同一套清洗规则。
 *   <header>
 *   （至多 6 行）
 *   TKT-…  查看工单 →
 * header 由调用方给（纯文本，这里转义）
 */
export function renderCommentNote(input: {
  header: string
  ticketNumber: string
  ticketId: string
  body: string
  websiteDomain: string | undefined
  lang?: NoteLang
  /** 本单的工单 / 告警 / 追问 id：出现在文本里就精确删掉（裸 cuid 不再按形状删） */
  internalIds?: string[]
}): string {
  const lang = input.lang ?? 'zh'
  const L = NOTE_LABEL[lang]
  const footer = noteFooter(input.ticketNumber, input.ticketId, input.websiteDomain, lang)
  const head = escapeHtml(oneLine(input.header, 300))
  for (const max of COMMENT_LINE_BUDGETS) {
    const body = cleanAnalystLines(input.body, { maxLines: NOTE_MAX_LINES - 2, maxLineChars: max, ids: input.internalIds })
    const text = [head, ...(body.length ? body.map(escapeHtml) : [L.seeTicket]), footer].join('\n')
    if (text.length <= TG_TEXT_LIMIT) return text
  }
  return [head, L.seeTicket, footer].join('\n')
}

/** 追问回答笔记：renderCommentNote 加固定的「追问回复 #xxxxxxxx」抬头 */
export function renderFollowupNote(input: {
  shortId: string
  ticketNumber: string
  ticketId: string
  body: string
  websiteDomain: string | undefined
  lang?: NoteLang
  internalIds?: string[]
}): string {
  const L = NOTE_LABEL[input.lang ?? 'zh']
  return renderCommentNote({ ...input, header: `${L.followup} #${input.shortId}` })
}

/** 审批消息里的「依据」一行：模型写的依据过同一套清洗；清洗后为空就写「依据见工单」，绝不退回原句 */
export function rationaleLine(rationale: string): string {
  const clean = cleanAnalystField(rationale, 300)
  return clean ? `依据：${clean}` : '依据见工单'
}

// ================================================================
// 出站文本兜底清洗（模型 / 对接方写的自由文本 → 值班记录口吻）
// ================================================================

/**
 * 英文词的边界：两侧是空白、标点或行首行尾才算一个词。
 * why 不用 \b：\b 把 - . _ \ / @ 都当边界，ai-svc、my-db01、model.exe、I-admin、svc@corp 里的片段会被当成
 * 「AI / my / model / I」整句丢掉，真实攻击在群里就只剩「材料不足」（审查 H1 实测复现）。
 * 句末的英文句点例外：「the model.」后面是空白或行尾，仍算词尾。
 * 边界只排除 ASCII 字母数字（第三轮复查 M1）：汉字不算字母，「经AI分析」「根据AI研判」「经GPT判断」里紧挨汉字的 AI / GPT 要拦
 */
const W_BEFORE = String.raw`(?<![A-Za-z0-9_\-.\\/@'])`
// 词尾不把 ' 和 / 当词内字符（第四轮 L1）：「AI's assessment」「AI/ML 检测到」也要拦
const W_AFTER = String.raw`(?![A-Za-z0-9_\-\\@]|\.[^\s])`
function words(alts: string, flags = 'u'): RegExp {
  return new RegExp(`${W_BEFORE}(?:${alts})${W_AFTER}`, flags)
}

/**
 * 数据库主键的形状（cuid v1：c + 24 位小写字母数字）。只在带 alert: / ticket: / inv: 这类前缀时按形状删；
 * 裸的同形串不删（第三轮复查 L2）—— 可能是 DGA 域名、文件名、账号这类 IOC；本次涉及的 id 另有精确删除兜着
 */
const CUID_BODY = String.raw`c[a-z0-9]{24}`

/** 删 id 处的哨兵：私用区字符，正常文本里不会出现 */
const ID_GAP = String.fromCharCode(0xe000)
const ID_GAP_RUN = new RegExp(`[ \t]*${ID_GAP}(?:[ \t]*${ID_GAP})*[ \t]*`, 'g')

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 内部 ID：证据出处（alert:<cuid>、step:3/splunk_search）与 cuid 主键。只认这几种形状 ——
 * 「Splunk alert: Brute force」这类正文不能被吃掉（审查 L2）。
 * ids：本次涉及的精确 id（工单 / 告警 / 调查），出现即删，连同前面的 alert: / ticket: 前缀。
 * 带前缀的 cuid 才按形状删：裸的同形串、MD5 / SHA1 / SHA256 这类 IOC 都留给分析员
 */
export function scrubInternalIds(s: string, ids: string[] = []): string {
  const exact = ids.filter((id) => id && id.length >= 3).map(escapeRe)
  const idAlt = [CUID_BODY, ...exact].join('|')
  const sourceRef = new RegExp(
    String.raw`[(（[]?\s*(?:(?:来源|出处|source|ref)\s*[:：]?\s*)?(?:(?:alert|ticket|investigation|inv)\s*[:#]\s*(?:${idAlt})|step\s*[:#]\s*\d+(?:/[\w.-]+)?)(?![A-Za-z0-9_])\s*[)）\]]?`,
    'giu'
  )
  // 删掉的位置先放哨兵，最后连同两侧空白一起收掉（第四轮 M1）：只动删过 id 的地方，
  // 不全局合并汉字间空格 —— 「新建 文件夹」「账号 张三 李四」这类实体里的空格要原样保留
  let out = s.replace(sourceRef, ID_GAP)
  if (exact.length) {
    out = out.replace(new RegExp(String.raw`(?<![A-Za-z0-9_\-.\\/@])(?:${exact.join('|')})(?![A-Za-z0-9_\-.\\/@])`, 'gu'), ID_GAP)
  }
  return out
    // 哨兵两侧都是英文单词字符时留一个空格（「host X was」→「host was」），否则直接接上（「告警 X 与」→「告警与」）
    .replace(ID_GAP_RUN, (m, offset: number, whole: string) => {
      const before = whole[offset - 1] ?? ''
      const after = whole[offset + m.length] ?? ''
      return /[A-Za-z0-9]/.test(before) && /[A-Za-z0-9]/.test(after) ? ' ' : ''
    })
    .replace(/[(（[]\s*[,，、;；]?\s*[)）\]]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([，。；、,.;：）])/g, '$1')
    // 中文标点后面不留空格（删掉 id 后会剩下「出口， 命中」）（第三轮复查 L1）
    .replace(/([，。；、：（])[ \t]+/g, '$1')
    .trim()
}

/** 置信度 / 百分比括注：群里不出现置信度，先把「（置信度 80%）」这类括注整段去掉 */
const CONFIDENCE_NOTE = /[(（]?\s*(?:置信度|置信|可信度|confidence)\s*[:：]?\s*(?:约|about\s+)?\d+(?:\.\d+)?\s*%?\s*[)）]?/giu

/**
 * 句子级过滤：命中任何一条整句丢弃。
 *  - 自我指涉 / 第一人称：值班记录不写「我」；也不谈自己有没有工具、能不能访问
 *  - 免责声明、客套、过程话（「以下先基于现有信息」「让我开始调查」「调查完成」）
 *  - 模型谈论自己的句子（AI / 助手 / Copilot / 模型）：不含事件信息；
 *    「威胁模型」「检测模型」「模型文件」「模型权重」这类正常说法不算
 *  - 置信度：群里不出现
 * 英文词一律走 words()（见上），不误伤 ai-svc、my-db01 这类实体名
 * 宁可多丢：丢掉的句子在工单里的完整分析里都还在；结论那一句由代码按 verdict 生成，不会因此丢失
 */
const DROP_SENTENCE: RegExp[] = [
  /我|咱们/,
  // 第一人称 I：后接 / 不算词尾，「I/O」是磁盘 / 网络 I/O，不是第一人称
  words(`I(?!/)|I'm|I've|I'll|I'd`),
  words(`me|my|mine|we|we're|we've|we'll|our|ours`, 'iu'),
  /仅供参考|免责|以下(?:先|将|是|为|内容)|基于(?:现有|已有|目前|当前|上述)的?(?:信息|材料|数据|线索)/,
  /(?:没有|缺少|无法使用|无法调用|不具备|无权|无法访问|不能访问|不能调用|无可用)[^。.!?！？]{0,10}(?:工具|权限|接口|数据源|访问能力)/,
  /让(?:我|咱)|开始调查|调查(?:完成|中|已完成)|正在(?:调查|分析|查证)|分析如下|结论如下/,
  /希望.{0,8}(?:帮助|有用)|如(?:有|需)(?:任何)?(?:疑问|问题|进一步)/,
  /人工智能|助手|置信度|可信度/,
  // 「模型」除下列正常说法外一律算自指（经模型分析、模型判断…）：威胁 / 数据 / 安全 / 检测 / 评分 / 识别 / 基线 /
  // 行为 / 机器学习模型，以及作宾语的「模型文件」「模型权重」（被窃取的对象）
  /(?<!威胁|数据|安全|风险|攻击|权限|检测|评分|识别|基线|行为|机器学习)模型(?!文件|权重)/,
  // 「AI 模型权重 / 模型文件」是被窃取的对象，不是自指
  words(`AI(?!\\s*模型(?:权重|文件))|Copilot|ChatGPT|GPT|LLM`),
  // 小写 ai：两侧是空白、汉字或行首尾时也算（「ai 分析显示」）；ai-svc、/opt/ai/ 不算
  new RegExp(String.raw`(?<=^|[\s\p{Script=Han}])ai(?!\s*模型(?:权重|文件))(?=$|[\s\p{Script=Han}])`, 'iu'),
  // AI- 后接纯小写英文单词（不含数字）一律丢弃（AI-native、AI-detected、AI-generated…）；
  // 实体常用词放白名单，AI-svc、AI-admin、AI-SRV01（大写 / 带数字）保留
  new RegExp(
    `${W_BEFORE}AI-(?!(?:svc|srv|admin|gw|ops|prod|dev|test|db|api|web|app|node|backup)(?![a-z]))[a-z]+(?![A-Za-z0-9_])`,
    'u'
  ),
  words(`let me|as an (?:AI|assistant|language model)|disclaimer|based on the (?:available|current|provided|existing)|hope this helps|assistant|model|confidence`, 'iu'),
]

/** 只是一个小标题的行：「现状梳理」「风险判断：」「**处置建议**」 */
function isHeadingLine(line: string): boolean {
  if (/^\s{0,3}#{1,6}\s/.test(line)) return true
  const bare = line.replace(/\*\*|`/g, '').trim()
  if (/^\*\*[^*]+\*\*\s*[:：]?\s*$/.test(line.trim())) return true
  // 很短、以冒号结尾、后面没内容的行
  return /^[^\s。.,，]{1,12}[:：]$/.test(bare)
}

/**
 * 去掉 Markdown 记号：列表符、引用符、强调、行内代码、行首小标题标签（「**风险判断**：」）。
 * __ 只去成对包裹的 __x__（两侧是空白或行首行尾），svc__backup、__init__.py 这类名字不动（审查 L1）
 */
function stripMarkdown(line: string): string {
  return line
    .replace(/^\s*>\s?/, '')
    .replace(/^\s*(?:[-*+•]|\d{1,2}[.)、])\s+/, '')
    .replace(/^\s*\*\*[^*]{1,12}\*\*\s*[:：]\s*/, '')
    .replace(/\*\*|`/g, '')
    .replace(/(^|\s)__([^_\s](?:[^_]*[^_\s])?)__(?=\s|$|[，。；、,;:：!?！？])/g, '$1$2')
    .replace(/^\s*\|.*\|\s*$/, '')
    .trim()
}

/** 按句切分（中文句号 / 问叹号，英文句点后接空白），保留句末标点 */
function sentences(line: string): string[] {
  return line.split(/(?<=[。！？!?])|(?<=\.)\s+/).map((s) => s.trim()).filter(Boolean)
}

/** 句子拼接：前一句以中文标点结尾时直接接上，否则隔一个空格（英文句子） */
function joinSentence(acc: string, s: string): string {
  if (!acc) return s
  return /[。！？；，、：）]$/.test(acc) ? acc + s : `${acc} ${s}`
}

function cleanLine(line: string, ids?: string[]): string {
  // 去掉括注后只剩标点的残句（如「置信度 80%。」去掉后剩下的「。」）一并丢掉
  const kept = sentences(scrubInternalIds(stripMarkdown(line), ids).replace(CONFIDENCE_NOTE, ' ')).filter(
    (s) => /[\p{L}\p{N}]/u.test(s) && !DROP_SENTENCE.some((re) => re.test(s))
  )
  return kept
    .reduce(joinSentence, '')
    .replace(/\s+([，。；、])/g, '$1')
    // 不全局合并汉字间空格（第四轮 M1）：「新建 文件夹」「账号 张三 李四」是实体的一部分；删 id 留下的空格在 scrubInternalIds 里按哨兵收
    .trim()
}

/**
 * 自由文本 → 至多 maxLines 行的值班记录：去小标题、去 Markdown、去内部 ID、丢自我指涉 / 免责 / AI 字样的句子，
 * 每行压成一行再截断。返回的每一行都是纯文本（未转义）
 */
export function cleanAnalystLines(text: string, opts: { maxLines: number; maxLineChars: number; ids?: string[] }): string[] {
  const out: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    if (out.length >= opts.maxLines) break
    if (!raw.trim() || isHeadingLine(raw)) continue
    const line = cleanLine(raw, opts.ids)
    // 只剩标点 / 一两个字的残片不要
    if (line.replace(/[\s\p{P}]/gu, '').length < 2) continue
    out.push(oneLine(line, opts.maxLineChars))
  }
  return out
}

/** 单个字段（研判、一条建议）→ 一行干净文本；整句都被过滤掉时返回空串 */
export function cleanAnalystField(text: string, max: number, ids?: string[]): string {
  const line = cleanAnalystLines(text, { maxLines: 3, maxLineChars: max, ids }).reduce(joinSentence, '')
  return line ? oneLine(line, max) : ''
}

/**
 * 发进群里的署名：对接方 / 自动化可能把署名写成「SignalDesk 值班助手（AI）」之类，
 * 群里统一写「服务台」（与门户署名口径一致）；其余照写。
 * 只认独立词 AI / Copilot（大小写敏感）、「助手」与「(AI)」「（AI）」括注 —— Kai、Aiden、ai-ops 这类名字不动（审查 L5）
 */
const ASSISTANT_NAME = new RegExp(`助手|[(（]\\s*AI\\s*[)）]|${W_BEFORE}(?:AI|Copilot)${W_AFTER}`, 'u')

export function outboundActorName(name: string): string {
  // 开放接口的署名是「<名字>（API：<Key 名>）」：只换名字部分，Key 名留着 —— 值班的人要知道是哪把 Key 写的
  // 没给 authorName 时署名只有「API：<Key 名>」，Key 名是部署方配置的，照写
  if (name.startsWith('API：')) return name
  const i = name.indexOf('（API：')
  const who = i >= 0 ? name.slice(0, i) : name
  const rest = i >= 0 ? name.slice(i) : ''
  return ASSISTANT_NAME.test(who) ? `服务台${rest}` : name
}
/**
 * 同一张工单又有告警并入（同指纹去重计数、按实体关联归并）时在卡片下回复的一条。纯文本。
 * count 是这张单名下告警的累计触发次数
 */
export function retriggerNote(
  ticketNumber: string,
  alert: Pick<CardAlert, 'title' | 'ruleName' | 'usernames' | 'sourceIps' | 'riskObject'>,
  count: number
): string {
  const obj = objectOf(alert)
  return [
    `同一对象又触发：${oneLine(alert.ruleName?.trim() || alert.title, 200)}`,
    ...(obj ? [`对象：${obj}`] : []),
    `累计 ${count} 次 · ${ticketNumber}`,
  ].join('\n')
}

/** 结案码的中文名（含系统码），状态通报用；函数而不是常量：CLOSURE_LABEL 定义在文件后面 */
function closureLabelAny(code: string): string {
  const system: Record<string, string> = { AUTO_RECOVERED: '告警已恢复', AUTO_CLOSED: '系统自动关闭' }
  return (CLOSURE_LABEL as Record<string, string>)[code] ?? system[code] ?? code
}

export interface PriorRejectionNotice {
  /** 上次驳回人 */
  by: string
  /** 上次驳回时间（ISO） */
  at: string
  /** 驳回之后新并入工单的告警标题；空 = 没有新告警，是冷却期过了才重新提议 */
  newAlertTitles: string[]
  /** 新并入告警的总数（标题只带前几条） */
  newAlertCount?: number
}

/**
 * 重新提议被驳回过的动作时，附在审批消息里的两行：上次谁、什么时候驳回的，这次凭什么再提。
 * why 固定模板、不进改写：审批人要据此判断「是不是又在提同一件事」，人名、时间、告警标题一个字都不能变
 */
export function priorRejectionLines(p: PriorRejectionNotice): string[] {
  const at = new Date(p.at)
  const when = Number.isNaN(at.getTime()) ? p.at : `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`
  const count = Math.max(p.newAlertCount ?? 0, p.newAlertTitles.length)
  const evidence = p.newAlertTitles.length
    ? `新证据：驳回后新并入 ${count} 条告警：${listOf(p.newAlertTitles.map((t) => `「${oneLine(t, 120)}」`))}`
    : '新证据：无新告警，驳回冷却期已过。'
  return [`上次由 ${oneLine(p.by, 64)} 于 ${when} 驳回。`, evidence]
}

/** 话题名上限 128 字符 */
export function topicName(t: NoticeTicket): string {
  return oneLine(`${t.ticketNumber} ${t.title}`, 128)
}

function listOf(values: string[]): string {
  const head = values.slice(0, 5).map((v) => oneLine(v, 100))
  return values.length > 5 ? `${head.join('、')} 等 ${values.length} 个` : head.join('、')
}

/**
 * 压成一行并截断：告警字段里的换行会打乱模板结构。
 * 按代码点截断（审查 M3）：按 UTF-16 码元切会把 emoji 这类代理对劈成半个，Telegram 收到的是乱码
 */
export function oneLine(s: string, max: number): string {
  const flat = s.replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  const cps = Array.from(flat)
  return cps.length <= max ? flat : cps.slice(0, max - 1).join('') + '…'
}

// ================================================================
// 入站解析（入参都是不可信数据）
// ================================================================

export interface ParsedCommand {
  name: string
  args: string[]
}

/**
 * 解析 `/cmd@BotName arg1 arg2`。@ 后缀与本 bot 用户名不符（发给群里另一个 bot 的）返回 null。
 * botUsername 未知时只接受不带 @ 的命令与任意后缀 —— 拿不到 getMe 也不至于完全失灵。
 */
export function parseCommand(text: string | undefined, botUsername: string | null): ParsedCommand | null {
  if (!text || !text.startsWith('/')) return null
  const parts = text.trim().split(/\s+/)
  const m = /^\/([a-z_]{1,32})(?:@([A-Za-z0-9_]{1,64}))?$/i.exec(parts[0])
  if (!m) return null
  if (m[2] && botUsername && m[2].toLowerCase() !== botUsername.toLowerCase()) return null
  return { name: m[1].toLowerCase(), args: parts.slice(1, 5) }
}

export interface ParsedCallback {
  decision: 'APPROVE' | 'REJECT'
  actionId: string
}

/** 回调数据 `act:<approve|reject>:<actionId>`；actionId 只收 cuid 一类的安全字符 */
export function parseCallbackData(data: string | undefined): ParsedCallback | null {
  if (!data) return null
  const m = /^act:(approve|reject):([A-Za-z0-9_-]{1,50})$/.exec(data)
  if (!m) return null
  return { decision: m[1] === 'approve' ? 'APPROVE' : 'REJECT', actionId: m[2] }
}

/**
 * 值班呼叫的按钮（services/oncall/paging.ts 发出）：`oc:ack:<pageId>` 确认一条；
 * `oc:mine` 确认点按钮的人名下的全部呼叫（按人聚合的摘要用）。pageId 不是秘密，权限在确认时按人判。
 */
export function parseOnCallCallback(data: string | undefined): { pageId: string } | { mine: true } | null {
  if (!data) return null
  if (data === 'oc:mine') return { mine: true }
  const m = /^oc:ack:([A-Za-z0-9_-]{1,50})$/.exec(data)
  return m ? { pageId: m[1] } : null
}

export function displayName(u: { first_name?: string; last_name?: string; username?: string; id: number }): string {
  const name = [u.first_name, u.last_name].filter(Boolean).join(' ').trim()
  return oneLine(name || (u.username ? `@${u.username}` : String(u.id)), 64)
}

/**
 * 命令名之后的全部文本（保留换行）：/public、/resolve 的说明是自由文本，parseCommand 只切前几个词。
 * `/public@SignalDeskBot  第一行\n第二行` → `第一行\n第二行`
 */
export function commandRest(text: string): string {
  return text.trim().replace(/^\S+\s*/, '').trim()
}

// ================================================================
// 群命令：结案码、分段
// ================================================================

/** 结案码的中文名，与界面 closure.codes.* 同一套说法（确认消息里用） */
export const CLOSURE_LABEL: Record<HumanClosureCodeValue, string> = {
  TRUE_POSITIVE: '真实事件',
  BENIGN_TRUE_POSITIVE: '真实但无害',
  FALSE_POSITIVE: '误报',
  DUPLICATE: '重复',
  OPS_RESOLVED: '运维故障已恢复',
  NO_ACTION_NEEDED: '无需处理',
}

/**
 * 群里手打结案码时认的中文别名。why 要别名：值班的人在手机上打 BENIGN_TRUE_POSITIVE 不现实。
 * 只收意思唯一的词；拿不准归哪个码的（「已处理」「正常」）不收，让人打全码，免得判错进统计
 */
export const CLOSURE_ALIASES: Readonly<Record<string, HumanClosureCodeValue>> = {
  误报: 'FALSE_POSITIVE',
  真实事件: 'TRUE_POSITIVE',
  真实攻击: 'TRUE_POSITIVE',
  真阳性: 'TRUE_POSITIVE',
  良性: 'BENIGN_TRUE_POSITIVE',
  已授权: 'BENIGN_TRUE_POSITIVE',
  真实但无害: 'BENIGN_TRUE_POSITIVE',
  重复: 'DUPLICATE',
  运维故障: 'OPS_RESOLVED',
  已恢复: 'OPS_RESOLVED',
  无需处理: 'NO_ACTION_NEEDED',
}

/** 只认六个人工结案码（大小写不敏感）与上面的别名；AUTO_* 是系统专用，群里给不了 */
export function parseClosureCode(raw: string): HumanClosureCodeValue | null {
  const s = raw.trim()
  const upper = s.toUpperCase()
  if ((HUMAN_CLOSURE_CODES as readonly string[]).includes(upper)) return upper as HumanClosureCodeValue
  return CLOSURE_ALIASES[s] ?? null
}

/**
 * 按 Telegram 单条上限切段。优先在换行处断开（后半段不到一半长才硬切），不把一个代理对劈成两半。
 * 长度按 UTF-16 码元计，与 Telegram 的计数口径一致。
 */
export function splitText(text: string, limit = TG_TEXT_LIMIT): string[] {
  const parts: string[] = []
  let rest = text
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit)
    if (cut < limit / 2) cut = limit
    // 断点前一个是高位代理：往前挪一位，整个字符留给下一段
    const code = rest.charCodeAt(cut - 1)
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1
    parts.push(rest.slice(0, cut))
    rest = rest.slice(cut).replace(/^\n/, '')
  }
  if (rest.length || !parts.length) parts.push(rest)
  return parts
}
