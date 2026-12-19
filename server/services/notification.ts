// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { getTenantSettings } from './tenant-settings'
import { prisma } from '../lib/prisma'
import { logger } from '../lib/logger'
import { notificationQueue } from '../lib/queue'
import { notifyJobId } from '../lib/notify-dedupe'
import { eventBus } from '../lib/event-bus'
import type { EmailBrand, EmailPayload, SmtpConfig } from './email'
import {
  renderTicketCreated,
  renderTicketAssigned,
  renderTicketResolved,
  renderTicketCommented,
  renderSlaWarning,
  renderSlaBreached,
  renderTicketEscalated,
  renderCustomEmail,
  withEmailBrand,
  emailServiceDeskName,
} from './email'
import {
  renderEventTemplate,
  buildTemplateVars,
  toPlainText,
  type TemplateChannel,
} from './notification-template'
import { isWebhookChannelType, type ChannelMessage } from './webhook-notify'
import { isNotifyOnlyChannel } from './soc/telegram/config'
import { existingSurveyUrl } from './survey'
import { SLA_NODE_LABELS } from './email-text'
import { watcherUserIds } from './watcher'
import { wantsNotification, withoutInAppOptOuts } from './notification-prefs'

// ========== 事件类型 ==========

export type NotificationEvent =
  | 'TICKET_CREATED'
  | 'TICKET_ASSIGNED'
  | 'TICKET_RESOLVED'
  | 'TICKET_COMMENTED'
  | 'TICKET_ESCALATED'
  | 'SLA_WARNING'
  | 'SLA_BREACHED'

// ========== 通知任务数据 ==========

// kind 可选，缺省视为 email —— 兼容升级前已在 Redis 里排队的旧任务
export interface EmailJobData {
  kind?: 'email'
  channelId: string
  channelName: string
  smtpConfig: SmtpConfig
  email: EmailPayload
  tenantId: string
  event: NotificationEvent
  ticketId?: string
}

export interface WebhookJobData {
  kind: 'webhook'
  channelId: string
  channelName: string
  channelType: string // SLACK / WECOM / DINGTALK / FEISHU / TEAMS / WEBHOOK
  webhookUrl: string
  secret?: string
  message: ChannelMessage
  tenantId: string
  event: NotificationEvent
  ticketId?: string
}

export type NotificationJobData = EmailJobData | WebhookJobData

// ========== 收件人解析 ==========

/**
 * 根据事件类型和工单信息，解析应该通知的邮箱列表
 *
 * - TICKET_CREATED: 通知 SOC_MANAGER
 * - TICKET_ASSIGNED: 通知被分配人
 * - TICKET_RESOLVED: 通知创建人 + 负责人
 * - TICKET_COMMENTED: 通知工单参与者（负责人 + 创建人）
 * - SLA_WARNING / SLA_BREACHED: 通知负责人 + SOC_MANAGER
 */
/**
 * 从候选用户中挑出应收邮件的收件人（纯函数，便于测试）。
 * 尊重用户的邮件通知开关：仅当 emailNotifications 显式为 false 才排除；
 * 缺省（true/null/undefined）照常收。去重后返回邮箱列表。
 */
export function pickEmailRecipients(
  users: Array<{ email: string; emailNotifications?: boolean | null }>
): string[] {
  const set = new Set<string>()
  for (const u of users) {
    if (u.emailNotifications === false) continue
    if (u.email) set.add(u.email)
  }
  return [...set]
}

/**
 * 关注人要收哪些事件 —— 「这单出了新情况」的时刻。
 *
 * why 不含 TICKET_CREATED：建单那一刻还没有人关注得上，名单必然是空的。
 * why 不含 TICKET_ASSIGNED：内置文案是「工单 X 已分配给您」，推给旁观者是误导；
 *   换谁处置也不是处置进展本身，真正的进展由 RESOLVED / ESCALATED 覆盖。
 * why 不含字段编辑：编辑压根没有对应的 NotificationEvent，也不该有 ——
 *   改个标签就给全体关注人推一条，名单会被人第一时间退订，通知就此失效。
 */
const WATCHER_EVENTS: NotificationEvent[] = [
  'TICKET_RESOLVED',
  'TICKET_COMMENTED',
  'TICKET_ESCALATED',
  'SLA_WARNING',
  'SLA_BREACHED',
]

/**
 * 关注人里应收通知的活跃用户。
 *
 * why 自己吞异常而不是交给 triggerNotification 的兜底：那层一 catch 整条
 * deliverNotification 就断了 —— 关注人表查挂了不该连带负责人的站内通知一起没。
 *
 * 这里不管「触发操作的人自己」：排除触发者是两个 resolver 出口处统一做的
 * （excludeActor / ids.delete），关注人和负责人走同一条口径，不在这里开特例。
 */
async function watcherRecipients(
  tenantId: string,
  event: NotificationEvent,
  ticketId?: string
): Promise<Array<{ id: string; email: string; emailNotifications: boolean; preferences: unknown }>> {
  if (!ticketId || !WATCHER_EVENTS.includes(event)) return []
  try {
    const ids = await watcherUserIds(tenantId, ticketId)
    if (!ids.length) return []
    return await prisma.user.findMany({
      where: { id: { in: ids }, tenantId, status: 'ACTIVE' },
      select: { id: true, email: true, emailNotifications: true, preferences: true },
    })
  } catch (err) {
    logger.error({ err: (err as Error).message }, `[Notification] ${event} 关注人解析失败，已跳过`)
    return []
  }
}

/**
 * 触发这次事件的人不该收到自己动作的通知。
 *
 * why 要有这条：此前整条链路都不接 actorId —— 负责人自己回一条评论，系统立刻
 * 给他自己发一封「工单有新评论」的邮件加一条站内通知。只有 @提及 那段单独排除了。
 * 单人时只是烦，接上关注人之后更明显：一个既是负责人又关注了这单的人，
 * 每次自己操作都会收到自己的回声。
 *
 * actorId 缺省（机器建单：告警 webhook、邮件建单、周期工单、SLA worker）时不排除
 * 任何人 —— 那些事件本来就没有「触发的人」。
 *
 * 排除后收件人可能为空，那是对的：一个人自己建单自己处理，本来就没人需要被通知。
 */
function excludeActor<T extends { id?: string }>(rows: T[], actorId?: string | null): T[] {
  if (!actorId) return rows
  return rows.filter((r) => r.id !== actorId)
}

async function resolveRecipients(
  tenantId: string,
  event: NotificationEvent,
  ticket: {
    ticketId?: string
    assigneeId?: string | null
    createdById?: string | null
    actorId?: string | null
  }
): Promise<string[]> {
  // 收集候选用户（含 id 与 emailNotifications），最后统一排除触发者、按偏好过滤 + 去重。
  // id 是必须的 —— 排除触发者要按 id 比，按邮箱比会在同人多邮箱时漏掉。
  const candidates: Array<{ id?: string; email: string; emailNotifications: boolean; preferences?: unknown }> = []

  // 获取工单相关人员
  const userIds: string[] = []
  if (ticket.assigneeId) userIds.push(ticket.assigneeId)
  if (ticket.createdById) userIds.push(ticket.createdById)

  if (userIds.length > 0) {
    const users = await prisma.user.findMany({
      where: { id: { in: userIds }, status: 'ACTIVE' },
      select: { id: true, email: true, role: true, emailNotifications: true, preferences: true },
    })
    const userMap = new Map(users.map((u) => [u.id, u]))

    switch (event) {
      case 'TICKET_ASSIGNED':
        if (ticket.assigneeId) {
          const u = userMap.get(ticket.assigneeId)
          if (u) candidates.push(u)
        }
        break

      case 'TICKET_RESOLVED':
      case 'TICKET_COMMENTED':
        // 通知创建人和负责人
        for (const u of users) candidates.push(u)
        break

      case 'TICKET_ESCALATED':
        // 升级是内部事务（级别、改派、原因），提单人是报单人时不发 —— 门户用户不该看到内部升级
        for (const u of users) if (u.role !== 'CUSTOMER_USER') candidates.push(u)
        break

      case 'SLA_WARNING':
      case 'SLA_BREACHED':
        // 通知负责人
        if (ticket.assigneeId) {
          const u = userMap.get(ticket.assigneeId)
          if (u) candidates.push(u)
        }
        break
    }
  }

  // TICKET_CREATED / SLA 相关：还需要通知管理员
  if (['TICKET_CREATED', 'TICKET_ESCALATED', 'SLA_WARNING', 'SLA_BREACHED'].includes(event)) {
    // 与站内通知(resolveRecipientIds)口径一致:SOC_MANAGER + OPS_ADMIN 都收
    const managers = await prisma.user.findMany({
      where: { tenantId, role: { in: ['SOC_MANAGER', 'OPS_ADMIN'] }, status: 'ACTIVE' },
      select: { id: true, email: true, emailNotifications: true, preferences: true },
    })
    candidates.push(...managers)
  }

  // 关注人并进候选；去重交给 pickEmailRecipients（按邮箱 Set），
  // 所以「关注人同时是负责人」只会收到一封
  candidates.push(...(await watcherRecipients(tenantId, event, ticket.ticketId)))

  return pickEmailRecipients(
    excludeActor(candidates, ticket.actorId).filter((u) => wantsNotification(u, event, 'email'))
  )
}

// ========== 事件触发入口 ==========

interface TicketContext {
  id: string
  tenantId: string
  ticketNumber: string
  title: string
  priority: string
  status: string
  description?: string
  assigneeId?: string | null
  assigneeName?: string | null
  createdById?: string | null
  /**
   * 触发这次事件的人。传了就把他自己从收件人里排除（见 excludeActor）。
   *
   * 机器触发的事件不传：告警 webhook / 邮件建单 / 周期工单 / SLA worker
   * 本来就没有「触发的人」，传了反而要凭空编一个。
   */
  actorId?: string | null
}

/**
 * 订阅了事件的渠道按投递路径分两组。
 *  - 仅通知的 Telegram 群（客户群）只收生命周期通知（soc/telegram/config.ts），不收事件通知
 *  - skipChat（静默流转，开放接口 notify=false）：所有 TELEGRAM 渠道都不推，邮件与其他 IM / Webhook 照常
 */
export function splitDeliveryChannels<T extends { type: string; config: unknown }>(channels: T[], skipChat: boolean) {
  return {
    emailChannels: channels.filter((ch) => ch.type === 'EMAIL'),
    webhookChannels: channels.filter(
      (ch) => isWebhookChannelType(ch.type) && !isNotifyOnlyChannel(ch) && !(skipChat && ch.type === 'TELEGRAM')
    ),
  }
}

/**
 * 触发通知事件
 *
 * 1. 查找租户下订阅了此事件的、启用的 EMAIL 通道
 * 2. 解析收件人
 * 3. 渲染邮件
 * 4. 投递到 BullMQ 队列
 */
async function deliverNotification(
  event: NotificationEvent,
  ticket: TicketContext,
  rawExtra?: {
    authorName?: string
    /** 评论作者是服务台成员（不是报单人 / 邮件发件人 / 系统）：发给报单人时署名统一「服务台」 */
    authorIsStaff?: boolean
    commentPreview?: string
    /** 评论人的个人邮件签名：只拼进发给内部人员的那份，发给报单人的不带（署名统一「服务台」） */
    emailSignature?: string
    slaNode?: string
    slaDueAt?: string
    slaDelayMinutes?: number
    fromLevel?: string
    toLevel?: string
    escalationReason?: string
    /** 静默流转（开放接口 notify=false）：不往任何 Telegram 群推，邮件、站内信等照常 */
    skipChat?: boolean
  }
) {
  const websiteDomain = process.env.WEBSITE_DOMAIN || 'http://localhost:5173'
  // 内部人员看到的预览带上评论人的个人签名（与改动前一致）；发给报单人的那份不带 ——
  // 门户和发给客户的内容统一署名「服务台」，签名里多半写着本人姓名
  const extra = rawExtra?.emailSignature
    ? { ...rawExtra, commentPreview: `${rawExtra.commentPreview ?? ''}\n\n-- \n${rawExtra.emailSignature}` }
    : rawExtra
  const customerExtra = rawExtra && { ...rawExtra, emailSignature: undefined }

  // 查找启用的、订阅了此事件的所有通道，按类型分派
  const channels = await prisma.notificationChannel.findMany({
    where: {
      tenantId: ticket.tenantId,
      enabled: true,
      events: { has: event },
    },
  })

  const { emailChannels, webhookChannels } = splitDeliveryChannels(channels, !!rawExtra?.skipChat)

  // 订阅了这个事件、却两条投递路径都不认的渠道 —— 它们会被静默跳过。
  // why 要吼一声：SMS 就是这么躺了很久（枚举里有、界面能建、订阅得上，但没有
  // 短信网关实现），值班以为配了告警短信，实际一条也收不到，日志里还什么都没有。
  // 写入口已经不再接受 SMS，这里兜住历史数据和以后任何新增的「有枚举没实现」。
  const undeliverable = channels.filter(
    (ch) => ch.type !== 'EMAIL' && !isWebhookChannelType(ch.type)
  )
  if (undeliverable.length) {
    logger.warn(
      `[Notification] ${event}: ${undeliverable.length} 个渠道订阅了该事件但没有投递实现，已跳过: ` +
        undeliverable.map((ch) => `${ch.name}(${ch.type})`).join(', ')
    )
  }

  // ========== EMAIL 通道 ==========
  if (emailChannels.length) {
    const ticketInfo = {
      id: ticket.id,
      ticketNumber: ticket.ticketNumber,
      title: ticket.title,
      priority: ticket.priority,
      status: ticket.status,
      assigneeName: ticket.assigneeName || undefined,
      description: ticket.description,
    }

    // 渲染邮件：自定义模板优先，没配（或配了空模板）回落到内置文案。
    // why 回落而不是报错：通知是运维链路最后一环，静默不发比发得难看严重得多。
    const tplVars = buildTemplateVars(
      { ...ticketInfo, id: ticket.id },
      websiteDomain,
      extra as Record<string, unknown> | undefined
    )
    const custom = await renderEventTemplate(ticket.tenantId, event, 'EMAIL', tplVars)

    // 租户品牌进邮件页眉 / 页脚 / 语言（设置 → 通用）
    const ts = await getTenantSettings(ticket.tenantId)
    const brand: EmailBrand = {
      name: ts.displayName,
      color: ts.brandColor || undefined,
      portalUrl: ts.portalUrl || undefined,
      lang: ts.portalLanguage || undefined,
    }

    // customerFacing：发给报单人的那份。评论人与负责人等人员姓名一律换成「服务台」（按邮件语言），
    // 不带个人签名；内置文案、工单卡片、自定义模板变量（authorName / assigneeName）都按这个口径
    const renderEmail = async (customerFacing: boolean): Promise<EmailPayload | undefined> => {
      let emailPayload: EmailPayload | undefined
      await withEmailBrand(brand, async () => {
      const serviceDesk = customerFacing ? emailServiceDeskName() : undefined
      // 评论人是服务台成员才换；报单人自己 / 邮件回信的署名照旧
      const authorName = serviceDesk && extra?.authorIsStaff ? serviceDesk : extra?.authorName
      const info = serviceDesk && ticketInfo.assigneeName ? { ...ticketInfo, assigneeName: serviceDesk } : ticketInfo
      const ex = customerFacing ? customerExtra : extra
      const tpl = customerFacing
        ? await renderEventTemplate(ticket.tenantId, event, 'EMAIL', buildTemplateVars(
            { ...info, id: ticket.id },
            websiteDomain,
            { ...ex, authorName } as Record<string, unknown>
          ))
        : custom
      if (tpl) {
        emailPayload = renderCustomEmail(tpl.subject, tpl.body, info, websiteDomain)
      } else switch (event) {
        case 'TICKET_CREATED':
          emailPayload = renderTicketCreated(info, websiteDomain)
          break
        case 'TICKET_ASSIGNED':
          emailPayload = renderTicketAssigned(info, info.assigneeName || '未知', websiteDomain)
          break
        case 'TICKET_RESOLVED':
          // 评价链接在结案时已由 issueSurvey 幂等地发出（routes/tickets.ts），
          // 这里只取现成的 token。取不到 = 这单没有评价对象（SOC 自建自结），
          // 邮件就不附评分入口 —— 判定口径在 services/survey.ts 一处，不在这里重述。
          emailPayload = renderTicketResolved(
            info,
            websiteDomain,
            await existingSurveyUrl(ticket.tenantId, ticket.id)
          )
          break
        case 'TICKET_COMMENTED':
          emailPayload = renderTicketCommented(
            info,
            authorName || '未知',
            ex?.commentPreview || '',
            websiteDomain
          )
          break
        case 'TICKET_ESCALATED':
          emailPayload = renderTicketEscalated(
            info,
            extra?.fromLevel || '',
            extra?.toLevel || '',
            extra?.escalationReason || '',
            websiteDomain
          )
          break
        case 'SLA_WARNING':
          emailPayload = renderSlaWarning(
            info,
            extra?.slaNode || '',
            extra?.slaDueAt || '',
            websiteDomain
          )
          break
        case 'SLA_BREACHED':
          emailPayload = renderSlaBreached(
            info,
            extra?.slaNode || '',
            extra?.slaDelayMinutes || 0,
            websiteDomain
          )
          break
      }
      })
      return emailPayload
    }

    // 解析收件人
    const recipients = await resolveRecipients(ticket.tenantId, event, {
      ticketId: ticket.id,
      assigneeId: ticket.assigneeId,
      createdById: ticket.createdById,
      actorId: ticket.actorId,
    })

    // 发给报单人的内容统一署名「服务台」（与门户一致，不暴露分析员姓名）：报单人的收件地址单独成一封，
    // 评论人、负责人姓名换成「服务台」，不带个人签名；内部人员那封照旧。所有事件同一口径
    // （例如结案通知的工单卡片里也有负责人姓名）
    const reporterEmails = await reporterEmailsAmong(ticket.tenantId, recipients)
    const batches: Array<{ to: string[]; payload: EmailPayload | undefined }> = []
    const internalTo = recipients.filter((e) => !reporterEmails.includes(e))
    if (internalTo.length) batches.push({ to: internalTo, payload: await renderEmail(false) })
    if (reporterEmails.length) batches.push({ to: reporterEmails, payload: await renderEmail(true) })

    for (const { to, payload: emailPayload } of batches.length ? batches : [{ to: [], payload: undefined }]) {
    if (!emailPayload || !to.length) {
      logger.info(`[Notification] ${event} ${ticket.ticketNumber}: 邮件无收件人或不支持，跳过邮件`)
    } else {
      emailPayload.to = to
      for (const channel of emailChannels) {
        const config = channel.config as unknown as SmtpConfig
        if (!config.host || !config.fromAddress) {
          logger.warn(`[Notification] 通道「${channel.name}」SMTP 配置不完整，跳过`)
          continue
        }
        await notificationQueue.add(
          `email-${event}`,
          {
            kind: 'email',
            channelId: channel.id,
            channelName: channel.name,
            smtpConfig: config,
            email: emailPayload,
            tenantId: ticket.tenantId,
            event,
            ticketId: ticket.id,
          } satisfies NotificationJobData,
          { jobId: notifyJobId(event, ticket.id, channel.id), attempts: 3, backoff: { type: 'exponential', delay: 30_000 }, removeOnComplete: 100, removeOnFail: 200 }
        )
      }
      logger.info(
        `[Notification] ${event} ${ticket.ticketNumber}: 投递 ${emailChannels.length} 个邮件通道, ${to.length} 个收件人`
      )
    }
    }
  }

  // ========== IM / Webhook 通道 ==========
  // IM 群机器人是「频道级」推送，不区分收件人；无真实日志/收件人也照常发
  if (webhookChannels.length) {
    const { title, message } = buildNotificationContent(event, ticket, extra)
    const msgUrl = `${websiteDomain}/tickets/${ticket.id}`
    const imVars = buildTemplateVars(
      {
        id: ticket.id,
        ticketNumber: ticket.ticketNumber,
        title: ticket.title,
        priority: ticket.priority,
        status: ticket.status,
        assigneeName: ticket.assigneeName,
        description: ticket.description,
      },
      websiteDomain,
      extra as Record<string, unknown> | undefined
    )
    for (const channel of webhookChannels) {
      if (!channel.webhookUrl) {
        logger.warn(`[Notification] 通道「${channel.name}」(${channel.type}) 未配置 webhookUrl，跳过`)
        continue
      }
      // 模板按**通道类型**分别配置：飞书和 Teams 可以有不同文案
      const imTpl = await renderEventTemplate(
        ticket.tenantId,
        event,
        channel.type as TemplateChannel,
        imVars
      )
      const secret = (channel.config as Record<string, unknown> | null)?.secret as string | undefined
      await notificationQueue.add(
        `webhook-${event}`,
        {
          kind: 'webhook',
          channelId: channel.id,
          channelName: channel.name,
          channelType: channel.type,
          webhookUrl: channel.webhookUrl,
          secret,
          message: {
            title: imTpl?.subject || title,
            text: imTpl ? toPlainText(imTpl.body) : message,
            url: msgUrl,
          },
          tenantId: ticket.tenantId,
          event,
          ticketId: ticket.id,
        } satisfies NotificationJobData,
        { attempts: 3, backoff: { type: 'exponential', delay: 30_000 }, removeOnComplete: 100, removeOnFail: 200 }
      )
    }
    logger.info(`[Notification] ${event} ${ticket.ticketNumber}: 投递 ${webhookChannels.length} 个 IM/Webhook 通道`)
  }

  // ========== 应用内通知 + SSE（不依赖任何外部通道是否配置）==========
  await createInAppNotifications(event, ticket, extra, customerExtra)

  eventBus.emit(ticket.tenantId, {
    type: event,
    payload: { ticketId: ticket.id, ticketNumber: ticket.ticketNumber, title: ticket.title, priority: ticket.priority, status: ticket.status },
  })
}

/**
 * 触发通知事件（fire-and-forget）。
 *
 * why 在这里吞掉异常：9 个调用点全都是「通知发不出去不该影响主流程」，
 * 原本各自挂一句 .catch(logger.error)，其中两处还写成了 .catch(() => {})
 * —— 批量操作的通知失败悄无声息地消失，连日志都没有。
 * 规则收在这里，调用点忘不掉。
 */
export async function triggerNotification(
  ...args: Parameters<typeof deliverNotification>
): Promise<void> {
  try {
    await deliverNotification(...args)
  } catch (err) {
    logger.error({ err: (err as Error).message }, `[Notification] ${args[0]} 失败`)
  }
}

// ========== 应用内通知 ==========

/** 站内信给报单人的评论署名（站内信标题本就是中文，见 buildNotificationContent） */
const SERVICE_DESK_NAME = '服务台'

/** recipients 里哪些是本租户报单人（CUSTOMER_USER）的地址 */
async function reporterEmailsAmong(tenantId: string, recipients: string[]): Promise<string[]> {
  if (!recipients.length) return []
  const users = await prisma.user.findMany({
    where: { tenantId, email: { in: recipients }, role: 'CUSTOMER_USER' },
    select: { email: true },
  })
  const set = new Set(users.map((u) => u.email))
  return recipients.filter((e) => set.has(e))
}

const notificationTypeMap: Record<NotificationEvent, string> = {
  TICKET_CREATED: 'TICKET_ASSIGNED', // 新工单通知给管理员，等同指派提醒
  TICKET_ASSIGNED: 'TICKET_ASSIGNED',
  TICKET_RESOLVED: 'TICKET_RESOLVED',
  TICKET_COMMENTED: 'TICKET_COMMENTED',
  TICKET_ESCALATED: 'TICKET_ESCALATED',
  SLA_WARNING: 'SLA_WARNING',
  SLA_BREACHED: 'SLA_BREACHED',
}

const priorityMap: Record<NotificationEvent, string> = {
  TICKET_CREATED: 'NORMAL',
  TICKET_ASSIGNED: 'NORMAL',
  TICKET_RESOLVED: 'LOW',
  TICKET_COMMENTED: 'NORMAL',
  TICKET_ESCALATED: 'HIGH',
  SLA_WARNING: 'HIGH',
  SLA_BREACHED: 'URGENT',
}

// 站内通知的文案固定中文
const slaNodeLabel = (node?: string) => SLA_NODE_LABELS.zh[node ?? ''] ?? node ?? ''

function buildNotificationContent(
  event: NotificationEvent,
  ticket: TicketContext,
  extra?: {
    authorName?: string
    /** 评论作者是服务台成员（不是报单人 / 邮件发件人 / 系统）：发给报单人时署名统一「服务台」 */
    authorIsStaff?: boolean
    commentPreview?: string
    /** 评论人的个人邮件签名：只拼进发给内部人员的那份，发给报单人的不带（署名统一「服务台」） */
    emailSignature?: string
    slaNode?: string
    slaDueAt?: string
    slaDelayMinutes?: number
    fromLevel?: string
    toLevel?: string
    escalationReason?: string
  }
): { title: string; message: string } {
  const tn = ticket.ticketNumber
  switch (event) {
    case 'TICKET_CREATED':
      return {
        title: `新工单 ${tn}`,
        message: `${ticket.title}（${ticket.priority}）`,
      }
    case 'TICKET_ASSIGNED':
      return {
        title: `工单 ${tn} 已分配给您`,
        message: ticket.title,
      }
    case 'TICKET_RESOLVED':
      return {
        title: `工单 ${tn} 已解决`,
        message: ticket.title,
      }
    case 'TICKET_COMMENTED':
      return {
        title: `${extra?.authorName || '有人'} 评论了工单 ${tn}`,
        message: extra?.commentPreview || ticket.title,
      }
    case 'TICKET_ESCALATED':
      return {
        title: `工单 ${tn} 已升级至 ${extra?.toLevel || ''}`,
        message: `${extra?.fromLevel || ''} → ${extra?.toLevel || ''}：${extra?.escalationReason || ticket.title}`,
      }
    case 'SLA_WARNING':
      return {
        title: `SLA 即将违约：${tn}`,
        message: `${slaNodeLabel(extra?.slaNode)}即将超时`,
      }
    case 'SLA_BREACHED':
      return {
        title: `SLA 已违约：${tn}`,
        message: `${slaNodeLabel(extra?.slaNode)}超时 ${extra?.slaDelayMinutes || 0} 分钟`,
      }
    default:
      return { title: event, message: ticket.title }
  }
}

async function createInAppNotifications(
  event: NotificationEvent,
  ticket: TicketContext,
  extra?: {
    authorName?: string
    /** 评论作者是服务台成员（不是报单人 / 邮件发件人 / 系统）：发给报单人时署名统一「服务台」 */
    authorIsStaff?: boolean
    commentPreview?: string
    /** 评论人的个人邮件签名：只拼进发给内部人员的那份，发给报单人的不带（署名统一「服务台」） */
    emailSignature?: string
    slaNode?: string
    slaDueAt?: string
    slaDelayMinutes?: number
    fromLevel?: string
    toLevel?: string
    escalationReason?: string
  },
  customerExtra?: {
    authorName?: string
    /** 评论作者是服务台成员（不是报单人 / 邮件发件人 / 系统）：发给报单人时署名统一「服务台」 */
    authorIsStaff?: boolean
    commentPreview?: string
    /** 评论人的个人邮件签名：只拼进发给内部人员的那份，发给报单人的不带（署名统一「服务台」） */
    emailSignature?: string
    slaNode?: string
    slaDueAt?: string
    slaDelayMinutes?: number
    fromLevel?: string
    toLevel?: string
    escalationReason?: string
  }
) {
  // 解析应接收通知的用户 ID
  const recipientIds = await resolveRecipientIds(ticket.tenantId, event, {
    ticketId: ticket.id,
    assigneeId: ticket.assigneeId,
    createdById: ticket.createdById,
    actorId: ticket.actorId,
  })

  if (!recipientIds.length) return

  const { title, message } = buildNotificationContent(event, ticket, extra)
  const actionUrl = `/tickets/${ticket.id}`
  // 同邮件：服务台成员的评论，报单人收到的站内信署名「服务台」
  const reporterIds = new Set(
    (
      await prisma.user.findMany({
        where: { tenantId: ticket.tenantId, id: { in: recipientIds }, role: 'CUSTOMER_USER' },
        select: { id: true },
      })
    ).map((u) => u.id)
  )
  // 报单人那条：服务台成员的评论署名「服务台」，预览不带个人签名
  const customerContent = reporterIds.size
    ? buildNotificationContent(event, ticket, {
        ...customerExtra,
        authorName: extra?.authorIsStaff ? SERVICE_DESK_NAME : extra?.authorName,
      })
    : { title, message }

  const notifications = recipientIds.map((userId) => ({
    tenantId: ticket.tenantId,
    userId,
    type: notificationTypeMap[event] as any,
    title: reporterIds.has(userId) ? customerContent.title : title,
    message: reporterIds.has(userId) ? customerContent.message : message,
    priority: priorityMap[event] as any,
    entityType: 'TICKET',
    entityId: ticket.id,
    entityNumber: ticket.ticketNumber,
    actionUrl,
    channels: ['IN_APP'],
  }))

  await prisma.notification.createMany({ data: notifications })

  logger.info(
    `[Notification] IN_APP ${event} ${ticket.ticketNumber}: ${recipientIds.length} 个用户`
  )
}

/**
 * 解析应接收通知的用户 ID 列表（与 resolveRecipients 类似但返回 ID）
 */
async function resolveRecipientIds(
  tenantId: string,
  event: NotificationEvent,
  ticket: {
    ticketId?: string
    assigneeId?: string | null
    createdById?: string | null
    actorId?: string | null
  }
): Promise<string[]> {
  const ids = new Set<string>()

  const userIds: string[] = []
  if (ticket.assigneeId) userIds.push(ticket.assigneeId)
  if (ticket.createdById) userIds.push(ticket.createdById)

  if (userIds.length > 0) {
    const users = await prisma.user.findMany({
      where: { id: { in: userIds }, status: 'ACTIVE' },
      select: { id: true, role: true },
    })

    switch (event) {
      case 'TICKET_ASSIGNED':
        if (ticket.assigneeId) {
          const u = users.find((u) => u.id === ticket.assigneeId)
          if (u) ids.add(u.id)
        }
        break

      case 'TICKET_RESOLVED':
      case 'TICKET_COMMENTED':
        for (const u of users) ids.add(u.id)
        break

      case 'TICKET_ESCALATED':
        // 同 resolveRecipients：内部升级不进报单人的站内信
        for (const u of users) if (u.role !== 'CUSTOMER_USER') ids.add(u.id)
        break

      case 'SLA_WARNING':
      case 'SLA_BREACHED':
        if (ticket.assigneeId) {
          const u = users.find((u) => u.id === ticket.assigneeId)
          if (u) ids.add(u.id)
        }
        break
    }
  }

  // 管理员通知
  if (['TICKET_CREATED', 'TICKET_ESCALATED', 'SLA_WARNING', 'SLA_BREACHED'].includes(event)) {
    const managers = await prisma.user.findMany({
      where: { tenantId, role: { in: ['SOC_MANAGER', 'OPS_ADMIN'] }, status: 'ACTIVE' },
      select: { id: true },
    })
    managers.forEach((m) => ids.add(m.id))
  }

  // 关注人；Set 天然去重，同时是负责人/创建人的只会建一条站内通知
  for (const w of await watcherRecipients(tenantId, event, ticket.ticketId)) ids.add(w.id)

  // 触发这次事件的人不收自己动作的回声（理由见 excludeActor）
  if (ticket.actorId) ids.delete(ticket.actorId)

  const wanted = await withoutInAppOptOuts(tenantId, [...ids].map((id) => ({ id })), event)
  return wanted.map((u) => u.id)
}
