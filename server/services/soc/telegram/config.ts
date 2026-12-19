// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * TELEGRAM 渠道配置的纯定义（无数据库依赖）：configs 路由的校验、webhook-notify 的投递
 * 与 channels.ts 的读取共用这一份，口径不漂移。
 *
 * NotificationChannel.config = { chatId, forumTopics, topicThreadId?, secret }：
 *   - chatId：群组的数字 chat_id（超级群是 -100 开头的负数）。只收数字 —— 入站校验要拿
 *     update 里的数字 chat.id 跟它比，@username 形式比不上
 *   - forumTopics：群组是否开了话题模式；开了一张工单一个话题，没开就用 reply 串成一串
 *   - topicThreadId：可选，群里一个已有话题的 message_thread_id（「指定话题」模式）。设了就把
 *     工单通报都发进这一个公用话题，每张单一条根消息、后续 reply 串起来；平台从不关闭 / 重开它。
 *     与 forumTopics=true 互斥：两者同时给出直接校验失败，不替管理员挑一个
 *   - role：渠道角色，`interactive`（默认，存量渠道没有这个键 = interactive）或 `notify`（仅通知）。
 *     双群部署：客户能看到的告警群配 notify，只收工单卡片、状态通报、「同一对象又触发」，入站一律忽略；
 *     值班群配 interactive，处理过程（命令、AI 调查、追问、审批、值班呼叫……）都在这里。见 NOTIFY_KINDS
 *   - secret：Bot Token，secret-box 密文。why 叫 secret 不叫 botToken：现有通知管线
 *     （notification.ts / automation.ts）把 config.secret 原样带进队列任务交给
 *     dispatchWebhook，用同一个键名事件通知就不用改那两处；出站掩码也按这个键名生效
 * NotificationChannel.webhookUrl = `telegram:<chatId>` 或 `telegram:<chatId>/<topicThreadId>`：
 *   同理是给现有管线看的投递目标，不含 token，由 configs 路由按 config 生成，不收客户端传入。
 *   why 话题 id 也编进 webhookUrl：队列任务只带 webhookUrl 与 secret，编进去事件通知就能发进
 *   指定话题，不用改那两处的任务形状；每次保存渠道都按新 config 重算，模式切换时跟着变
 */
import { z } from 'zod'

export const TELEGRAM_URL_PREFIX = 'telegram:'

export const TG_CHAT_ID_RE = /^-?\d{1,20}$/
/** Bot Token 形如 123456789:AA...（BotFather 签发） */
export const TG_TOKEN_RE = /^\d{5,15}:[A-Za-z0-9_-]{30,64}$/

/** Bot API 的 message_thread_id 是 Integer，按 32 位有符号整数的上限收 */
const TG_THREAD_ID_MAX = 2_147_483_647

/**
 * 指定话题校验失败的分类标记（zod issue.message）。面向管理员的报错文案在 routes/configs.ts
 * 按标记分别抛出 —— 错误翻译表按抛错点的字面量收录，文案不能放在这里
 */
export const TOPIC_ISSUE = {
  /** 与 forumTopics=true 同时设置 */
  conflict: 'topic-conflict',
  /** 填了 1：General 话题 */
  general: 'topic-general',
} as const

/**
 * message_thread_id=1 是 General：发到 General 本来就不带 message_thread_id，带上 1 可能被 Bot API 拒收，
 * 所以直接不收，让管理员留空
 */
const GENERAL_TOPIC_ID = 1

export const telegramConfigSchema = z
  .object({
    chatId: z.string().trim().regex(TG_CHAT_ID_RE),
    forumTopics: z.boolean().default(false),
    topicThreadId: z
      .number()
      .int()
      .min(1)
      .max(TG_THREAD_ID_MAX)
      .refine((v) => v !== GENERAL_TOPIC_ID, { message: TOPIC_ISSUE.general })
      .optional(),
    role: z.enum(['notify', 'interactive']).default('interactive'),
    secret: z.string().min(1),
  })
  .refine((c) => !(c.forumTopics && c.topicThreadId !== undefined), {
    path: ['topicThreadId'],
    message: TOPIC_ISSUE.conflict,
  })

export function telegramWebhookUrl(chatId: string, topicThreadId?: number): string {
  return topicThreadId ? `${TELEGRAM_URL_PREFIX}${chatId}/${topicThreadId}` : `${TELEGRAM_URL_PREFIX}${chatId}`
}

/** 话题段与 schema 同一口径：正整数，且不收 1（General，见 GENERAL_TOPIC_ID） */
const TG_TARGET_RE = /^(-?\d{1,20})(?:\/((?!1$)[1-9]\d{0,9}))?$/

/** 解析投递目标；形状不对返回 null。存量的 `telegram:<chatId>` 解析为不带话题 */
export function parseTelegramWebhookUrl(url: string): { chatId: string; topicThreadId: number | null } | null {
  if (!url.startsWith(TELEGRAM_URL_PREFIX)) return null
  const m = TG_TARGET_RE.exec(url.slice(TELEGRAM_URL_PREFIX.length))
  if (!m) return null
  const topicThreadId = m[2] ? Number(m[2]) : null
  if (topicThreadId !== null && topicThreadId > TG_THREAD_ID_MAX) return null
  return { chatId: m[1], topicThreadId }
}

export type TelegramChannelRole = 'notify' | 'interactive'

/**
 * 发往工单话题的消息分类，按渠道角色过滤（notifier.ts postToTicketThread）。调用方必须显式给出，
 * 不让各处自己判断「这条该不该进客户群」：
 *   - lifecycle  客户群回复卡片的两句（「[已闭环图标] TKT 已闭环」「TKT 重新处理中」），只发 notify 渠道（客户群）
 *   - status     状态变化时带操作人的一句短消息（回复在卡片下），只发 interactive 渠道
 *   - retrigger  「同一对象又触发」，只发 interactive 渠道
 *   - process    处理过程：AI 调查结论、追问的受理 / 回答 / 失败、开放接口写评论的推送、处置审批、
 *                值班呼叫、升级提醒……只发 interactive 渠道
 * 工单卡片不走这里：两类群各一张卡，状态变化原地编辑（notifier.ts onTicketCreated / refreshTicketCards）。
 *
 * why 客户群只收 lifecycle：notify 群客户能看到，只该有「收到了 / 在处理 /
 * 处理完了」，研判、建议、评论、内部 ID、操作人姓名、链接一律不进
 */
export type ChatMessageKind = 'lifecycle' | 'status' | 'retrigger' | 'process'

/** notify 渠道收得到的消息类别（另加「已接收」根消息） */
export const NOTIFY_KINDS: ReadonlySet<ChatMessageKind> = new Set(['lifecycle'])

/** 这一类消息该不该发到这个角色的渠道 */
export function channelAccepts(role: TelegramChannelRole, kind: ChatMessageKind | undefined): boolean {
  // kind 缺省按 process：漏标的消息宁可不进客户群
  const k = kind ?? 'process'
  return role === 'notify' ? NOTIFY_KINDS.has(k) : !NOTIFY_KINDS.has(k)
}

/**
 * 库里一行渠道是不是「仅通知」的 TELEGRAM 渠道（读原始 config JSON，不解密）。
 * 事件通知管线与自动化「发通知」动作据此跳过它：客户群只收工单卡片与两种回复句
 */
export function isNotifyOnlyChannel(ch: { type: string; config: unknown }): boolean {
  return ch.type === 'TELEGRAM' && (ch.config as { role?: unknown } | null)?.role === 'notify'
}
