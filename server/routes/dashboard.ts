// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { z } from 'zod'
import { prisma } from '../lib/prisma'
import { auth, type AuthUser } from '../middleware/auth'
import {
  computeDailySeries,
  computeReportMetrics,
  metricsToCsv,
  periodFor,
  reportFileName,
} from '../services/report-metrics'
import { ticketScopeFor, ticketScopeSql, type TicketScope } from '../services/access-scope'
import type { AppEnv } from '../types'
import { serverTimezone } from '../lib/locale'
import { auditBeforeExport, auditRequestContext } from '../services/audit-view'

export const dashboardRoutes = new Hono<AppEnv>()

dashboardRoutes.use('*', auth())

/*
 * 工单类数字一律套查看者的记录可见范围（services/access-scope.ts）。
 * why：GROUP 模式下 L1 在工单列表里只看得到本组/自己相关的单，看板若按全租户统计，
 * 「最近工单」直接把别组工单标题列出来，计数和趋势也会泄露别组工作量 —— 等于绕过范围。
 * 告警不在记录范围模型里（告警列表本身全租户可见），告警计数保持全租户。
 */

/**
 * GET /api/dashboard/stats - 仪表盘统计
 */
dashboardRoutes.get('/stats', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const scope = await ticketScopeFor(user, tenantId)
  const scopeSql = ticketScopeSql(scope, 't')

  const [
    ticketStats,
    alertStats,
    recentTickets,
    breachedCount,
  ] = await Promise.all([
    // 工单统计
    prisma.ticket.groupBy({
      by: ['status'],
      where: { tenantId, isDeleted: false, ...scope.where },
      _count: { id: true },
    }),

    // 告警统计
    prisma.alert.groupBy({
      by: ['severity'],
      where: { tenantId },
      _count: { id: true },
    }),

    // 最近工单
    prisma.ticket.findMany({
      where: { tenantId, isDeleted: false, ...scope.where },
      include: {
        assignee: { select: { id: true, name: true, avatar: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
    }),

    // SLA 违约工单数
    // why 用 groupBy 而不是 count()：一张工单可以在多个节点上违约（首响 + 解决 …），
    // count() 数的是违约记录条数。卡片文案写的是「个工单已违约」，直接用记录数
    // 会把 8 张工单报成 16 张，管理者据此排班就会高估一倍。
    // 改成 COUNT(DISTINCT) 联 Ticket：SlaBreach 没有到 Ticket 的关系字段，
    // 要套可见范围只能在 SQL 里联表
    prisma.$queryRaw`
      SELECT COUNT(DISTINCT b."ticketId")::int AS n
      FROM "SlaBreach" b
      JOIN "Ticket" t ON t."id" = b."ticketId" AND t."tenantId" = b."tenantId"
      WHERE b."tenantId" = ${tenantId}
        AND t."isDeleted" = false
        AND ${scopeSql}
    `.then((rows) => Number((rows as Array<{ n: number }>)[0]?.n ?? 0)),
  ])

  // 汇总工单
  const ticketByStatus: Record<string, number> = {}
  let totalTickets = 0
  let openTickets = 0

  for (const stat of ticketStats) {
    ticketByStatus[stat.status] = stat._count.id
    totalTickets += stat._count.id
    if (!['CLOSED', 'RESOLVED'].includes(stat.status)) {
      openTickets += stat._count.id
    }
  }

  // 汇总告警
  const alertBySeverity: Record<string, number> = {}
  let totalAlerts = 0

  for (const stat of alertStats) {
    alertBySeverity[stat.severity] = stat._count.id
    totalAlerts += stat._count.id
  }

  // 未处理告警
  const unprocessedAlerts = await prisma.alert.count({
    where: { tenantId, status: 'NEW' },
  })

  return c.json({
    success: true,
    data: {
      tickets: {
        total: totalTickets,
        open: openTickets,
        breached: breachedCount,
        byStatus: ticketByStatus,
      },
      alerts: {
        total: totalAlerts,
        unprocessed: unprocessedAlerts,
        bySeverity: alertBySeverity,
      },
      recentTickets,
    },
  })
})

/**
 * GET /api/dashboard/trends - 按天的流量序列 + 当前周期与上一周期的对比
 *
 * days 必须是 1..365 的整数。
 * why：parseInt('abc') 得 NaN，setDate(NaN) 产出 Invalid Date，进 SQL 绑定直接 500；
 * 不设上限则 days=1000000 会把全表按天聚合一遍，一个请求就能拖慢库。
 *
 * 日切一律按 serverTimezone()：createdAt / alertTime 是 timestamp without time zone、
 * 内容是 UTC，要先 AT TIME ZONE 'UTC' 再 AT TIME ZONE tz 才落到本地日（同 workload.ts）。
 * 此前直接 DATE("createdAt") 按 UTC 切日，东八区早上 8 点前的单记到前一天，
 * 仪表盘选「今天」时尤其扎眼。
 */
const trendsQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
})

/** 「今天」那一档按小时出图：一个日桶画出来只是一个点 */
const HOURLY_DAYS = 1

/**
 * 时间戳超过「现在」多少分钟以内仍算数。
 * why：SIEM 推来的 alertTime 会有几分钟时钟偏差，一刀切在 now 会让刚到的告警在图上忽隐忽现；
 * 但不设上界的话，时区写错（裸时间按 UTC 解析，整体 +8h）或 2099 年这种脏数据会永远
 * 算进「当前周期」，环比被单方面抬高。两段周期、日桶、小时桶共用这一个上界。
 */
const FUTURE_TOLERANCE_MINUTES = 5

interface PeriodCounts {
  ticketsCreated: number
  alertsReceived: number
  criticalAlerts: number
}

interface TrendPeriod {
  days: number
  timezone: string
  /** 本地日期 YYYY-MM-DD，前端按它补零，不用浏览器时区自己猜「今天」 */
  today: string
  /** 本地当前小时 0..23，「今天」那张小时图画到这里为止 */
  hour: number
  current: PeriodCounts & { start: string; end: string }
  previous: PeriodCounts & { start: string; end: string }
}

/**
 * 当前周期 vs 上一周期，两段等长、截止到同一时刻。
 *
 * 当前周期 = 本地今天往前 days-1 天的 00:00 到现在；上一周期 = 再往前 days 天的 00:00
 * 到「现在减 days 天」。why 不用前端拿逐日数据前后两段相减：今天还没过完，拿半天
 * 跟上一周期完整的一天比，早上看永远是大跌 —— 选「今天」时就是拿上午九点跟昨天全天比。
 * 截到同一时刻，比的才是同样长的时间。当前周期的数恰好等于图上最近 days 个日桶之和。
 * 两段的上界都放宽 FUTURE_TOLERANCE_MINUTES（日桶同一个上界，卡片仍等于图）；
 * 上一周期的上界再不超过当前周期起点，免得深夜那几分钟两段重叠、重复计数。
 *
 * 边界在 SQL 里按 tz 算（含夏令时），再转回 UTC 墙钟跟列比较。
 */
async function computeTrendPeriod(
  tenantId: string,
  days: number,
  now: Date,
  upper: Date,
  scope: TicketScope
): Promise<TrendPeriod> {
  const tz = serverTimezone()
  const nowIso = now.toISOString()
  const upperIso = upper.toISOString()
  const rows = await prisma.$queryRaw<Array<{
    today: string
    hour: number
    cur_start: Date
    cur_end: Date
    prev_start: Date
    prev_end: Date
    tickets_cur: number
    tickets_prev: number
    alerts_cur: number
    alerts_prev: number
    critical_cur: number
    critical_prev: number
  }>>`
    WITH b AS (
      SELECT date_trunc('day', ${nowIso}::timestamptz AT TIME ZONE ${tz}) AS today_local,
             ${nowIso}::timestamptz AT TIME ZONE ${tz} AS now_local
    ), w AS (
      SELECT to_char(b.today_local, 'YYYY-MM-DD') AS today,
             EXTRACT(HOUR FROM b.now_local)::int AS hour,
             ((b.today_local - make_interval(days => ${days - 1}::int)) AT TIME ZONE ${tz}) AT TIME ZONE 'UTC' AS cur_start,
             ${nowIso}::timestamptz AT TIME ZONE 'UTC' AS cur_end,
             ((b.today_local - make_interval(days => ${2 * days - 1}::int)) AT TIME ZONE ${tz}) AT TIME ZONE 'UTC' AS prev_start,
             ((b.now_local - make_interval(days => ${days}::int)) AT TIME ZONE ${tz}) AT TIME ZONE 'UTC' AS prev_end
      FROM b
    ), u AS (
      SELECT w.*,
             ${upperIso}::timestamptz AT TIME ZONE 'UTC' AS cur_upper,
             LEAST(w.prev_end + make_interval(mins => ${FUTURE_TOLERANCE_MINUTES}::int), w.cur_start) AS prev_upper
      FROM w
    )
    SELECT u.today, u.hour, u.cur_start, u.cur_end, u.prev_start, u.prev_end,
           tk.cur AS tickets_cur, tk.prev AS tickets_prev,
           al.cur AS alerts_cur, al.prev AS alerts_prev,
           al.crit_cur AS critical_cur, al.crit_prev AS critical_prev
    FROM u,
    LATERAL (
      SELECT COUNT(*) FILTER (WHERE t."createdAt" >= u.cur_start)::int AS cur,
             COUNT(*) FILTER (WHERE t."createdAt" < u.prev_upper)::int AS prev
      FROM "Ticket" t
      WHERE t."tenantId" = ${tenantId}
        AND t."isDeleted" = false
        AND t."createdAt" >= u.prev_start
        AND t."createdAt" <= u.cur_upper
        AND ${ticketScopeSql(scope, 't')}
    ) tk,
    LATERAL (
      SELECT COUNT(*) FILTER (WHERE a."alertTime" >= u.cur_start)::int AS cur,
             COUNT(*) FILTER (WHERE a."alertTime" < u.prev_upper)::int AS prev,
             COUNT(*) FILTER (WHERE a."alertTime" >= u.cur_start AND a.severity = 'CRITICAL')::int AS crit_cur,
             COUNT(*) FILTER (WHERE a."alertTime" < u.prev_upper AND a.severity = 'CRITICAL')::int AS crit_prev
      FROM "Alert" a
      WHERE a."tenantId" = ${tenantId}
        AND a."alertTime" >= u.prev_start
        AND a."alertTime" <= u.cur_upper
    ) al
  `
  const r = rows[0]
  return {
    days,
    timezone: tz,
    today: r.today,
    hour: Number(r.hour),
    current: {
      start: r.cur_start.toISOString(),
      end: r.cur_end.toISOString(),
      ticketsCreated: Number(r.tickets_cur),
      alertsReceived: Number(r.alerts_cur),
      criticalAlerts: Number(r.critical_cur),
    },
    previous: {
      start: r.prev_start.toISOString(),
      end: r.prev_end.toISOString(),
      ticketsCreated: Number(r.tickets_prev),
      alertsReceived: Number(r.alerts_prev),
      criticalAlerts: Number(r.critical_prev),
    },
  }
}

dashboardRoutes.get('/trends', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const { days } = trendsQuerySchema.parse({ days: c.req.query('days') || undefined })
  const scope = await ticketScopeFor(user, tenantId)
  const tz = serverTimezone()

  const now = new Date()
  const upper = new Date(now.getTime() + FUTURE_TOLERANCE_MINUTES * 60_000)
  // 多往回推一天：夏令时那天有 25 小时，「now - days 天」会晚于本地的周期起点 00:00，
  // 最早那天的桶就缺了一截。多出来的桶前端按 period.today 只取最近 days 天，自然丢掉
  const startDate = new Date(now)
  startDate.setDate(startDate.getDate() - days - 1)

  const [ticketTrends, alertTrends, daily, period, hourly] = await Promise.all([
    prisma.$queryRaw`
      SELECT to_char((t."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${tz})::date, 'YYYY-MM-DD') as date,
             COUNT(*) as created,
             COUNT(*) FILTER (WHERE t.status IN ('RESOLVED', 'CLOSED')) as resolved
      FROM "Ticket" t
      WHERE t."tenantId" = ${tenantId}
        AND t."createdAt" >= ${startDate}
        AND t."createdAt" <= ${upper}
        AND t."isDeleted" = false
        AND ${ticketScopeSql(scope, 't')}
      GROUP BY 1
      ORDER BY 1 ASC
    ` as Promise<{ date: string; created: bigint; resolved: bigint }[]>,

    prisma.$queryRaw`
      SELECT to_char(("alertTime" AT TIME ZONE 'UTC' AT TIME ZONE ${tz})::date, 'YYYY-MM-DD') as date,
             COUNT(*) as received,
             COUNT(*) FILTER (WHERE severity = 'CRITICAL') as critical
      FROM "Alert"
      WHERE "tenantId" = ${tenantId}
        AND "alertTime" >= ${startDate}
        AND "alertTime" <= ${upper}
      GROUP BY 1
      ORDER BY 1 ASC
    ` as Promise<{ date: string; received: bigint; critical: bigint }[]>,
    // 报表页处理时长 / CSAT 两张卡的逐日走势，口径在 services/report-metrics.ts
    computeDailySeries(tenantId, startDate, scope),
    computeTrendPeriod(tenantId, days, now, upper, scope),
    // 「今天」按本地小时再出一份。startDate 只为走索引，
    // 再按本地日期收窄到今天，昨天的小时不混进来
    days === HOURLY_DAYS
      ? (prisma.$queryRaw`
          SELECT to_char(date_trunc('hour', t."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${tz}), 'YYYY-MM-DD"T"HH24') as hour,
                 COUNT(*)::int as created,
                 COUNT(*) FILTER (WHERE t.status IN ('RESOLVED', 'CLOSED'))::int as resolved
          FROM "Ticket" t
          WHERE t."tenantId" = ${tenantId}
            AND t."createdAt" >= ${startDate}
            AND t."createdAt" <= ${upper}
            AND (t."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${tz})::date
                = (${now.toISOString()}::timestamptz AT TIME ZONE ${tz})::date
            AND t."isDeleted" = false
            AND ${ticketScopeSql(scope, 't')}
          GROUP BY 1
          ORDER BY 1 ASC
        ` as Promise<{ hour: string; created: number; resolved: number }[]>)
      : Promise.resolve(null),
  ])

  return c.json({
    success: true,
    data: {
      tickets: ticketTrends.map((t) => ({
        date: t.date,
        created: Number(t.created),
        resolved: Number(t.resolved),
      })),
      alerts: alertTrends.map((a) => ({
        date: a.date,
        received: Number(a.received),
        critical: Number(a.critical),
      })),
      resolution: daily.resolution,
      csat: daily.csat,
      period,
      ...(hourly
        ? {
            hourly: {
              tickets: hourly.map((h) => ({
                hour: h.hour,
                created: Number(h.created),
                resolved: Number(h.resolved),
              })),
            },
          }
        : {}),
    },
  })
})

// ========== 报表生成 ==========

const reportTypeSchema = z.enum(['daily', 'weekly', 'monthly'])

/**
 * GET /api/dashboard/reports/:type - 即时报表（JSON 或 CSV）
 *
 * 指标口径**不在这里实现** —— 全部来自 services/report-metrics.ts，与定时报告、
 * 邮件附件走同一份代码。两处各算一份迟早对不上，而这种不一致最难查。
 */
dashboardRoutes.get('/reports/:type', async (c) => {
  const tenantId = c.get('tenantId') as string
  const type = reportTypeSchema.parse(c.req.param('type'))
  const format = c.req.query('format') || 'json'

  const now = new Date()
  const { start, end } = periodFor(
    type.toUpperCase() as 'DAILY' | 'WEEKLY' | 'MONTHLY',
    now
  )
  const metrics = await computeReportMetrics(
    tenantId,
    start,
    end,
    await ticketScopeFor(c.get('user') as AuthUser, tenantId)
  )
  const generatedAt = now.toISOString()

  if (format === 'csv') {
    // 只记导出（文件离开系统）；页面上看 JSON 报表是普通查看，不记
    const actor = c.get('user') as AuthUser
    await auditBeforeExport({
      tenantId, userId: actor.userId, userName: actor.name,
      type: 'DATA_EXPORT', action: `导出${type}报表 CSV`,
      resourceType: 'Report', resourceName: reportFileName(type, generatedAt, 'csv'),
      ...auditRequestContext(c),
    })
    return new Response(metricsToCsv(type, metrics, generatedAt), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${reportFileName(type, generatedAt, 'csv')}"`,
      },
    })
  }

  return c.json({ success: true, data: { type, generatedAt, ...metrics } })
})
