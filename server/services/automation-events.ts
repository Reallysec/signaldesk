// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { eeHooks } from '../ee-hooks'

/**
 * 自动化规则的触发侧：业务代码（建单、改单、告警入库、SLA 巡检…）在这里报事件。
 *
 * 规则引擎本身是企业版能力，在 server/ee/services/automation.ts。核心只负责把事件
 * 交给挂载口：社区版构建里没有 ee/，默认实现什么都不做 —— 不往队列里塞永远没有
 * worker 来消费的任务。
 */

export const AUTOMATION_TRIGGERS = [
  'TICKET_CREATED',
  'TICKET_UPDATED',
  'TICKET_STATUS_CHANGED',
  'ALERT_RECEIVED',
  'SLA_WARNING',
  'SLA_BREACHED',
  'SCHEDULED',
] as const
export type AutomationTrigger = (typeof AUTOMATION_TRIGGERS)[number]

export interface TriggerContext {
  tenantId: string
  trigger: AutomationTrigger
  entityType: 'TICKET' | 'ALERT' | 'NONE'
  entityId?: string
  /** 条件求值的事实源 */
  facts: Record<string, unknown>
  depth: number
  /**
   * 只跑这一条规则。SCHEDULED 用：每条定时规则有自己的 cron 排期，
   * 到点只应该跑它自己，不能把同租户所有定时规则一起拉出来跑。
   */
  onlyRuleId?: string
}

export function buildTicketFacts(ticket: Record<string, any>): Record<string, unknown> {
  return {
    id: ticket.id,
    ticketNumber: ticket.ticketNumber,
    title: ticket.title,
    description: ticket.description,
    source: ticket.source,
    priority: ticket.priority,
    status: ticket.status,
    category: ticket.category,
    subcategory: ticket.subcategory,
    tags: ticket.tags ?? [],
    assigneeId: ticket.assigneeId,
    assignmentGroup: ticket.assignmentGroup,
    customerId: ticket.customerId,
    customerName: ticket.customerName,
    currentLevel: ticket.currentLevel,
    relatedAlertIds: ticket.relatedAlertIds ?? [],
    customFields: ticket.customFields ?? {},
    createdAt: ticket.createdAt,
  }
}

/**
 * 触发一次自动化（fire-and-forget）。
 *
 * 业务路由只管调这个，不等结果 —— 规则执行可能很慢（外部通道投递），
 * 不能让建单接口跟着一起等。
 */
export function enqueueAutomation(ctx: TriggerContext, opts?: { jobId?: string }): Promise<void> {
  return eeHooks.enqueueAutomation(ctx, opts)
}
