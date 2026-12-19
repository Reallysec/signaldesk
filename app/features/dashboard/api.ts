// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 仪表盘数据层。
 *
 * 后端只有两个端点：/api/dashboard/stats 给当下的存量，/api/dashboard/trends
 * 给按天的流量。模板那四张 KPI 卡原本还带同比徽章，那是假数据里写死的百分比；
 * 现在的对比数来自 trends 的 period：当前周期与上一周期等长、截到同一时刻，
 * 由后端按服务器时区算好。上一周期为 0 算不出百分比时不显示徽章，不编一个数字上去。
 */
import { useQuery } from "@tanstack/react-query"

import { apiJson } from "@/lib/api"
import { DISPLAY_TIMEZONE } from "@/features/shared/date-time"

export interface DashboardStats {
  tickets: {
    total: number
    open: number
    breached: number
    byStatus: Record<string, number>
  }
  alerts: {
    total: number
    unprocessed: number
    bySeverity: Record<string, number>
  }
  recentTickets: RecentTicket[]
}

export interface RecentTicket {
  id: string
  ticketNumber: string
  title: string
  status: string
  priority: string
  category: string | null
  createdAt: string
  slaStatus: { breached?: boolean } | null
  assignee?: { id: string; name: string; avatar: string | null } | null
}

export interface DashboardTrends {
  tickets: { date: string; created: number; resolved: number }[]
  alerts: { date: string; received: number; critical: number }[]
  /** 报表页处理时长卡：按结案日的当天结案数与平均处理时长（分钟）。旧后端没有，可选 */
  resolution?: { date: string; resolved: number; avgMinutes: number }[]
  /** 报表页 CSAT 卡：按回复日的当天回收数与平均分 */
  csat?: { date: string; responded: number; avgScore: number }[]
  /** 当前周期 vs 上一周期（等长、截到同一时刻）。旧后端没有，可选 */
  period?: DashboardPeriod
  /** 只在 days=1 时返回：今天按本地小时的新建/解决，hour 形如 2026-11-16T09 */
  hourly?: { tickets: { hour: string; created: number; resolved: number }[] }
}

export interface PeriodCounts {
  ticketsCreated: number
  alertsReceived: number
  criticalAlerts: number
}

export interface DashboardPeriod {
  days: number
  timezone: string
  /** 服务器时区下的今天 YYYY-MM-DD */
  today: string
  /** 服务器时区下的当前小时 0..23 */
  hour: number
  current: PeriodCounts & { start: string; end: string }
  previous: PeriodCounts & { start: string; end: string }
}

/**
 * 仪表盘的时间范围。只管流量（趋势图、KPI 卡里的「新建 / 接入」与对比徽章），
 * 存量（未处置、SLA 违约、未处置告警）永远是当前值。
 * 30 天是默认，对应 URL 里没有 ?range=，地址保持干净。
 */
export const DASHBOARD_RANGES = ["today", "7d", "30d", "90d"] as const
export type DashboardRange = (typeof DASHBOARD_RANGES)[number]
export const DEFAULT_DASHBOARD_RANGE = "30d" satisfies DashboardRange

export const RANGE_DAYS: Record<DashboardRange, number> = {
  today: 1,
  "7d": 7,
  "30d": 30,
  "90d": 90,
}

/** URL 里的 ?range= 是不可信输入，认不出的一律回默认 */
export function parseDashboardRange(value: unknown): DashboardRange {
  return typeof value === "string" &&
    (DASHBOARD_RANGES as readonly string[]).includes(value)
    ? (value as DashboardRange)
    : DEFAULT_DASHBOARD_RANGE
}

export const dashboardKeys = {
  all: ["dashboard"] as const,
  stats: () => ["dashboard", "stats"] as const,
  trends: (days: number) => ["dashboard", "trends", days] as const,
}

async function get<T>(path: string): Promise<T> {
  const { ok, data, raw } = await apiJson<T>(path)
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || `GET ${path} 失败`)
  }
  return data
}

/** 路由 loader 用的裸函数版本，SSR 期间没有 React */
export function fetchDashboardStats(): Promise<DashboardStats> {
  return get<DashboardStats>("/api/dashboard/stats")
}

export function fetchDashboardTrends(days = 30): Promise<DashboardTrends> {
  return get<DashboardTrends>(`/api/dashboard/trends?days=${days}`)
}

export function useDashboardStats(initialData?: DashboardStats) {
  return useQuery({
    queryKey: dashboardKeys.stats(),
    queryFn: fetchDashboardStats,
    initialData,
  })
}

export function useDashboardTrends(days = 30, initialData?: DashboardTrends) {
  return useQuery({
    queryKey: dashboardKeys.trends(days),
    queryFn: () => fetchDashboardTrends(days),
    initialData,
  })
}

/**
 * 把稀疏的按天序列补成连续的每一天。
 *
 * 后端那两条趋势是 GROUP BY DATE(...) 出来的，某一天一条都没有时整行不存在。
 * 直接画的话折线会把没有数据的那几天跨过去，看上去是「那几天平稳」，实际是
 * 「那几天没有工单」，方向完全相反。缺的日子补零，图上就是实实在在的零。
 *
 * 日期键按服务器时区：后端日桶按 serverTimezone() 切，「今天」优先用后端回的
 * period.today，没有时才按 DISPLAY_TIMEZONE（与后端同一个默认值）自己算。
 * 不用浏览器本地时区，也不用 toISOString 的 UTC：东八区早上 8 点前两者都还在昨天。
 */
export function fillDays<T extends { date: string }>(
  series: T[],
  days: number,
  zero: Omit<T, "date">,
  today: string = localDate(new Date())
): T[] {
  const byDay = new Map<string, T>()
  for (const point of series) {
    // 后端回的是 YYYY-MM-DD；旧数据可能是完整 ISO 时间，截前 10 位两种都对
    byDay.set(String(point.date).slice(0, 10), point)
  }

  const out: T[] = []
  // 在 UTC 午夜上做日期加减，只为数日子，不碰时区与夏令时
  const anchor = new Date(`${today}T00:00:00Z`)
  for (let offset = days - 1; offset >= 0; offset--) {
    const day = new Date(anchor)
    day.setUTCDate(day.getUTCDate() - offset)
    const key = day.toISOString().slice(0, 10)
    out.push(byDay.get(key) ?? ({ ...zero, date: key } as T))
  }
  return out
}

/** 某一时刻在 DISPLAY_TIMEZONE 下的日期 YYYY-MM-DD */
export function localDate(at: Date): string {
  // en-CA 的日期格式恰好是 YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: DISPLAY_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at)
}

/**
 * 把「今天」的小时序列补成 00..23 共 24 个桶。
 *
 * 已经过去的小时缺数补零；还没到的小时给 null，折线画到当前小时为止，
 * 横轴仍是完整的一天，不会让人把「还没到」读成「这几个小时是零」。
 */
export function fillHours(
  series: { hour: string; created: number; resolved: number }[],
  today: string,
  currentHour: number
): { hour: number; created: number | null; resolved: number | null }[] {
  const byHour = new Map(series.map((p) => [p.hour, p]))
  return Array.from({ length: 24 }, (_, hour) => {
    if (hour > currentHour) return { hour, created: null, resolved: null }
    const point = byHour.get(`${today}T${String(hour).padStart(2, "0")}`)
    return {
      hour,
      created: point?.created ?? 0,
      resolved: point?.resolved ?? 0,
    }
  })
}

/**
 * 当前周期相对上一周期的变化百分比。
 *
 * 两段由后端截好（等长、截到同一时刻），这里只做除法。上一周期为 0 时返回 null：
 * 从 0 涨到 5 没有一个诚实的百分比，调用方据此不显示徽章。
 */
export function percentChange(current: number, previous: number): number | null {
  if (previous === 0) return null
  return ((current - previous) / previous) * 100
}
