// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { prisma } from '../lib/prisma'
import { logger } from '../lib/logger'
import { renderTemplate } from '../lib/template'
import type { NotificationEvent } from './notification'

/**
 * 通知模板（3-2）。
 *
 * 设计取舍：**硬编码文案保留为兜底默认值**，模板表是可选覆盖层。
 * why：模板配错/被删/租户从没配过，都不该让通知发不出去 —— 通知是运维链路的
 * 最后一环，静默不发比发得难看严重得多。所以这里只回答一个问题：
 * 「这个 (事件, 渠道) 有没有可用的自定义模板」，没有就返回 null，
 * 调用方照原样走 email.ts / buildNotificationContent 的默认渲染。
 *
 * NotificationRule 表本轮**不启用**：订阅关系已经由 NotificationChannel.events
 * 承担且在跑，再上一套 event → channels 的规则表会变成两处真源。
 * 等真出现「同一事件按条件分流到不同人」的需求再启用它。
 */

// ========== 渠道口径 ==========

/**
 * 模板的 channel 列是 Prisma 的 ChannelType 枚举，里面**没有 IN_APP**
 * （站内信是本系统自己的 Notification 表，不是外部通道）。
 *
 * 所以本轮站内信不走模板，保持默认文案。给枚举加 IN_APP 需要
 * `ALTER TYPE ... ADD VALUE`，Postgres 加了删不掉；等站内信真有定制需求，
 * 再连同「模板渠道」是否该独立成自己的枚举一起决定，别为了对称先烧一个值进去。
 */
export type TemplateChannel =
  | 'EMAIL'
  | 'TEAMS'
  | 'FEISHU'
  | 'DINGTALK'
  | 'WECOM'
  | 'SLACK'
  | 'SMS'
  | 'WEBHOOK'

export interface TemplateContent {
  subject?: string
  body?: string
  title?: string
  text?: string
}

export interface RenderedTemplate {
  subject: string
  body: string
}

/**
 * 模板可用的变量。集中在这里定义，既是渲染时的取值源，
 * 也是界面上「可用变量」提示的唯一真源。
 */
export const TEMPLATE_VARIABLES = [
  'ticketNumber',
  'title',
  'priority',
  'status',
  'assigneeName',
  'description',
  'url',
  'authorName',
  'commentPreview',
  'slaNode',
  'slaDueAt',
  'slaDelayMinutes',
  'fromLevel',
  'toLevel',
  'escalationReason',
] as const

export function buildTemplateVars(
  ticket: {
    id: string
    ticketNumber: string
    title: string
    priority: string
    status: string
    assigneeName?: string | null
    description?: string
  },
  websiteDomain: string,
  extra?: Record<string, unknown>
): Record<string, unknown> {
  return {
    ticketNumber: ticket.ticketNumber,
    title: ticket.title,
    priority: ticket.priority,
    status: ticket.status,
    assigneeName: ticket.assigneeName ?? '',
    description: ticket.description ?? '',
    url: `${websiteDomain}/tickets/${ticket.id}`,
    ...(extra ?? {}),
  }
}

/**
 * 查找并渲染 (租户, 事件, 渠道) 的自定义模板。
 *
 * 返回 null = 没有可用模板，调用方回落默认文案。
 * 模板正文按 HTML 处理，**变量值一律转义** —— 模板本体是管理员写的，
 * 但变量值来自工单标题/评论这类用户输入，不转义就是把用户内容当 HTML 执行。
 */
export async function renderEventTemplate(
  tenantId: string,
  event: NotificationEvent,
  channel: TemplateChannel,
  vars: Record<string, unknown>
): Promise<RenderedTemplate | null> {
  let tpl
  try {
    tpl = await prisma.notificationTemplate.findFirst({
      where: { tenantId, eventType: event, channel: channel as never, isActive: true },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, name: true, content: true },
    })
  } catch (err) {
    // 查模板失败不该让通知发不出去
    logger.error({ err: (err as Error).message }, '[NotificationTemplate] 查询失败，回落默认文案')
    return null
  }
  if (!tpl) return null

  const content = (tpl.content ?? {}) as TemplateContent
  const rawSubject = content.subject ?? content.title ?? ''
  const rawBody = content.body ?? content.text ?? ''

  // 模板存在但两个字段都空 = 配了个空模板，按「没配」处理，别发空邮件
  if (!rawSubject.trim() && !rawBody.trim()) {
    logger.warn(`[NotificationTemplate] 模板「${tpl.name}」内容为空，回落默认文案`)
    return null
  }

  return {
    // 标题进的是邮件 Subject / IM 标题，纯文本场景，不转义
    subject: renderTemplate(rawSubject, vars),
    body: renderTemplate(rawBody, vars, { escape: true }),
  }
}

/** 纯文本预览（IM / 测试发送用）：去标签、压空白 */
export function toPlainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
