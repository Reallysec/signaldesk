// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * SOC 运营指标数据层：GET /api/soc/metrics（JSON / CSV）。
 * 口径在 server/services/soc/metrics/service.ts，这里只搬数据。
 */
import { useQuery } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"
import { downloadCsv } from "@/features/shared/download-csv"

export interface SocAlertGroup {
  key: string
  total: number
  withTicket: number
  falsePositive: number
}

export interface SocMetrics {
  generatedAt: string
  period: { start: string; end: string }
  tickets: {
    created: number
    createdFromAlerts: number
    closed: number
    mttaMinutes: number | null
    mttaMedianMinutes: number | null
    mttaSamples: number
    mttrMinutes: number | null
    mttrMedianMinutes: number | null
    byClosureCode: Record<string, number>
    falsePositiveRate: number | null
  }
  alerts: {
    total: number
    occurrences: number
    withTicket: number
    ticketRate: number | null
    bySource: SocAlertGroup[]
    byRule: SocAlertGroup[]
  }
  ai: {
    judged: number
    agree: number
    disagree: number
    undetermined: number
    notComparable: number
    agreementRate: number | null
    matrix: Record<string, Record<string, number>>
    reviews: {
      total: number
      correct: number
      partial: number
      wrong: number
      correctRate: number | null
    }
  }
  actions: {
    total: number
    byStatus: Record<string, number>
    shadow: number
    rejected: number
    expired: number
    executed: number
    executedWithTtl: number
    rolledBack: number
    rolledBackEarly: number
    manualRevoked: number
    misblockRate: number | null
  }
}

/** 页面上可选的时间窗（天） */
export const SOC_METRICS_RANGES = [7, 30, 90] as const
export type SocMetricsRange = (typeof SOC_METRICS_RANGES)[number]
export const DEFAULT_SOC_RANGE: SocMetricsRange = 30

function rangeQuery(days: SocMetricsRange, now = new Date()): string {
  const from = new Date(now.getTime() - days * 24 * 60 * 60 * 1000)
  return new URLSearchParams({ from: from.toISOString(), to: now.toISOString() }).toString()
}

export const socMetricsKeys = {
  range: (days: SocMetricsRange) => ["reports", "soc-metrics", days] as const,
}

export async function fetchSocMetrics(days: SocMetricsRange): Promise<SocMetrics> {
  const { ok, data, raw } = await apiJson<SocMetrics>(`/api/soc/metrics?${rangeQuery(days)}`)
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || "GET /api/soc/metrics 失败")
  }
  return data
}

export function useSocMetrics(days: SocMetricsRange, initialData?: SocMetrics) {
  return useQuery({
    queryKey: socMetricsKeys.range(days),
    queryFn: () => fetchSocMetrics(days),
    // loader 只预取默认窗口；切到别的窗口不能拿默认窗口的数据冒充
    initialData: days === DEFAULT_SOC_RANGE ? initialData : undefined,
  })
}

/** 下载后端生成的 CSV（文本格已在服务端过 csvCell 防公式注入） */
export async function downloadSocMetricsCsv(days: SocMetricsRange): Promise<string> {
  const res = await apiFetch(`/api/soc/metrics?${rangeQuery(days)}&format=csv`)
  if (!res.ok) throw new Error(`GET soc-metrics CSV 失败 (${res.status})`)
  const disposition = res.headers.get("content-disposition") ?? ""
  const filename = disposition.match(/filename="([^"]+)"/)?.[1] ?? "soc-metrics.csv"
  // 后端带了 BOM，downloadCsv 也会加：先剥掉一个，保证文件里只有一个
  downloadCsv(filename, (await res.text()).replace(/^\uFEFF/, ""))
  return filename
}
