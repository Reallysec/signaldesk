// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// cron-parser 4 是 CJS 包，ESM 下具名导入在运行时拿不到，走默认导入
import cronParser from 'cron-parser'
import { HTTPException } from 'hono/http-exception'
import { serverTimezone, tr } from '../lib/locale'
import { prisma } from '../lib/prisma'
import { slaAttachQueue } from '../lib/queue'
import { generateTicketNumber } from '../lib/ticket-number'
import { afterTicketCreated } from './ticket-lifecycle'
import { buildTicketFacts, enqueueAutomation } from './automation-events'
import { triggerNotification } from './notification'

/**
 * 周期性工单（巡检 / 定期检修）：到点按工单模板自动建单。
 *
 * why 与 ReportSchedule 同构：排期语义（5 段 cron + tz）、启停即增删 scheduler、
 * 重启后从库里回灌，这些坑报表调度都踩过一遍了，不再发明第二套。
 */

export const RECURRING_TICKET_JOB = 'recurring-ticket'

/**
 * 落库前校验 cron 与时区。cron-parser 是 BullMQ 自己的解析器（同一份依赖，
 * 不额外引包），这里过了 BullMQ 一定也过；否则规则行先落库、upsertJobScheduler
 * 再抛 500，留下一条 enabled=true 却永远不跑的规则，重启回灌时还会再炸一次。
 */
export function assertValidCron(cronExpression: string, timezone?: string): void {
  try {
    const tz = timezone || serverTimezone()
    // cron-parser 4 对时区是惰性校验（到 next() 才炸），用 Intl 先验一次
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    cronParser.parseExpression(cronExpression, { tz })
  } catch (err) {
    throw new HTTPException(400, {
      message: `cron 表达式或时区无效: ${(err as Error).message}`,
    })
  }
}

export function recurringSchedulerId(recurringId: string): string {
  return `${RECURRING_TICKET_JOB}:${recurringId}`
}

export interface RecurringTicketJob {
  kind: 'recurring'
  tenantId: string
  recurringId: string
}

/**
 * 把一条周期规则的 cron 同步到 BullMQ。停用/删除即移除排期 ——
 * 否则规则关了，worker 还在按点建单。
 *
 * 与 syncReportScheduler 一样放在 service 而不是 worker：CRUD 路由也要调它，
 * 路由 import worker 会顺带把 Worker 实例拉起来。
 */
export async function syncRecurringScheduler(rule: {
  id: string
  tenantId: string
  cronExpression: string
  timezone: string
  enabled: boolean
}): Promise<void> {
  const { recurringTicketQueue } = await import('../lib/queue')

  if (!rule.enabled || !rule.cronExpression) {
    await recurringTicketQueue.removeJobScheduler(recurringSchedulerId(rule.id)).catch(() => {})
    return
  }

  await recurringTicketQueue.upsertJobScheduler(
    recurringSchedulerId(rule.id),
    { pattern: rule.cronExpression, tz: rule.timezone || serverTimezone() },
    {
      name: RECURRING_TICKET_JOB,
      data: {
        kind: 'recurring',
        tenantId: rule.tenantId,
        recurringId: rule.id,
      } satisfies RecurringTicketJob,
    }
  )
}

/**
 * 模板 defaultValues 的形状 —— 与 routes/templates.ts 的 defaultValuesSchema 一致。
 *
 * 这里直接断言而不再校验一遍：写入那一侧已经用 zod 收过口，重复校验只会在
 * 模板字段扩充时多一处要同步的地方。
 */
type TemplateDefaults = {
  title?: string
  description?: string
  priority?: 'P1' | 'P2' | 'P3' | 'P4'
  source?: 'SIEM' | 'API' | 'MANUAL' | 'CUSTOMER'
  category?: string
  tags?: string[]
}

/**
 * 按周期规则建一张工单，返回 ticketId。
 *
 * 下游链路与 routes/tickets.ts 的 POST / 逐条对齐：工单号 → SLA 挂载 →
 * 自动分派 → 通知 → 自动化规则（AI 分诊除外，理由见下）—— 巡检单和手工单在
 * 系统里就该是同一种东西，少挂一条下游就意味着「自动建的单不走 SLA」这类
 * 事后才发现的坑。
 *
 * why 不复用路由里的那段代码：它写在 handler 内联、吃的是 Context。抽公共函数
 * 要动 tickets.ts（正被别人改），所以这里按同一顺序重述一遍，改动点在注释里对齐。
 */
async function createTicketFromRule(rule: {
  id: string
  tenantId: string
  name: string
  description: string | null
  templateId: string
}): Promise<string> {
  const template = await prisma.ticketTemplate.findFirst({
    where: { id: rule.templateId, tenantId: rule.tenantId, isActive: true },
  })
  /*
   * 模板失效（被删或被停用）的处理：**不禁止删模板，执行时报 lastError**。
   *
   * why 不做删除保护：模板是运营天天在整理的东西，为了几条周期规则把它变成
   * 「删不掉」会逼人去改规则才能清理模板，而周期规则的所有者往往是另一个人。
   * why 也不自动停用规则：停用是静默的，运维下次想起来时已经漏了几个巡检周期；
   * 报错留在 lastError + 列表页红字上，规则仍然按点重试，模板一恢复就自愈。
   */
  if (!template) {
    throw new HTTPException(400, { message: '周期工单引用的模板不存在或已停用' })
  }

  const defaults = (template.defaultValues ?? {}) as TemplateDefaults
  /*
   * 只取 defaultValues。TicketTemplate.customFields 是**字段定义数组**（给表单渲染用），
   * 而 Ticket.customFields 是值字典 —— 直接搬过去会往工单里塞一坨定义。
   * 巡检单没有人工填表这一步，没有值可填，留空。
   */

  const ticketNumber = await generateTicketNumber(rule.tenantId)
  const createdByName = tr(`周期工单「${rule.name}」`, `Recurring ticket "${rule.name}"`)

  const ticket = await prisma.ticket.create({
    data: {
      tenantId: rule.tenantId,
      ticketNumber,
      // 模板没给标题/描述就用规则本身的 —— Ticket.title/description 非空
      title: defaults.title || rule.name,
      description: defaults.description || rule.description || rule.name,
      priority: defaults.priority || 'P3',
      source: defaults.source || 'MANUAL',
      status: 'NEW',
      category: defaults.category ?? template.category,
      tags: defaults.tags ?? [],
      customFields: {},
      templateId: template.id,
      // createdById 留空：规则的创建者可能早已离职被删，挂上去就是一个随时会
      // 断的外键；建单人在时间线里用规则名表述
      currentLevel: 'L1',
      timeline: {
        create: {
          action: 'CREATED',
          description: tr(`工单由${createdByName}自动创建`, `Created automatically by ${createdByName}`),
          performedByName: createdByName,
        },
      },
    },
    include: { assignee: { select: { id: true, name: true, avatar: true } } },
  })

  await slaAttachQueue.add('attach', { ticketId: ticket.id, tenantId: rule.tenantId })

  // why 这条链路**不走 AI 分诊**（手工建单会走）：
  // 分诊的作用是从自由文本里推断优先级与分类。巡检单的标题、描述、优先级、分类
  // 全部由模板写死，没有任何可推断的东西 —— 让 AI 把模板里已经写明的结论再算一遍，
  // 每个 cron 点烧一次 token，规则一多就是持续成本。
  // 哪天模板允许填自由文本了，把下面的 triage: false 去掉即可。

  // 周期规则不指定 assignee，永远走自动分派
  await afterTicketCreated(ticket.id, rule.tenantId, { triage: false })

  triggerNotification('TICKET_CREATED', {
    id: ticket.id,
    tenantId: rule.tenantId,
    ticketNumber: ticket.ticketNumber,
    title: ticket.title,
    priority: ticket.priority,
    status: ticket.status,
    description: ticket.description,
    assigneeId: ticket.assigneeId ?? undefined,
    assigneeName: ticket.assignee?.name,
  })

  enqueueAutomation({
    tenantId: rule.tenantId,
    trigger: 'TICKET_CREATED',
    entityType: 'TICKET',
    entityId: ticket.id,
    facts: buildTicketFacts(ticket),
    depth: 0,
  })

  return ticket.id
}

/**
 * 执行一条周期规则。规则不存在/已停用/不属于该租户返回 null（与 runSchedule 同口径）。
 *
 * why 必须收 tenantId 而不是只按 id 查：id 是主键，只按它查就把「不能跨租户执行」
 * 这条保证托付给了调用方记得先校一遍。今天两个调用方都校了，但那是运气不是设计 ——
 * 仓库的纪律是每条查询自带 tenantId，安全性不依赖调用顺序。worker 的 job 载荷里
 * 本来就带着它。
 *
 * 失败时把原因落进 lastError 再抛出：worker 那侧只会打一行日志，
 * 运维真正会看的是列表页上那条规则的红字。
 */
export async function runRecurring(
  recurringId: string,
  tenantId: string
): Promise<string | null> {
  const rule = await prisma.recurringTicket.findFirst({
    where: { id: recurringId, tenantId, enabled: true },
  })
  if (!rule) return null

  try {
    const ticketId = await createTicketFromRule(rule)
    await prisma.recurringTicket.update({
      where: { id: rule.id },
      data: {
        lastRunAt: new Date(),
        lastTicketId: ticketId,
        lastError: null,
        totalCreated: { increment: 1 },
      },
    })
    return ticketId
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await prisma.recurringTicket
      .update({ where: { id: rule.id }, data: { lastRunAt: new Date(), lastError: message } })
      .catch(() => {})
    throw err
  }
}
