// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { tr } from '../lib/locale'
import { Worker } from 'bullmq'
import { trackWorker } from '../lib/shutdown'
import { logger } from '../lib/logger'
import { getRedisConnection } from '../lib/redis'
import { slaCheckQueue } from '../lib/queue'
import { prisma } from '../lib/prisma'
import {
  matchSlaRule,
  buildSlaStatus,
  detectBreaches,
  detectUpcomingBreaches,
  appendSlaNodes,
  type SlaStatus,
} from '../services/sla'
import { triggerNotification } from '../services/notification'
import { escalateOnBreach } from '../services/escalation'
import { enqueueAutomation, buildTicketFacts } from '../services/automation-events'

const connection = getRedisConnection()

// ========== sla-attach Worker ==========
// 工单创建后，匹配 SLA 规则并写入截止时间

const attachWorker = trackWorker(new Worker(
  'sla-attach',
  async (job) => {
    const { ticketId, tenantId } = job.data as {
      ticketId: string
      tenantId: string
    }

    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, tenantId, isDeleted: false },
    })

    if (!ticket || ticket.slaRuleId) {
      // 不存在或已有 SLA，跳过
      return { skipped: true }
    }

    const rule = await matchSlaRule(tenantId, {
      priority: ticket.priority,
      category: ticket.category,
      customerId: ticket.customerId,
      assignmentGroup: ticket.assignmentGroup,
    })

    if (!rule) {
      logger.info(`[SLA] 工单 ${ticket.ticketNumber} 无匹配 SLA 规则`)
      return { matched: false }
    }

    const slaStatus = buildSlaStatus(rule, ticket.createdAt)

    await prisma.ticket.update({
      where: { id: ticketId },
      data: {
        slaRuleId: rule.id,
        slaStatus: slaStatus as any,
      },
    })

    // 写入时间线
    await prisma.ticketTimeline.create({
      data: {
        ticketId,
        action: 'SLA_ATTACHED',
        description: tr(`SLA 规则「${rule.name}」已挂载`, `SLA rule "${rule.name}" applied`),
        metadata: {
          slaRuleId: rule.id,
          firstResponseDue: slaStatus.firstResponseDue,
          resolveDue: slaStatus.resolveDue,
        } as any,
      },
    })

    logger.info(
      `[SLA] 工单 ${ticket.ticketNumber} 挂载规则「${rule.name}」` +
      ` | 首响截止: ${slaStatus.firstResponseDue}` +
      ` | 解决截止: ${slaStatus.resolveDue}`
    )

    return { matched: true, ruleId: rule.id }
  },
  { connection, concurrency: 5 }
))

attachWorker.on('failed', (job, err) => {
  logger.error({ err: err.message }, '[SLA-Attach] 任务 ${job?.id} 失败')
})

// ========== sla-check Worker ==========
// 定时巡检：检查所有活跃工单的 SLA 是否违约或即将违约

const SLA_CHECK_BATCH_SIZE = 200

const checkWorker = trackWorker(new Worker(
  'sla-check',
  async () => {
    const now = new Date()

    let breachCount = 0
    let warningCount = 0
    let checkedCount = 0
    let failedCount = 0

    // 游标分批扫描：避免一次性把全租户活跃工单加载进内存。
    // 按 id 升序推进游标——本轮更新过的工单都落在游标之后，不会被重复处理；
    // detectBreaches 靠 breachedNodes 去重，SlaBreach 唯一约束兜底，下一轮重读也不会重复建。
    let cursor: string | undefined

    while (true) {
      const batch = await prisma.ticket.findMany({
        where: {
          slaRuleId: { not: null },
          // 只排除 CLOSED：关闭时限（closeDue）恰恰只在 RESOLVED 阶段计时，把 RESOLVED
          // 也排除掉，「解决后迟迟不关单」就永远判不出违约。已解决单的首响 / 首处置 /
          // 解决节点由 detectBreaches 视为已完成，不会被追判。
          status: { notIn: ['CLOSED'] },
          isDeleted: false,
        },
        select: {
          id: true,
          tenantId: true,
          ticketNumber: true,
          title: true,
          priority: true,
          status: true,
          slaStatus: true,
          slaRuleId: true,
          assigneeId: true,
          assignmentGroup: true,
          createdById: true,
          assignee: { select: { name: true } },
        },
        orderBy: { id: 'asc' },
        take: SLA_CHECK_BATCH_SIZE,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      })

      if (batch.length === 0) break
      cursor = batch[batch.length - 1].id
      checkedCount += batch.length

      // 预取本批次涉及的 SLA 规则，消除循环内 slaRule.findUnique 的 N+1
      const ruleIds = [...new Set(batch.map((t) => t.slaRuleId!))]
      const rules = await prisma.slaRule.findMany({
        where: { id: { in: ruleIds } },
        select: {
          id: true,
          notifyBeforeBreach: true,
          notifyBeforeBreachMinutes: true,
        },
      })
      const ruleMap = new Map(rules.map((r) => [r.id, r]))

      for (const ticket of batch) {
        // 单张工单出错只记日志继续：一张单的异常不能让整轮巡检失败，
        // 否则后面所有租户本轮都不检查，下一分钟又在同一张单上失败，全站巡检卡死
        try {
          const r = await checkOneTicket(ticket, ruleMap.get(ticket.slaRuleId!), now)
          breachCount += r.breached
          warningCount += r.warned
        } catch (err) {
          failedCount++
          logger.error(
            { err: (err as Error).message, ticketId: ticket.id },
            `[SLA-Check] 工单 ${ticket.ticketNumber} 巡检失败`
          )
        }
      }

      if (batch.length < SLA_CHECK_BATCH_SIZE) break
    }

    logger.info(
      `[SLA-Check] 巡检完成: 检查 ${checkedCount} 张工单，${breachCount} 个违约，${warningCount} 个预警，${failedCount} 张出错`
    )

    return { checked: checkedCount, breached: breachCount, warned: warningCount, failed: failedCount }
  },
  { connection, concurrency: 1 }
))

checkWorker.on('failed', (_job, err) => {
  logger.error({ err: err.message }, '[SLA-Check] 巡检任务失败')
})

// ========== 注册定时巡检 ==========

/**
 * 启动 SLA Workers，并注册每分钟一次的巡检任务
 */
export async function startSlaWorkers() {
  // 添加可重复的巡检任务：每 1 分钟执行一次
  await slaCheckQueue.upsertJobScheduler(
    'sla-periodic-check',
    { every: 60_000 },
    { name: 'sla-periodic-check' }
  )

  logger.info('[SLA] Workers 已启动，巡检间隔: 60s')
}

// ========== 单张工单巡检 ==========

type CheckTicket = {
  id: string
  tenantId: string
  ticketNumber: string
  title: string
  priority: string
  status: string
  slaStatus: unknown
  slaRuleId: string | null
  assigneeId: string | null
  assignmentGroup: string | null
  createdById: string | null
  assignee: { name: string } | null
}

type CheckRule = { notifyBeforeBreach: boolean; notifyBeforeBreachMinutes: number }

async function checkOneTicket(
  ticket: CheckTicket,
  rule: CheckRule | undefined,
  now: Date
): Promise<{ breached: number; warned: number }> {
  const slaStatus = ticket.slaStatus as SlaStatus | null
  if (!slaStatus) return { breached: 0, warned: 0 }

  const ticketCtx = {
    id: ticket.id,
    tenantId: ticket.tenantId,
    ticketNumber: ticket.ticketNumber,
    title: ticket.title,
    priority: ticket.priority,
    status: ticket.status,
    assigneeId: ticket.assigneeId,
    assigneeName: ticket.assignee?.name,
    createdById: ticket.createdById,
  }

  let breachCount = 0
  let warningCount = 0

  // ---- 违约 ----
  const breaches = detectBreaches(slaStatus, now)
  const newlyBreached: string[] = []

  for (const breach of breaches) {
    // SlaBreach 上有 (ticketId, breachedNode) 唯一约束兜底：如果 slaStatus 里的
    // breachedNodes 被别处整体回写抹掉了，这里会撞约束而不是再建一条违约、再通知一遍。
    // 撞了就只补回标记，不再走时间线 / 升级 / 通知。
    let breachRow: { id: string } | null = null
    try {
      breachRow = await prisma.slaBreach.create({
        data: {
          tenantId: ticket.tenantId,
          ticketId: ticket.id,
          ticketNumber: ticket.ticketNumber,
          slaRuleId: ticket.slaRuleId!,
          breachedNode: breach.node,
          dueAt: breach.dueAt,
          breachedAt: now,
          delayMinutes: breach.delayMinutes,
          assigneeId: ticket.assigneeId,
          assigneeName: ticket.assignee?.name,
          assignmentGroup: ticket.assignmentGroup,
        },
        select: { id: true },
      })
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2002') throw err
      logger.warn(`[SLA] 工单 ${ticket.ticketNumber}「${nodeLabel(breach.node)}」违约记录已存在，只补回标记`)
    }
    newlyBreached.push(breach.node)
    if (!breachRow) continue

    await prisma.ticketTimeline.create({
      data: {
        ticketId: ticket.id,
        action: 'SLA_BREACHED',
        description: tr(
          `SLA 违约：${nodeLabel(breach.node)}，超时 ${breach.delayMinutes} 分钟`,
          `SLA breached: ${nodeLabel(breach.node)}, overdue by ${breach.delayMinutes} min`
        ),
        metadata: {
          node: breach.node,
          dueAt: breach.dueAt.toISOString(),
          delayMinutes: breach.delayMinutes,
        } as any,
      },
    })

    // SLA 违约自动升级 —— 幂等靠 SlaBreach.escalated 占坑（见 services/escalation.ts 的 escalateOnBreach）
    await escalateOnBreach(breachRow.id).catch((err) =>
      logger.error({ err: err.message }, '[Escalation] SLA 违约升级失败')
    )

    triggerNotification('SLA_BREACHED', ticketCtx, {
      slaNode: breach.node,
      slaDelayMinutes: breach.delayMinutes,
    })

    enqueueAutomation(
      {
        tenantId: ticket.tenantId,
        trigger: 'SLA_BREACHED',
        entityType: 'TICKET',
        entityId: ticket.id,
        facts: {
          ...buildTicketFacts(ticket),
          slaNode: breach.node,
          delayMinutes: breach.delayMinutes,
        },
        depth: 0,
      },
      { jobId: `sla-breach:${ticket.id}:${breach.node}` }
    )

    breachCount++
    logger.info(`[SLA] 工单 ${ticket.ticketNumber} 违约: ${nodeLabel(breach.node)}`)
  }

  // 只追加 breachedNodes，不整体回写：接口在这期间写进去的 firstResponseAt / pausedAt 不能被抹掉
  await appendSlaNodes(ticket.id, 'breachedNodes', newlyBreached)

  // ---- 即将违约 ----
  if (rule?.notifyBeforeBreach) {
    const upcoming = detectUpcomingBreaches(slaStatus, rule.notifyBeforeBreachMinutes, now)
    const dueMap: Record<string, string | null> = {
      firstResponse: slaStatus.firstResponseDue,
      firstHandle: slaStatus.firstHandleDue,
      resolve: slaStatus.resolveDue,
      close: slaStatus.closeDue,
    }

    for (const node of upcoming) {
      warningCount++
      logger.info(`[SLA] 工单 ${ticket.ticketNumber}「${nodeLabel(node)}」即将到期`)

      triggerNotification('SLA_WARNING', ticketCtx, {
        slaNode: node,
        slaDueAt: dueMap[node] || '',
      })

      enqueueAutomation(
        {
          tenantId: ticket.tenantId,
          trigger: 'SLA_WARNING',
          entityType: 'TICKET',
          entityId: ticket.id,
          facts: {
            ...buildTicketFacts(ticket),
            slaNode: node,
            minutesToBreach: rule.notifyBeforeBreachMinutes,
          },
          depth: 0,
        },
        { jobId: `sla-warn:${ticket.id}:${node}` }
      )
    }

    // 提醒过的节点记进 warnedNodes，下一分钟 detectUpcomingBreaches 会跳过
    // ponytail: 截止时间被顺延（暂停恢复）后不会再提醒一次，要的话在顺延处清 warnedNodes
    await appendSlaNodes(ticket.id, 'warnedNodes', upcoming)
  }

  return { breached: breachCount, warned: warningCount }
}

// ========== 工具函数 ==========

function nodeLabel(node: string): string {
  const labels: Record<string, string> = {
    firstResponse: tr('首次响应', 'first response'),
    firstHandle: tr('首次处理', 'first action'),
    resolve: tr('解决', 'resolution'),
    close: tr('关闭', 'closure'),
  }
  return labels[node] || node
}
