// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 报表页概览数据层。
 *
 * 三块数据都是别处已有的接口，这里不再造端点：
 *   - 指标卡：GET /api/dashboard/reports/monthly，口径与定时报告、邮件附件同一份
 *     services/report-metrics.ts，所以卡上的数字和月报 CSV 里的一定一致
 *   - 趋势：复用仪表盘的 fetchDashboardTrends，不再写一份
 *   - 记分卡：复用团队页的 fetchWorkload。why 不用 fetchUsers：GET /api/users 列表
 *     不返回 avgResolutionTimeMinutes，只有 /users/workload 一次把处理数、达标率、
 *     平均解决时长全给了
 */
import { useQuery } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"
import {
  dashboardKeys,
  fetchDashboardTrends,
  type DashboardTrends,
} from "@/features/dashboard/api"
import { fetchWorkload, teamKeys, type WorkloadSummary } from "@/features/team/api"
import { downloadCsv } from "@/features/shared/download-csv"

export type ReportType = "daily" | "weekly" | "monthly"

/** server/services/report-metrics.ts 的 ReportMetrics 加路由补的 type / generatedAt */
export interface ReportMetrics {
  type: ReportType
  generatedAt: string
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
  worklog: {
    totalMinutes: number
    byUser: Array<{ userId: string; userName: string; minutes: number }>
  }
  csat: {
    sent: number
    responded: number
    responseRate: number
    avgScore: number
    distribution: Record<string, number>
  }
}

export const TREND_DAYS = 30

export const reportKeys = {
  metrics: (type: ReportType) => ["reports", "metrics", type] as const,
}

async function get<T>(path: string): Promise<T> {
  const { ok, data, raw } = await apiJson<T>(path)
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || `GET ${path} 失败`)
  }
  return data
}

export function fetchReportMetrics(type: ReportType): Promise<ReportMetrics> {
  return get<ReportMetrics>(`/api/dashboard/reports/${type}`)
}

export function useReportMetrics(type: ReportType, initialData?: ReportMetrics) {
  return useQuery({
    queryKey: reportKeys.metrics(type),
    queryFn: () => fetchReportMetrics(type),
    initialData,
  })
}

/** 路由 loader 一次取齐概览视图的三份数据，键与组件里的 useQuery 逐字一致 */
export interface ReportsOverviewData {
  monthly: ReportMetrics
  trends: DashboardTrends
  workload: WorkloadSummary
}

export async function fetchReportsOverview(): Promise<ReportsOverviewData> {
  const [monthly, trends, workload] = await Promise.all([
    fetchReportMetrics("monthly"),
    fetchDashboardTrends(TREND_DAYS),
    fetchWorkload(),
  ])
  return { monthly, trends, workload }
}

export function useReportTrends(initialData?: DashboardTrends) {
  return useQuery({
    queryKey: dashboardKeys.trends(TREND_DAYS),
    queryFn: () => fetchDashboardTrends(TREND_DAYS),
    initialData,
  })
}

export function useReportWorkload(initialData?: WorkloadSummary) {
  return useQuery({
    queryKey: teamKeys.workload,
    queryFn: fetchWorkload,
    initialData,
  })
}

/**
 * 下载后端生成的报表 CSV。走 apiFetch 而不是裸 `<a href>`：401 时能顺手刷新会话，
 * 文件名取服务端 Content-Disposition 给的，前端不自己拼一份日期。
 */
export async function downloadReportCsv(type: ReportType): Promise<string> {
  const res = await apiFetch(`/api/dashboard/reports/${type}?format=csv`)
  if (!res.ok) throw new Error(`GET reports/${type} CSV 失败 (${res.status})`)
  const disposition = res.headers.get("content-disposition") ?? ""
  const filename =
    disposition.match(/filename="([^"]+)"/)?.[1] ?? `report-${type}.csv`
  downloadCsv(filename, await res.text())
  return filename
}
