// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 工单话题：建单时在群里开一个话题（或一条根消息）发一张工单卡片，之后状态变化原地编辑这张卡，进展回复在卡片下。
 * 三种模式，由渠道配置决定（见 config.ts）：
 *   - 话题模式（forumTopics）：一张工单一个话题，结案关闭、重开时重开 —— ChatThread.externalThreadId
 *   - 指定话题（topicThreadId）：所有工单发进同一个已有话题，每张单一张卡、后续 reply 串起来
 *     —— ChatThread.sharedThreadId。平台不拥有这个话题，绝不关闭 / 重开它
 *   - 普通群：卡片 + reply
 * 卡片样式（飞书卡片的样子）见 format.ts renderCustomerCard / renderStaffCard：
 *   - 客户群（notify）：级别、规则名、工单号、来源、状态；闭环后改成结论 + 「告警与工单已关闭」，另回复一句通知客户
 *   - 值班群（interactive）：同样排版，另加研判 / 建议 / 待补充与「查看工单」「打开 Splunk」按钮
 * 实现 contracts.ts 的 ChatNotifier，供调查 / 处置模块通过 registry 调用。
 *
 * 所有函数吞掉异常、记日志、返回 false —— 它们挂在建单与状态流转的主路径上。
 */
import { prisma } from '../../../lib/prisma'
import { logger } from '../../../lib/logger'
import type { ChatMessage, ChatNotifier } from '../contracts'
import { getRedisConnection } from '../../../lib/redis'
import { readAlertAi, type AlertAiInsight } from '../../alert-ai'
import { getAiSocSettings } from '../settings'
import { editText, errMsg, sendText, tgCall, type TgInlineButton } from './api'
import { getTenantTelegramChannel, listTenantTelegramChannels, type TelegramChannel } from './channels'
import { recordBotMessage } from './bot-messages'
import { channelAccepts, type TelegramChannelRole } from './config'
import {
  cardAnalysis,
  cardPhase,
  closureConclusion,
  customerClosedReply,
  customerReopenedReply,
  primaryEntity,
  renderCustomerCard,
  renderStaffCard,
  retriggerNote,
  splitText,
  staffStatusReply,
  topicName,
  type AnalystBrief,
  type CardState,
} from './format'
import type { StatusChangeDetail } from '../module'

/** callback_data 上限 64 字节（Telegram 限制） */
const CALLBACK_DATA_MAX = 64

const TERMINAL = new Set(['RESOLVED', 'CLOSED'])

// ================================================================
// 卡片数据：每次都按工单的最新状态整张重渲染
// ================================================================

/** 卡片与「又触发」都要的告警字段；rawPayload 只为取 Splunk 的 risk_object / results_link */
const CARD_ALERT_SELECT = {
  title: true,
  severity: true,
  ruleName: true,
  sourceIps: true,
  destIps: true,
  usernames: true,
  rawPayload: true,
} as const

/** ES 风险类 notable 的 risk_object：插件报文在 result 里，直推的在顶层；可能是数组（取第一个） */
export function riskObjectOf(rawPayload: unknown): string | null {
  const p = rawPayload && typeof rawPayload === 'object' ? (rawPayload as Record<string, unknown>) : {}
  const result = p.result && typeof p.result === 'object' ? (p.result as Record<string, unknown>) : {}
  const v = result.risk_object ?? p.risk_object
  const first = Array.isArray(v) ? v[0] : v
  return typeof first === 'string' && first.trim() ? first.trim() : null
}

/**
 * Splunk 告警动作报文的 results_link：顶层字段（alert-normalize.ts 入库时原样留在 rawPayload，另附进描述末尾）。
 * 这里只取字符串，是否是安全的 http(s) 地址由 format.ts safeExternalLink 判
 */
export function resultsLinkOf(rawPayload: unknown): string | null {
  const p = rawPayload && typeof rawPayload === 'object' ? (rawPayload as Record<string, unknown>) : {}
  return typeof p.results_link === 'string' ? p.results_link : null
}

function cardAlertOf(row: {
  title: string
  severity: string
  ruleName: string | null
  sourceIps: string[]
  destIps?: string[]
  usernames: string[]
  rawPayload: unknown
}) {
  return {
    title: row.title,
    severity: row.severity,
    ruleName: row.ruleName,
    sourceIps: row.sourceIps,
    destIps: row.destIps ?? [],
    usernames: row.usernames,
    riskObject: riskObjectOf(row.rawPayload),
    resultsLink: resultsLinkOf(row.rawPayload),
  }
}

/** 本单名下的告警 id（去内部 ID 用）；查不到就当没有，不拦通报 */
async function alertIdsOf(tenantId: string, ticketId: string): Promise<string[]> {
  const rows = await prisma.alert
    .findMany({ where: { tenantId, ticketId }, select: { id: true }, take: 200 })
    .catch(() => [] as Array<{ id: string }>)
  return rows.map((r) => r.id)
}

interface InvestigationRow {
  id: string
  status: string
  verdict: string | null
  summary: string | null
  report: unknown
  finishedAt: Date | null
}

/** 最新一份有结论的调查（DONE / BUDGET_EXHAUSTED）；没有返回 null */
async function latestInvestigation(tenantId: string, ticketId: string): Promise<InvestigationRow | null> {
  const rows = (await prisma.aiInvestigation
    .findMany({
      where: { tenantId, ticketId },
      select: { id: true, status: true, verdict: true, summary: true, report: true, finishedAt: true },
      orderBy: { finishedAt: 'desc' },
      take: 5,
    })
    .catch(() => [])) as InvestigationRow[]
  return (
    rows
      .filter((r) => r.status === 'DONE' || r.status === 'BUDGET_EXHAUSTED')
      .sort((a, b) => (b.finishedAt?.getTime() ?? 0) - (a.finishedAt?.getTime() ?? 0))[0] ?? null
  )
}

interface CardData {
  ticket: {
    id: string
    ticketNumber: string
    title: string
    priority: string
    status: string
    closureCode: string | null
    closureNote: string | null
    closureNoteSource: string | null
  }
  alert: (ReturnType<typeof cardAlertOf> & { ai: AlertAiInsight | null }) | null
  alertIds: string[]
  investigation: InvestigationRow | null
}

async function loadCardData(tenantId: string, ticketId: string): Promise<CardData | null> {
  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, tenantId },
    select: {
      id: true,
      ticketNumber: true,
      title: true,
      priority: true,
      status: true,
      closureCode: true,
      closureNote: true,
      closureNoteSource: true,
    },
  })
  if (!ticket) return null
  const row = await prisma.alert.findFirst({
    where: { tenantId, ticketId },
    orderBy: { createdAt: 'asc' },
    select: { ...CARD_ALERT_SELECT, aiInsight: true },
  })
  return {
    ticket: {
      ...ticket,
      status: String(ticket.status),
      closureCode: (ticket.closureCode as string | null) ?? null,
      closureNote: ticket.closureNote ?? null,
      closureNoteSource: ticket.closureNoteSource ?? null,
    },
    alert: row ? { ...cardAlertOf(row), ai: readAlertAi(row.aiInsight) } : null,
    alertIds: await alertIdsOf(tenantId, ticketId),
    investigation: await latestInvestigation(tenantId, ticketId),
  }
}

/** 值班群卡片上的研判 / 建议 / 待补充：有调查结果用调查的，没有就用告警报文里客户侧给的 ai 字段 */
function analysisOf(data: CardData, ids: string[]): CardState['analysis'] {
  const inv = data.investigation
  let a: ReturnType<typeof cardAnalysis> | null = null
  if (inv) {
    const report = (inv.report && typeof inv.report === 'object' ? inv.report : {}) as {
      brief?: AnalystBrief | null
      budget?: { exhausted?: unknown }
    }
    a = cardAnalysis({
      verdict: inv.verdict ?? 'UNDETERMINED',
      brief: report.brief ?? null,
      // summary 末尾的「> 调查预算已用完…」是给工单页看的提示，卡片里另写一项待补充
      fallbackText: (inv.summary ?? '').replace(/^>.*$/gm, ''),
      extraMissing: report.budget?.exhausted ? ['部分查证未完成'] : [],
      internalIds: [...ids, inv.id],
    })
  } else if (data.alert?.ai) {
    const ai = data.alert.ai
    a = cardAnalysis({
      verdict: null,
      brief: { judgement: ai.summary ?? '', advice: ai.recommended_actions ?? [], missing: [] },
      likelyFalsePositive: ai.is_likely_false_positive === true,
      internalIds: ids,
    })
  }
  return a && (a.judgement || a.advice || a.missing) ? a : null
}

/** 卡片上的主实体与标签（来源 / 目标） */
function entityOf(data: CardData): { entity: string | null; entityIsTarget: boolean } {
  const e = data.alert ? primaryEntity(data.alert) : null
  return { entity: e?.value ?? null, entityIsTarget: e?.target ?? false }
}

/** 某个群里这张卡此刻该是什么样 */
function cardStateFor(role: TelegramChannelRole, data: CardData, closedSilently: boolean): CardState {
  const t = data.ticket
  const ids = [t.id, ...data.alertIds]
  const phase = cardPhase(t.status, { customer: role === 'notify', closedSilently })
  return {
    ticketId: t.id,
    ticketNumber: t.ticketNumber,
    priority: t.priority,
    rule: data.alert?.ruleName?.trim() || data.alert?.title?.trim() || t.title,
    ...entityOf(data),
    phase,
    // 结案说明按说明本身的来源判断要不要清洗：只有分析员写的（user）不清洗，存量没有来源的按机器写的处理
    conclusion: phase === 'closed' ? closureConclusion(t.closureCode, t.closureNote, t.closureNoteSource !== 'user', ids) : '',
    ...(role === 'interactive' ? { analysis: analysisOf(data, ids), resultsLink: data.alert?.resultsLink ?? null } : {}),
  }
}

function renderFor(role: TelegramChannelRole, state: CardState): { text: string; buttons: TgInlineButton[][] } {
  if (role === 'notify') return { text: renderCustomerCard(state), buttons: [] }
  return renderStaffCard(state, process.env.WEBSITE_DOMAIN)
}

// ================================================================
// 建单
// ================================================================

export async function onTicketCreated(tenantId: string, ticketId: string): Promise<void> {
  try {
    const settings = await getAiSocSettings(tenantId)
    if (settings.mode === 'OFF') return
    const channels = await listTenantTelegramChannels(tenantId)
    if (!channels.length) return
    const data = await loadCardData(tenantId, ticketId)
    if (!data) return
    // 两类群各发一张卡（固定模板、不交给口语化改写：改写会改动措辞与行序）
    for (const ch of channels) {
      await openThread(ch, data.ticket, renderFor(ch.role, cardStateFor(ch.role, data, false)))
    }
  } catch (err) {
    logger.error({ err: errMsg(err), tenantId, ticketId }, '[Telegram] 建单通报失败')
  }
}

async function openThread(
  ch: TelegramChannel,
  ticket: { id: string; ticketNumber: string; title: string; priority: string },
  card: { text: string; buttons: TgInlineButton[][] }
): Promise<boolean> {
  // 幂等：建单钩子被重放时不重复开话题
  const existing = await prisma.chatThread.findFirst({
    where: { tenantId: ch.tenantId, channelId: ch.id, ticketId: ticket.id },
    select: { id: true },
  })
  if (existing) return false

  let threadId: number | null = null
  if (ch.forumTopics) {
    const topic = await tgCall<{ message_thread_id: number }>(ch.token, 'createForumTopic', {
      chat_id: ch.chatId,
      name: topicName(ticket),
    })
    if (!topic.ok) {
      // 常见原因：群没开话题模式、bot 不是管理员（没有 can_manage_topics）
      logger.warn(
        { channelId: ch.id, ticketId: ticket.id, status: topic.status, desc: topic.description },
        '[Telegram] 创建话题失败'
      )
      return false
    }
    threadId = topic.result.message_thread_id
  }
  // 话题模式与指定话题在配置校验时就互斥，这里两者至多一个非空
  const sharedThreadId = threadId === null ? ch.topicThreadId : null

  const sent = await sendText(ch.token, ch.chatId, card.text, {
    threadId: threadId ?? sharedThreadId,
    parseMode: 'HTML',
    buttons: card.buttons.length ? card.buttons : undefined,
  })
  if (!sent.ok) {
    logger.warn(
      { channelId: ch.id, ticketId: ticket.id, status: sent.status, desc: sent.description },
      '[Telegram] 发送工单卡片失败'
    )
    // 照样记下线程（卡片 id 为空）：话题模式下后续进展还能发进话题；普通群 / 指定话题下，下一次状态变化或调查结果
    // 出来时 refreshCard 会补发一张卡（rootMessageId 与 cardMessageId 都为空 = 当初没发出去，不是 1.2.3 之前的旧卡）。
    // 不记的话这张单之后的进展就全挂不上了
  }

  const messageId = sent.ok ? String(sent.result.message_id) : null
  await prisma.chatThread.create({
    data: {
      tenantId: ch.tenantId,
      ticketId: ticket.id,
      channelId: ch.id,
      externalChatId: ch.chatId,
      externalThreadId: threadId !== null ? String(threadId) : null,
      rootMessageId: messageId,
      // 记下可编辑的卡片：之后状态变化原地编辑它
      cardMessageId: messageId,
      sharedThreadId: sharedThreadId !== null ? String(sharedThreadId) : null,
    },
  })
  return sent.ok
}

// ================================================================
// 卡片编辑
// ================================================================

async function openThreadsOf(tenantId: string, ticketId: string) {
  return prisma.chatThread.findMany({
    where: { tenantId, ticketId, closedAt: null },
    select: {
      id: true,
      channelId: true,
      externalChatId: true,
      externalThreadId: true,
      rootMessageId: true,
      sharedThreadId: true,
      cardMessageId: true,
      notifiedClosedSilent: true,
    },
  })
}

type OpenThread = Awaited<ReturnType<typeof openThreadsOf>>[number]

/** 话题模式 / 指定话题下，发进哪个话题（回复与退回发新卡都要带上） */
function threadIdOf(th: Pick<OpenThread, 'externalThreadId' | 'sharedThreadId'>): number | null {
  return th.externalThreadId ? Number(th.externalThreadId) : th.sharedThreadId ? Number(th.sharedThreadId) : null
}

/**
 * 同一张工单的卡片编辑串行（进程内按工单排队），并且在队列里才读最新状态：
 * 前一次编辑没完成时后一次不会开始，后开始的一定读到更新的状态，旧状态不会覆盖新状态。
 * why 不用 Redis 锁：生产是单实例（多实例时每次仍按最新状态整张重渲染，最坏是短暂乱序后被下一次编辑纠正）
 */
const cardQueues = new Map<string, Promise<unknown>>()
function serializeByTicket<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = cardQueues.get(key) ?? Promise.resolve()
  const next = prev.catch(() => undefined).then(fn)
  cardQueues.set(key, next)
  void next
    .finally(() => {
      if (cardQueues.get(key) === next) cardQueues.delete(key)
    })
    .catch(() => undefined)
  return next
}

/**
 * 编辑一个群里的卡片；没有可编辑的卡（1.2.3 之前的旧卡、卡片当初没发出去）或原卡改不了（被删、不可编辑、群迁移）时
 * 发一张新卡并记下 message_id。「内容没变」当成功。返回卡片此刻是否是最新的样子
 */
async function refreshCard(ch: TelegramChannel, th: OpenThread, tenantId: string, ticketId: string, card: { text: string; buttons: TgInlineButton[][] }) {
  if (th.cardMessageId) {
    const r = await editText(ch.token, th.externalChatId, Number(th.cardMessageId), card.text, { parseMode: 'HTML', buttons: card.buttons })
    if (r.ok) return true
    if (!r.gone) {
      logger.warn({ channelId: ch.id, status: r.status, desc: r.description }, '[Telegram] 编辑工单卡片失败')
      return false
    }
  }
  // 发新卡：话题模式带 message_thread_id；普通群 reply 旧根消息，挂在同一串里
  const sent = await sendText(ch.token, th.externalChatId, card.text, {
    threadId: threadIdOf(th),
    replyTo: !th.externalThreadId && th.rootMessageId ? Number(th.rootMessageId) : null,
    parseMode: 'HTML',
    buttons: card.buttons.length ? card.buttons : undefined,
  })
  if (!sent.ok) {
    logger.warn({ channelId: ch.id, status: sent.status, desc: sent.description }, '[Telegram] 补发工单卡片失败')
    return false
  }
  await prisma.chatThread.updateMany({ where: { id: th.id, tenantId }, data: { cardMessageId: String(sent.result.message_id) } })
  // 群里回复新卡也要能定位到这张单
  if (ch.role === 'interactive') {
    await recordBotMessage({ tenantId, channelId: ch.id, chatId: th.externalChatId, messageId: sent.result.message_id, ticketId })
  }
  return true
}

/**
 * 客户群里 1.2.3 之前的旧单：有旧根消息、没有可编辑卡片记录。产品口径 B：客户群不给旧单补发卡片，
 * 状态变化时也不发「已闭环」「重新处理中」—— 一批旧单逐个结案时客户群一条都不收。值班群照常补发。
 * 根消息也为空的是当初卡片没发出去的新单，照常补发
 */
function isLegacyCustomerThread(ch: TelegramChannel, th: Pick<OpenThread, 'cardMessageId' | 'rootMessageId'>): boolean {
  return ch.role === 'notify' && !th.cardMessageId && !!th.rootMessageId
}

/**
 * 按工单的最新状态重渲染并编辑各群的卡片（可按角色只刷一类群）。
 * 返回：这些群的卡片是否都已是最新样子（编辑成功、内容没变或已补发新卡）；一个可刷的群都没有返回 false
 */
export async function refreshTicketCards(tenantId: string, ticketId: string, role?: TelegramChannelRole): Promise<boolean> {
  try {
    return await serializeByTicket(`${tenantId}:${ticketId}`, async () => {
      const threads = await openThreadsOf(tenantId, ticketId)
      if (!threads.length) return false
      const data = await loadCardData(tenantId, ticketId)
      if (!data) return false
      let any = false
      let allOk = true
      for (const th of threads) {
        const ch = await getTenantTelegramChannel(tenantId, th.channelId)
        if (!ch || (role && ch.role !== role)) continue
        // 客户群里的旧单（1.2.3 之前发的旧卡，没有可编辑记录）：不补发新卡（产品口径 B），什么都不发
        if (isLegacyCustomerThread(ch, th)) continue
        any = true
        const card = renderFor(ch.role, cardStateFor(ch.role, data, th.notifiedClosedSilent === true))
        if (!(await refreshCard(ch, th, tenantId, ticketId, card))) allOk = false
      }
      return any && allOk
    })
  } catch (err) {
    logger.error({ err: errMsg(err), tenantId, ticketId }, '[Telegram] 刷新工单卡片失败')
    return false
  }
}

// ================================================================
// 话题内发消息 / 关闭
// ================================================================

/** 按钮数据超长的直接丢掉整行按钮，而不是发出一个按不动的按钮 */
function toKeyboard(message: ChatMessage) {
  if (!message.buttons?.length) return undefined
  const rows = message.buttons
    .map((row) =>
      row
        .filter((b) => b.text && Buffer.byteLength(b.data, 'utf8') <= CALLBACK_DATA_MAX)
        .map((b) => ({ text: b.text.slice(0, 64), callback_data: b.data }))
    )
    .filter((row) => row.length)
  return rows.length ? rows : undefined
}

/** 往一个话题里发一条（必要时分段）。返回是否全部发出 */
async function sendToThread(ch: TelegramChannel, th: OpenThread, tenantId: string, ticketId: string, message: ChatMessage) {
  // why 用建单时记下的 sharedThreadId 而不是渠道当前的 topicThreadId：根消息落在哪个话题，
  // 后续就得发进哪个话题，reply 才挂得上。管理员之后改了模式或换了话题，只影响新工单
  const threadId = threadIdOf(th)
  // 非独占话题（普通群 / 指定话题）靠 reply 把同一张工单的消息串起来；
  // 指定了 replyTo（回复卡片、AI 追问的回答）且就在这个群里的，改为回复那条消息
  const replyTo =
    message.replyTo && message.replyTo.chatId === th.externalChatId
      ? message.replyTo.messageId
      : !th.externalThreadId && th.rootMessageId
        ? Number(th.rootMessageId)
        : null
  // 超过单条上限就分段发（开放接口写回的评论最长 2 万字），按钮只挂在最后一段
  const parts = splitText(message.text)
  // HTML 只在单段时启用：分段可能截在标签中间
  const parseMode = parts.length === 1 ? message.parseMode : undefined
  for (let i = 0; i < parts.length; i++) {
    const res = await sendText(ch.token, th.externalChatId, parts[i], {
      threadId,
      replyTo,
      parseMode,
      buttons: i === parts.length - 1 ? toKeyboard(message) : undefined,
    })
    if (!res.ok) {
      logger.warn({ channelId: ch.id, ticketId, status: res.status, desc: res.description }, '[Telegram] 话题发消息失败')
      // 中间一段发不出去就停：后面的段落脱离上下文没意义，也别在限流时继续撞
      return false
    }
    // 每一段都记下：群里回复其中任何一条都能定位到这张单（commands.ts locateTicketThread）。
    // 仅通知的群不收入站，记了也没人用
    if (ch.role === 'interactive') {
      await recordBotMessage({ tenantId, channelId: ch.id, chatId: th.externalChatId, messageId: res.result.message_id, ticketId })
    }
  }
  return true
}

/** 回复这个群里的工单卡片（没有可编辑卡片记录的旧单回复根消息） */
function replyToCard(th: OpenThread): ChatMessage['replyTo'] {
  const id = th.cardMessageId ?? th.rootMessageId
  return id ? { chatId: th.externalChatId, messageId: Number(id) } : undefined
}

export async function postToTicketThread(tenantId: string, ticketId: string, message: ChatMessage): Promise<boolean> {
  try {
    const threads = await openThreadsOf(tenantId, ticketId)
    let any = false
    for (const th of threads) {
      const ch = await getTenantTelegramChannel(tenantId, th.channelId)
      if (!ch) continue
      // 按渠道角色过滤：客户群（notify）只收生命周期回复，其余只进值班群（config.ts channelAccepts）
      if (!channelAccepts(ch.role, message.kind)) continue
      if (await sendToThread(ch, th, tenantId, ticketId, message)) any = true
    }
    return any
  } catch (err) {
    logger.error({ err: errMsg(err), tenantId, ticketId }, '[Telegram] 话题发消息失败')
    return false
  }
}

/**
 * 客户群（role=notify）回复卡片的两句：闭环「[已闭环图标] TKT-xxx 已闭环」、重开「TKT-xxx 重新处理中」（卡片编辑不触发提醒，靠这句通知客户）。
 * 去重作用在这两句上（卡片编辑本身幂等），「发没发过」记在 ChatThread 上，用条件更新占位：多实例并发、钩子重放都只有一个发得出去。
 * 先占位再发（至多一次）：发失败就少一条，不会重复刷客户群。
 *  - 进 RESOLVED / CLOSED：notifiedClosedAt 为空才发 —— RESOLVED→CLOSED 连着两次只发一条
 *  - 离开终态（从 RESOLVED / CLOSED 出来，或转 REOPENED）：客户见过闭环（非静默占位）才发「重新处理中」，并清空它
 *  - 进 IN_PROGRESS 只编辑卡片，不发消息
 * 静默流转（silent）不发任何消息、不改卡，但要维护占位（客户没见过的东西不能晚些再冒出来）：
 *  - 静默进终态：占闭环位并记 notifiedClosedSilent=true —— 之后 RESOLVED→CLOSED 不会再推闭环
 *  - 离开终态：清掉闭环位；是静默占的位（客户没见过闭环）就不发「重新处理中」。重开后再正常闭环照常发
 *  - 静默闭环之后又有一次非静默的进终态（如人工 RESOLVED→CLOSED）：卡片改成已闭环（清掉静默标记），但不回复；
 *    之后重开就按「客户见过闭环」走，卡片改回并回复「重新处理中」
 * 只占位、算出要回复什么，不发：调用方先按新的占位重渲染卡片，再发回复（sendLifecycleReplies）
 */
async function claimLifecycle(
  tenantId: string,
  ticketId: string,
  ticketNumber: string,
  from: string,
  to: string,
  detail: StatusChangeDetail | undefined
): Promise<Array<{ threadId: string; text: string }>> {
  const leavingTerminal = TERMINAL.has(from) || to === 'REOPENED'
  const silent = !!detail?.silent
  const threads = await openThreadsOf(tenantId, ticketId)
  const replies: Array<{ threadId: string; text: string }> = []
  for (const th of threads) {
    const ch = await getTenantTelegramChannel(tenantId, th.channelId)
    if (!ch || ch.role !== 'notify') continue
    // 客户群里的旧单不补卡、也不回复（口径 B）
    if (isLegacyCustomerThread(ch, th)) continue
    let text: string | null = null
    if (TERMINAL.has(to)) {
      const claimed = await prisma.chatThread.updateMany({
        where: { id: th.id, tenantId, notifiedClosedAt: null },
        data: { notifiedClosedAt: new Date(), notifiedClosedSilent: silent },
      })
      if (claimed.count && !silent) text = customerClosedReply(ticketNumber)
      else if (!claimed.count && !silent) {
        // 静默占的位遇到非静默的终态流转：清掉静默标记，卡片随后按已闭环渲染；不回复
        await prisma.chatThread.updateMany({
          where: { id: th.id, tenantId, notifiedClosedSilent: true },
          data: { notifiedClosedSilent: false },
        })
      }
    } else if (leavingTerminal) {
      // 先认「客户见过的闭环」：发「重新处理中」；再清静默占的位：不发
      const reopened = await prisma.chatThread.updateMany({
        where: { id: th.id, tenantId, notifiedClosedAt: { not: null }, notifiedClosedSilent: false },
        data: { notifiedClosedAt: null },
      })
      if (reopened.count) {
        if (!silent) text = customerReopenedReply(ticketNumber)
      } else {
        await prisma.chatThread.updateMany({
          where: { id: th.id, tenantId, notifiedClosedAt: { not: null }, notifiedClosedSilent: true },
          data: { notifiedClosedAt: null, notifiedClosedSilent: false },
        })
      }
    }
    if (text) replies.push({ threadId: th.id, text })
  }
  return replies
}

/** 发客户群的回复句：重新读线程（卡片可能刚补发过），回复挂在最新那张卡下 */
async function sendLifecycleReplies(tenantId: string, ticketId: string, replies: Array<{ threadId: string; text: string }>) {
  if (!replies.length) return
  const threads = await openThreadsOf(tenantId, ticketId)
  for (const r of replies) {
    const th = threads.find((t) => t.id === r.threadId)
    if (!th) continue
    const ch = await getTenantTelegramChannel(tenantId, th.channelId)
    if (!ch) continue
    await sendToThread(ch, th, tenantId, ticketId, { kind: 'lifecycle', text: r.text, replyTo: replyToCard(th) })
  }
}

/** 值班群：状态变化后回复卡片一句带操作人的短消息（「张三 已认领」「服务台 已解决：误报」） */
async function postStaffStatusReply(tenantId: string, ticketId: string, to: string, detail: StatusChangeDetail | undefined) {
  if (!detail) return
  const text = staffStatusReply({ actorUserId: detail.actorUserId, actorName: detail.actorName, actorSource: detail.actorSource, to, closureCode: detail.closureCode })
  // 卡片刚刷新过，可能补发了新卡：重新读一遍，回复挂在最新那张卡下
  const threads = await openThreadsOf(tenantId, ticketId)
  for (const th of threads) {
    const ch = await getTenantTelegramChannel(tenantId, th.channelId)
    if (!ch || ch.role !== 'interactive') continue
    await sendToThread(ch, th, tenantId, ticketId, { kind: 'status', text, replyTo: replyToCard(th) })
  }
}

export async function closeTicketThread(tenantId: string, ticketId: string): Promise<void> {
  try {
    const threads = await openThreadsOf(tenantId, ticketId)
    for (const th of threads) {
      // 只关工单独占的话题；指定话题记在 sharedThreadId，是公用的，只记 closedAt、不碰平台侧
      if (th.externalThreadId) {
        const ch = await getTenantTelegramChannel(tenantId, th.channelId)
        if (ch) {
          const res = await tgCall(ch.token, 'closeForumTopic', {
            chat_id: th.externalChatId,
            message_thread_id: Number(th.externalThreadId),
          })
          if (!res.ok) logger.warn({ channelId: ch.id, ticketId, desc: res.description }, '[Telegram] 关闭话题失败')
        }
      }
      // 平台侧关不掉也记 closedAt：工单已结案，之后不该再往里发
      await prisma.chatThread.updateMany({ where: { id: th.id, tenantId }, data: { closedAt: new Date() } })
    }
  } catch (err) {
    logger.error({ err: errMsg(err), tenantId, ticketId }, '[Telegram] 关闭话题失败')
  }
}

/** 已关单的工单被重新打开：话题也重新打开，否则后续进展无处可发 */
async function reopenTicketThread(tenantId: string, ticketId: string): Promise<void> {
  const threads = await prisma.chatThread.findMany({
    where: { tenantId, ticketId, closedAt: { not: null } },
    select: { id: true, channelId: true, externalChatId: true, externalThreadId: true },
  })
  for (const th of threads) {
    const ch = await getTenantTelegramChannel(tenantId, th.channelId)
    if (!ch) continue
    // 同关闭：只重开独占话题，公用的指定话题从没被平台关过
    if (th.externalThreadId) {
      const res = await tgCall(ch.token, 'reopenForumTopic', {
        chat_id: th.externalChatId,
        message_thread_id: Number(th.externalThreadId),
      })
      if (!res.ok) logger.warn({ channelId: ch.id, ticketId, desc: res.description }, '[Telegram] 重开话题失败')
    }
    await prisma.chatThread.updateMany({ where: { id: th.id, tenantId }, data: { closedAt: null } })
  }
}

export async function onTicketStatusChanged(
  tenantId: string,
  ticketId: string,
  from: string,
  to: string,
  detail?: StatusChangeDetail
): Promise<void> {
  try {
    if (from === to) return
    const ticket = await prisma.ticket.findFirst({ where: { id: ticketId, tenantId }, select: { ticketNumber: true } })
    if (!ticket) return
    // 静默结案（开放接口 notify=false，批量结案不刷屏）：两类群都不改卡、不回复，话题也不动，审计与时间线由调用方注明。
    // 只在这一处判断，各类通报都从这里出；客户群的闭环占位照样维护（claimLifecycle 的 silent 分支，不发消息）
    if (detail?.silent) {
      await claimLifecycle(tenantId, ticketId, ticket.ticketNumber, from, to, detail)
      return
    }
    if (from === 'CLOSED') await reopenTicketThread(tenantId, ticketId)
    // 先占位（决定客户群卡片按什么阶段画、要不要回复）→ 改卡 → 回复 → 最后关话题（话题关闭后只有管理员能发言）
    const replies = await claimLifecycle(tenantId, ticketId, ticket.ticketNumber, from, to, detail)
    await refreshTicketCards(tenantId, ticketId)
    await postStaffStatusReply(tenantId, ticketId, to, detail)
    await sendLifecycleReplies(tenantId, ticketId, replies)
    if (to === 'CLOSED') await closeTicketThread(tenantId, ticketId)
  } catch (err) {
    logger.error({ err: errMsg(err), tenantId, ticketId }, '[Telegram] 状态通报失败')
  }
}

// ================================================================
// 告警并入已有工单
// ================================================================

/** 同一张工单「又触发」通知的最小间隔 */
export const RETRIGGER_THROTTLE_SEC = 600
export const retriggerKey = (tenantId: string, ticketId: string) => `soc:tg:retrigger:${tenantId}:${ticketId}`

/**
 * 告警并入已有工单（同指纹去重计数、按实体关联归并、复发拉回，都经 afterAlertLinked）后在卡片下回复一条（只进值班群）。
 * 同一张单 10 分钟内最多一条（Redis SET NX EX）：告警风暴时一条规则每分钟触发几十次，逐条回复会把群刷爆；
 * 节流期内并入的不补发，下一条的「累计次数」里都算着。先占节流再查库，失败了也不重试 —— 少一条提醒无妨
 */
export async function onAlertLinked(tenantId: string, ticketId: string, alertId: string): Promise<void> {
  try {
    // 先抢节流再读设置：告警风暴时这个钩子每秒被调几十次，绝大多数在节流期内，不该每次都去读租户设置。
    // 代价是 mode=OFF 的租户也会占一个节流键（10 分钟后自动过期），无害
    const got = await getRedisConnection().set(retriggerKey(tenantId, ticketId), '1', 'EX', RETRIGGER_THROTTLE_SEC, 'NX')
    if (got !== 'OK') return
    const settings = await getAiSocSettings(tenantId)
    if (settings.mode === 'OFF') return
    const [ticket, alert, counts] = await Promise.all([
      prisma.ticket.findFirst({ where: { id: ticketId, tenantId, isDeleted: false }, select: { ticketNumber: true } }),
      prisma.alert.findFirst({ where: { id: alertId, tenantId, ticketId }, select: CARD_ALERT_SELECT }),
      prisma.alert.aggregate({ where: { tenantId, ticketId }, _sum: { occurrenceCount: true } }),
    ])
    if (!ticket || !alert) return
    await postToTicketThread(tenantId, ticketId, {
      kind: 'retrigger',
      text: retriggerNote(ticket.ticketNumber, cardAlertOf(alert), counts._sum.occurrenceCount ?? 1),
    })
  } catch (err) {
    logger.error({ err: errMsg(err), tenantId, ticketId }, '[Telegram] 告警并入通知失败')
  }
}

/**
 * 发到租户的每个值班群（不进工单话题）：值班呼叫、交接班。话题模式的群发在 General；
 * 指定话题的群发进那个话题 —— 客户要的是这个渠道发出的消息全在一个话题里。
 * 这里读渠道当前配置即可：这些消息不 reply 任何根消息，不存在「跟着根消息走」的问题
 */
export async function postToChannels(tenantId: string, message: ChatMessage): Promise<boolean> {
  try {
    const channels = await listTenantTelegramChannels(tenantId)
    let any = false
    for (const ch of channels) {
      // 值班呼叫、交接班是处理过程，不进客户群
      if (ch.role === 'notify') continue
      const res = await sendText(ch.token, ch.chatId, message.text, {
        threadId: ch.topicThreadId,
        buttons: toKeyboard(message),
      })
      if (res.ok) any = true
      else logger.warn({ channelId: ch.id, status: res.status, desc: res.description }, '[Telegram] 值班群发消息失败')
    }
    return any
  } catch (err) {
    logger.error({ err: errMsg(err), tenantId }, '[Telegram] 值班群发消息失败')
    return false
  }
}

export const telegramChatNotifier: ChatNotifier = {
  postToTicketThread,
  closeTicketThread,
  postToChannels,
  refreshTicketCards,
}
