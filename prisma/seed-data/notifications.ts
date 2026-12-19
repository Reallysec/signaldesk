// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable no-console -- 种子脚本是 CLI 工具，进度输出走 stdout 是正确做法 */
/**
 * 通知中心 + SLA 违约历史 + 报告。
 * 让 dashboard/notifications widget + dashboard/reports widget + 经理视角"violation 趋势" 都有数。
 */
import type { PrismaClient, User } from '@prisma/client'
import { daysAgo, hoursAgo, minutesAgo, pick, rand } from './helpers'

// ============================================================
// Notifications — 给每个用户混合发送
// ============================================================

const NOTI_TEMPLATES: Array<{
  type: any
  title: string
  message: string
  priority: any
}> = [
  { type: 'TICKET_ASSIGNED', title: '新工单已分配给您', message: '工单 TKT-202604-XXXXXX 已分配给您处理，请及时跟进。', priority: 'NORMAL' },
  { type: 'TICKET_ASSIGNED', title: '【紧急】P1 工单已分配', message: '高优先级 P1 工单 TKT-202604-XXXXXX，请立即响应。', priority: 'URGENT' },
  { type: 'TICKET_UPDATED', title: '工单状态已更新', message: '您关注的工单状态由 IN_PROGRESS 变更为 RESOLVED。', priority: 'NORMAL' },
  { type: 'TICKET_COMMENTED', title: '@提到了您', message: '王伟 (L2) 在工单 TKT-202604-XXXXXX 中 @ 您 — "请协助查 EDR 日志"。', priority: 'HIGH' },
  { type: 'TICKET_ESCALATED', title: '工单已升级', message: '工单 TKT-202604-XXXXXX 已从 L2 升级到 L3 处理。', priority: 'HIGH' },
  { type: 'SLA_WARNING', title: 'SLA 即将违约', message: '工单 TKT-202604-XXXXXX 距首次响应 SLA 截止还有 15 分钟。', priority: 'HIGH' },
  { type: 'SLA_BREACHED', title: 'SLA 已违约', message: '工单 TKT-202604-XXXXXX 解决时限已超 32 分钟。', priority: 'URGENT' },
  { type: 'SYSTEM_ALERT', title: '系统告警', message: '检测到 SIEM 平台连接异常，请检查 Operations → SIEM 配置。', priority: 'HIGH' },
  { type: 'SIEM_SYNC_FAILED', title: 'SIEM 同步失败', message: '工单 TKT-202604-XXXXXX 反向同步到 Splunk 失败 3 次。', priority: 'HIGH' },
  { type: 'MENTION', title: '@提到了您', message: '陈安 (L3) 在工单评论中 @ 您。', priority: 'NORMAL' },
  { type: 'REMINDER', title: '工单提醒', message: '您的待处理工单已超过 24h 未更新，请及时跟进。', priority: 'LOW' },
]

export async function seedNotifications(prisma: PrismaClient, tenantId: string, users: User[]) {
  const internalUsers = users.filter((u) => u.role !== 'CUSTOMER_USER')
  if (internalUsers.length === 0) return 0

  // 真实工单号池
  const tickets = await prisma.ticket.findMany({
    where: { tenantId },
    select: { ticketNumber: true, id: true },
    take: 35,
  })

  const notifs: any[] = []
  for (const u of internalUsers) {
    // 每个用户分配 3-7 条通知
    const count = rand(3, 7)
    for (let i = 0; i < count; i++) {
      const tpl = pick(NOTI_TEMPLATES)
      const t = tickets[rand(0, tickets.length - 1)]
      const isRead = Math.random() < 0.4
      const ageMinutes = rand(5, 60 * 24 * 7) // 5min ~ 7天
      const createdAt = minutesAgo(ageMinutes)

      notifs.push({
        tenantId,
        userId: u.id,
        type: tpl.type,
        title: tpl.title,
        message: tpl.message.replace('TKT-202604-XXXXXX', t.ticketNumber),
        priority: tpl.priority,
        entityType: 'Ticket',
        entityId: t.id,
        entityNumber: t.ticketNumber,
        actionUrl: `/tickets/${t.id}`,
        channels: ['IN_APP', 'EMAIL'],
        channelStatus: { IN_APP: { sent: true, sentAt: createdAt }, EMAIL: { sent: true, sentAt: createdAt } },
        isRead,
        readAt: isRead ? new Date(createdAt.getTime() + rand(5, 360) * 60_000) : null,
        isArchived: false,
        createdAt,
      })
    }
  }
  await prisma.notification.createMany({ data: notifs })
  console.log(`Created ${notifs.length} notifications across ${internalUsers.length} users`)
  return notifs.length
}

// ============================================================
// SLA Breach 历史
// ============================================================

export async function seedSlaBreaches(prisma: PrismaClient, tenantId: string, userMap: Record<string, User>) {
  const slaRules = await prisma.slaRule.findMany({ where: { tenantId } })
  if (slaRules.length === 0) return 0

  const breachedTickets = await prisma.ticket.findMany({
    where: { tenantId, priority: { in: ['P1', 'P2'] } },
    take: 8,
    orderBy: { createdAt: 'desc' },
  })

  const breaches: any[] = []
  for (const t of breachedTickets) {
    const slaRule = slaRules.find((r) => r.ticketPriority === t.priority) || slaRules[0]
    const breachedNode = pick(['first_response', 'first_handle', 'resolve'])
    const breachedAt = hoursAgo(rand(1, 72))
    const dueAt = new Date(breachedAt.getTime() - rand(15, 120) * 60_000)
    const assignee = t.assigneeId ? Object.values(userMap).find((u) => u.id === t.assigneeId) : null

    breaches.push({
      tenantId,
      ticketId: t.id,
      ticketNumber: t.ticketNumber,
      slaRuleId: slaRule.id,
      breachedNode,
      dueAt,
      breachedAt,
      delayMinutes: (breachedAt.getTime() - dueAt.getTime()) / 60_000,
      assigneeId: assignee?.id || null,
      assigneeName: assignee?.name || null,
      assignmentGroup: pick(['l1-triage', 'l2-investigation', 'l3-expert']),
      escalated: Math.random() < 0.4,
      escalatedAt: Math.random() < 0.4 ? new Date(breachedAt.getTime() + 5 * 60_000) : null,
      escalationTarget: pick(['l3-expert', 'soc-manager']),
      createdAt: breachedAt,
    })
  }

  // (ticketId, breachedNode) 唯一，重复跑 seed 时跳过已有的，别让整轮 seed 在这里炸掉
  await prisma.slaBreach.createMany({ data: breaches, skipDuplicates: true })
  console.log(`Created ${breaches.length} SLA breach records`)
  return breaches.length
}

// ============================================================
// Reports
// ============================================================

export async function seedReports(prisma: PrismaClient, tenantId: string, adminId: string) {
  const now = new Date()
  const reports = [
    {
      name: '2026 年第 17 周 — SOC 周报',
      type: 'WEEKLY' as const,
      status: 'COMPLETED' as const,
      format: 'PDF' as const,
      startDate: new Date(now.getTime() - 7 * 86_400_000),
      endDate: now,
      metrics: { totalTickets: 87, resolved: 71, breached: 4, avgResolveMinutes: 187, slaCompliance: 95.4, mttr: '3h 7m', mttd: '12m' },
      generatedAt: hoursAgo(2),
      filePath: '/reports/2026-W17-weekly.pdf',
      fileSize: 1_842_736,
      recipients: ['liu@signaldesk.local', 'zhu@signaldesk.local', 'signaldesk@reallysec.com'],
      sentByEmail: true,
      sentAt: hoursAgo(1),
    },
    {
      name: '2026 年 4 月 — SOC 月报',
      type: 'MONTHLY' as const,
      status: 'COMPLETED' as const,
      format: 'PDF' as const,
      startDate: new Date(now.getFullYear(), now.getMonth() - 1, 1),
      endDate: new Date(now.getFullYear(), now.getMonth(), 0),
      metrics: { totalTickets: 384, resolved: 351, breached: 18, avgResolveMinutes: 224, slaCompliance: 92.7, mttr: '3h 44m', mttd: '14m', topCategories: ['钓鱼攻击', '暴力破解', '漏洞管理'] },
      generatedAt: daysAgo(3),
      filePath: '/reports/2026-04-monthly.pdf',
      fileSize: 5_127_392,
      recipients: ['liu@signaldesk.local', 'zhu@signaldesk.local', 'signaldesk@reallysec.com'],
      sentByEmail: true,
      sentAt: daysAgo(3),
    },
    {
      name: 'AI 调用成本审计 — 2026 Q1',
      type: 'CUSTOM' as const,
      status: 'COMPLETED' as const,
      format: 'CSV' as const,
      startDate: new Date(now.getFullYear(), 0, 1),
      endDate: new Date(now.getFullYear(), 2, 31),
      metrics: { totalRequests: 21847, totalTokens: 38_472_891, totalCostUSD: 184.27, avgLatencyMs: 612, byProvider: { DOUBAO: 18472, DEEPSEEK: 3375 } },
      generatedAt: daysAgo(15),
      filePath: '/reports/ai-cost-2026Q1.csv',
      fileSize: 248_192,
      recipients: ['signaldesk@reallysec.com'],
      sentByEmail: true,
      sentAt: daysAgo(15),
    },
    {
      name: '客户 ACME — 2026 年 4 月 SLA 报告',
      type: 'MONTHLY' as const,
      status: 'COMPLETED' as const,
      format: 'PDF' as const,
      startDate: new Date(now.getFullYear(), now.getMonth() - 1, 1),
      endDate: new Date(now.getFullYear(), now.getMonth(), 0),
      metrics: { customerTickets: 47, breached: 1, avgResolveMinutes: 156, slaCompliance: 97.9 },
      generatedAt: daysAgo(2),
      filePath: '/reports/customer-ACME-2026-04.pdf',
      fileSize: 892_341,
      recipients: ['acme.contact@signaldesk.local'],
      sentByEmail: true,
      sentAt: daysAgo(2),
    },
    {
      name: '本周报告（生成中…）',
      type: 'WEEKLY' as const,
      status: 'GENERATING' as const,
      format: 'PDF' as const,
      startDate: new Date(now.getTime() - 7 * 86_400_000),
      endDate: now,
      generatedAt: null,
      recipients: ['liu@signaldesk.local'],
      sentByEmail: false,
    },
  ]

  for (const r of reports) {
    await prisma.report.create({
      data: {
        tenantId,
        ...r,
        generatedById: adminId,
        generatedByName: '系统管理员',
      } as any,
    })
  }
  console.log(`Created ${reports.length} reports (weekly/monthly/custom)`)

  // 定时订阅：此前没有任何种子写这张表，「定时订阅」页签永远是空列表。先删后建，可重复执行
  await prisma.reportSchedule.deleteMany({ where: { tenantId } })
  const recipients = ['liu@signaldesk.local', 'signaldesk@reallysec.com']
  const schedules = [
    { name: 'SOC 周报', type: 'WEEKLY' as const, format: 'CSV' as const, cronExpression: '0 9 * * 1', lastRunAt: hoursAgo(2) },
    { name: 'SLA 月报', type: 'MONTHLY' as const, format: 'JSON' as const, cronExpression: '0 8 1 * *', lastRunAt: daysAgo(29) },
  ]
  for (const sc of schedules) {
    await prisma.reportSchedule.create({
      data: { tenantId, ...sc, recipients, isActive: true, createdById: adminId, createdByName: '系统管理员' },
    })
  }
  console.log(`Created ${schedules.length} report schedules`)
}
