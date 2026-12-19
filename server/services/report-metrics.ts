// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { serverTimezone } from '../lib/locale'
import { prisma } from '../lib/prisma'
import { csvCell } from '../lib/csv'
import { ticketScopeSql, type TicketScope } from './access-scope'
import { summarizeWorklog, type WorklogSummary } from './worklog'
import { summarizeCsat, type CsatSummary } from './survey'

/**
 * 报表（3-5）。
 *
 * **指标口径的唯一真源**。`GET /api/dashboard/reports/:type` 原本自己写了一套
 * 聚合，现在改成调这里 —— 两处各算一份，迟早有一天 Dashboard 和邮件里的数字对不上，
 * 而这种不一致最难查（两边都"看起来对"）。测试直接断言两条路径算出的对象相等。
 *
 * 不落盘：Report.filePath 保持 null，CSV / JSON 一律按需从 metrics 快照实时渲染。
 * why：容器文件系统不持久（重建即丢），挂卷又要额外运维；而这些报表就是十几个
 * 聚合数字，重新序列化的成本可以忽略。metrics 快照本身存进 Report.metrics，
 * 所以历史报表的数字**不会**随数据变化而漂移。
 */

// ========== 时间窗 ==========

export type ReportType = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'CUSTOM'

/** 与既有 /api/dashboard/reports/:type 完全一致的窗口口径：从 now 往回推。 */
export function periodFor(type: Exclude<ReportType, 'CUSTOM'>, now = new Date()) {
  const start = new Date(now)
  switch (type) {
    case 'DAILY':
      start.setHours(start.getHours() - 24)
      break
    case 'WEEKLY':
      start.setDate(start.getDate() - 7)
      break
    case 'MONTHLY':
      start.setDate(start.getDate() - 30)
      break
  }
  return { start, end: now }
}

// ========== 指标 ==========

export interface ReportMetrics {
  period: { start: string; end: string }
  tickets: {
    totalCreated: number
    totalResolved: number
    totalClosed: number
    byPriority: Record<string, number>
    byStatus: Record<string, number>
    avgResolutionMinutes: number
    slaComplianceRate: number
    topCategories: Array<{ category: string; count: number }>
  }
  alerts: {
    totalReceived: number
    bySeverity: Record<string, number>
  }
  /** 工时。按 workedAt 落窗，所以补录的工时会记到它实际发生的那一期。 */
  worklog: WorklogSummary
  /** 结案满意度。按 sentAt 落窗的同批次口径，回收率分母＝本期发出数。 */
  csat: CsatSummary
}

/**
 * SLA 合规率（纯函数）：本期创建的工单里无违约的占比，保留两位小数。
 * breachedTickets 必须是**去重后的工单张数**而不是违约记录数（见下方查询注释）；
 * 夹到 [0, 100] 是兜底，正常口径下分子不会超过分母。
 */
export function computeSlaComplianceRate(totalCreated: number, breachedTickets: number): number {
  if (totalCreated <= 0) return 100
  const ok = Math.min(Math.max(totalCreated - breachedTickets, 0), totalCreated)
  return Math.round((ok / totalCreated) * 10000) / 100
}

/**
 * 计算一个时间窗内的报表指标。
 *
 * 上界用 `lte: end`：定时报告要算「上一周」这种闭区间，实时看板传 end=now
 * 与原先的「只有下界」等价，所以两条路径的数字仍然相同。
 */
export async function computeReportMetrics(
  tenantId: string,
  start: Date,
  end: Date,
  // 看板即时报表传查看者的可见范围；定时报告（无人上下文、发给管理层）不传 = 全租户。
  // why 工单类指标都要套范围：GROUP 模式下 L1 不该从报表里拿到别组的工单量与分类
  scope?: TicketScope
): Promise<ReportMetrics> {
  const createdIn = { gte: start, lte: end }
  const sw = scope?.where ?? {}
  const scopeSql = ticketScopeSql(scope, 't')

  const [
    totalCreated,
    totalResolved,
    totalClosed,
    byPriority,
    byStatus,
    byCategory,
    alertBySeverity,
    totalAlerts,
    breachedTicketCount,
    resolutionTimeResult,
    worklog,
    csat,
  ] = await Promise.all([
    prisma.ticket.count({ where: { tenantId, isDeleted: false, ...sw, createdAt: createdIn } }),
    // 结案数与处理时长按 Ticket.resolvedAt 落窗：它是「进入终态的时刻」的事实源
    // （schema 注释），updatedAt 会被改标签 / 加评论等任何写入推后，用它算出的
    // 处理时长是「最后一次被碰」而不是「解决用了多久」
    prisma.ticket.count({
      where: { tenantId, isDeleted: false, ...sw, status: 'RESOLVED', resolvedAt: createdIn },
    }),
    prisma.ticket.count({
      where: { tenantId, isDeleted: false, ...sw, status: 'CLOSED', resolvedAt: createdIn },
    }),
    prisma.ticket.groupBy({
      by: ['priority'],
      where: { tenantId, isDeleted: false, ...sw, createdAt: createdIn },
      _count: { id: true },
    }),
    prisma.ticket.groupBy({
      by: ['status'],
      where: { tenantId, isDeleted: false, ...sw, createdAt: createdIn },
      _count: { id: true },
    }),
    prisma.ticket.groupBy({
      by: ['category'],
      where: { tenantId, isDeleted: false, ...sw, createdAt: createdIn, category: { not: null } },
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
      take: 5,
    }),
    prisma.alert.groupBy({
      by: ['severity'],
      where: { tenantId, alertTime: createdIn },
      _count: { id: true },
    }),
    prisma.alert.count({ where: { tenantId, alertTime: createdIn } }),
    // 违约数按「本期创建的工单里有过违约的张数」去重计。
    // why 不能直接数 SlaBreach 记录：一张单可以在首响、解决等多个节点各违约一次，
    // 记录数会把它减好几次，合规率被低估甚至算成负数；而且分子分母要是同一批工单
    // （本期创建的），用 breachedAt 落窗会混进上期工单的违约。
    prisma.$queryRaw`
      SELECT COUNT(*)::int AS n
      FROM "Ticket" t
      WHERE t."tenantId" = ${tenantId}
        AND t."isDeleted" = false
        AND t."createdAt" >= ${start}
        AND t."createdAt" <= ${end}
        AND ${scopeSql}
        AND EXISTS (
          SELECT 1 FROM "SlaBreach" b
          WHERE b."tenantId" = ${tenantId} AND b."ticketId" = t."id"
        )
    `.then((rows) => Number((rows as Array<{ n: number }>)[0]?.n ?? 0)),
    prisma.$queryRaw`
      SELECT AVG(EXTRACT(EPOCH FROM (t."resolvedAt" - t."createdAt")) / 60) as avg_minutes
      FROM "Ticket" t
      WHERE t."tenantId" = ${tenantId}
        AND t."isDeleted" = false
        AND t."status" IN ('RESOLVED', 'CLOSED')
        AND t."resolvedAt" >= ${start}
        AND t."resolvedAt" <= ${end}
        AND ${scopeSql}
    ` as Promise<[{ avg_minutes: number | null }]>,
    summarizeWorklog(tenantId, start, end, scope?.where),
    summarizeCsat(tenantId, start, end, scope?.where),
  ])

  const priorityBreakdown: Record<string, number> = {}
  for (const p of byPriority) priorityBreakdown[p.priority] = p._count.id

  const statusBreakdown: Record<string, number> = {}
  for (const s of byStatus) statusBreakdown[s.status] = s._count.id

  const alertSeverityBreakdown: Record<string, number> = {}
  for (const a of alertBySeverity) alertSeverityBreakdown[a.severity] = a._count.id

  const avgResolutionMinutes = resolutionTimeResult[0]?.avg_minutes
    ? Math.round(Number(resolutionTimeResult[0].avg_minutes))
    : 0

  const slaComplianceRate = computeSlaComplianceRate(totalCreated, breachedTicketCount)

  return {
    period: { start: start.toISOString(), end: end.toISOString() },
    tickets: {
      totalCreated,
      totalResolved,
      totalClosed,
      byPriority: priorityBreakdown,
      byStatus: statusBreakdown,
      avgResolutionMinutes,
      slaComplianceRate,
      topCategories: byCategory.map((cat) => ({
        category: cat.category || 'Uncategorized',
        count: cat._count.id,
      })),
    },
    alerts: {
      totalReceived: totalAlerts,
      bySeverity: alertSeverityBreakdown,
    },
    worklog,
    csat,
  }
}

// ========== 逐日序列 ==========

export interface DailySeries {
  /** 按 Ticket.resolvedAt 落日：当天结案数与平均处理时长（分钟） */
  resolution: Array<{ date: string; resolved: number; avgMinutes: number }>
  /** 按 TicketSurvey.respondedAt 落日：当天回收数与平均分 */
  csat: Array<{ date: string; responded: number; avgScore: number }>
}

/**
 * 报表页「处理时长」「CSAT」两张卡的逐日走势。
 *
 * why 单独一个函数而不塞进 computeReportMetrics：指标快照落进 Report.metrics 存档，
 * 序列每天几十个点没必要跟着存；而且它只给看板画图用，定时报告邮件不需要。
 * 日切用 serverTimezone，跟 dashboard/trends 的工单/告警日桶一样按服务器时区，
 * 前端 fillDays 再按同一套日期键补零。列是 timestamp without time zone（内容 UTC），
 * 要先 AT TIME ZONE 'UTC' 再转 tz；只写一步 Postgres 会把它当 tz 本地时间，反向错 8 小时。
 */
export async function computeDailySeries(
  tenantId: string,
  start: Date,
  // 与 computeReportMetrics 同：看板传查看者的可见范围，缺省全租户
  scope?: TicketScope
): Promise<DailySeries> {
  const tz = serverTimezone()
  const scopeSql = ticketScopeSql(scope, 't')
  const [resolution, csat] = await Promise.all([
    prisma.$queryRaw`
      SELECT DATE(t."resolvedAt" AT TIME ZONE 'UTC' AT TIME ZONE ${tz}) AS date,
             COUNT(*)::int AS resolved,
             AVG(EXTRACT(EPOCH FROM (t."resolvedAt" - t."createdAt")) / 60) AS avg_minutes
      FROM "Ticket" t
      WHERE t."tenantId" = ${tenantId}
        AND t."isDeleted" = false
        AND t."resolvedAt" >= ${start}
        AND ${scopeSql}
      GROUP BY 1
      ORDER BY 1 ASC
    ` as Promise<Array<{ date: Date; resolved: number; avg_minutes: number | null }>>,
    // 满意度挂在工单上，范围同样按工单算 —— 看不到的单子，它的评分也不该进走势
    prisma.$queryRaw`
      SELECT DATE(s."respondedAt" AT TIME ZONE 'UTC' AT TIME ZONE ${tz}) AS date,
             COUNT(*)::int AS responded,
             AVG(s."score") AS avg_score
      FROM "TicketSurvey" s
      JOIN "Ticket" t ON t."id" = s."ticketId" AND t."tenantId" = s."tenantId"
      WHERE s."tenantId" = ${tenantId}
        AND s."respondedAt" >= ${start}
        AND s."score" IS NOT NULL
        AND ${scopeSql}
      GROUP BY 1
      ORDER BY 1 ASC
    ` as Promise<Array<{ date: Date; responded: number; avg_score: number | null }>>,
  ])
  return {
    resolution: resolution.map((r) => ({
      date: r.date.toISOString().slice(0, 10),
      resolved: Number(r.resolved),
      avgMinutes: Math.round(Number(r.avg_minutes ?? 0)),
    })),
    csat: csat.map((r) => ({
      date: r.date.toISOString().slice(0, 10),
      responded: Number(r.responded),
      avgScore: Math.round(Number(r.avg_score ?? 0) * 10) / 10,
    })),
  }
}

// ========== 序列化 ==========

// CSV 单元格转义（含公式注入防护）统一走 lib/csv.ts 的 csvCell，分类名来自告警，不可信
export function metricsToCsv(type: string, m: ReportMetrics, generatedAt: string): string {
  const rows: Array<[string, string, unknown]> = [
    ['Report', 'Type', type],
    ['Report', 'Period Start', m.period.start],
    ['Report', 'Period End', m.period.end],
    ['Report', 'Generated At', generatedAt],
    ['Tickets', 'Total Created', m.tickets.totalCreated],
    ['Tickets', 'Total Resolved', m.tickets.totalResolved],
    ['Tickets', 'Total Closed', m.tickets.totalClosed],
    ['Tickets', 'Avg Resolution (min)', m.tickets.avgResolutionMinutes],
    ['Tickets', 'SLA Compliance Rate (%)', m.tickets.slaComplianceRate],
    ...Object.entries(m.tickets.byPriority).map(
      ([k, v]) => ['Tickets By Priority', k, v] as [string, string, unknown]
    ),
    ...Object.entries(m.tickets.byStatus).map(
      ([k, v]) => ['Tickets By Status', k, v] as [string, string, unknown]
    ),
    ...m.tickets.topCategories.map(
      (c) => ['Top Categories', c.category, c.count] as [string, string, unknown]
    ),
    // 老报表的 metrics 快照里没有 worklog 字段，渲染历史报表时直接跳过这一段
    ...(m.worklog
      ? ([
          ['Worklog', 'Total Minutes', m.worklog.totalMinutes],
          ...m.worklog.byUser.map(
            (u) => ['Worklog By User', u.userName, u.minutes] as [string, string, unknown]
          ),
        ] as Array<[string, string, unknown]>)
      : []),
    // 同上：老报表快照没有 csat 字段，历史报表照样要能渲染出来
    ...(m.csat
      ? ([
          ['CSAT', 'Surveys Sent', m.csat.sent],
          ['CSAT', 'Responses', m.csat.responded],
          ['CSAT', 'Response Rate (%)', m.csat.responseRate],
          ['CSAT', 'Average Score', m.csat.avgScore],
          ...Object.entries(m.csat.distribution).map(
            ([k, v]) => ['CSAT By Score', k, v] as [string, string, unknown]
          ),
        ] as Array<[string, string, unknown]>)
      : []),
    ['Alerts', 'Total Received', m.alerts.totalReceived],
    ...Object.entries(m.alerts.bySeverity).map(
      ([k, v]) => ['Alerts By Severity', k, v] as [string, string, unknown]
    ),
  ]

  return ['Section,Metric,Value', ...rows.map((r) => r.map(csvCell).join(','))].join('\n')
}

export function reportFileName(type: string, endIso: string, format: string): string {
  return `signaldesk-report-${type.toLowerCase()}-${endIso.slice(0, 10)}.${format.toLowerCase()}`
}
