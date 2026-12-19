// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 告警数据层。页面只跟这里打交道，不直接写 fetch。
 *
 * 状态机不在这里重写一份，直接引后端那个纯函数模块（server/services/alert-status.ts），
 * 理由与工单侧（features/tickets/api.ts）完全一致：状态流转规则只能有一处真源。
 * 前端复制一张转移表的下场是后端改了规则、前端还按旧表放行，用户点了才被 400 打回来。
 * 那个模块零依赖、纯 TypeScript，打包进前端没有副作用。改它的人请保持零依赖。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"
import {
  VALID_ALERT_TRANSITIONS,
  type AlertStatusValue,
} from "../../../server/services/alert-status"

export { VALID_ALERT_TRANSITIONS, type AlertStatusValue }
export {
  ALERT_RECOVERY_RESOLVER,
  canTransitionAlert,
  isAlertStatus,
} from "../../../server/services/alert-status"

export type AlertStatus = AlertStatusValue

/**
 * 已建单的告警该去哪张工单。
 *
 * 详情页是 /tickets/:ticketId。只拿编号跳到工单列表，分析师还得再搜一次，
 * 而且列表默认筛选对不上这张单。没有 ticketId 时不给链接，避免打开一张无关的表。
 */
export function alertTicketRoute(alert: Pick<Alert, "ticketId">): {
  to: "/tickets/$ticketId"
  ticketId: string
} | null {
  if (!alert.ticketId) return null
  return { to: "/tickets/$ticketId", ticketId: alert.ticketId }
}

/** 状态的展示顺序即转移表的声明顺序（NEW → ... → FALSE_POSITIVE），跟后端枚举同序 */
export const ALERT_STATUSES = Object.keys(
  VALID_ALERT_TRANSITIONS
) as AlertStatus[]

export const ALERT_SEVERITIES = [
  "CRITICAL",
  "HIGH",
  "MEDIUM",
  "LOW",
  "INFO",
] as const
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number]

export const ALERT_SOURCE_PLATFORMS = [
  "SPLUNK",
  "ELK",
  "CURATOR",
  "WAZUH",
  "OTHER",
] as const
export type AlertSourcePlatform = (typeof ALERT_SOURCE_PLATFORMS)[number]

/**
 * 列表与详情返回的是同一行 Alert（后端详情没有额外 include）。
 *
 * 可空字段一律标 `| null`：这些列在 Prisma 里就是可选的，界面渲染前必须兜底，
 * 不是「理论上可能为空」而是种子数据里就有空的。
 */
export interface Alert {
  id: string
  tenantId: string
  alertId: string
  externalAlertId: string
  sourcePlatform: AlertSourcePlatform
  title: string
  description: string | null
  severity: AlertSeverity
  status: AlertStatus
  fingerprint: string
  occurrenceCount: number
  firstOccurrence: string | null
  lastOccurrence: string | null
  ticketId: string | null
  ticketNumber: string | null
  sourceIps: string[]
  destIps: string[]
  usernames: string[]
  hostnames: string[]
  ruleName: string | null
  ruleId: string | null
  mitreTactics: string[]
  mitreTechniques: string[]
  tags: string[]
  category: string | null
  subcategory: string | null
  acknowledgedAt: string | null
  acknowledgedBy: string | null
  resolvedAt: string | null
  resolvedBy: string | null
  resolution: string | null
  alertTime: string
  receivedAt: string | null
  /** 不为空 = 入库了但没建单（维护窗口 / 静默 / 低于建单阈值），见 server/services/alert-policy.ts */
  suppressReason?: AlertSuppressReason | null
  suppressRuleId?: string | null
  suppressRuleName?: string | null
  suppressedAt?: string | null
  createdAt: string
  updatedAt: string
}

export const ALERT_SUPPRESS_REASONS = [
  "MAINTENANCE",
  "SILENCE",
  "SEVERITY_THRESHOLD",
  "COUNT_THRESHOLD",
] as const
export type AlertSuppressReason = (typeof ALERT_SUPPRESS_REASONS)[number]

export interface AlertListResult {
  items: Alert[]
  total: number
  page: number
  limit: number
  totalPages: number
}

export interface AlertListParams {
  page?: number
  limit?: number
  status?: string
  severity?: string
  sourcePlatform?: string
  category?: string
  search?: string
  /** "true" 只看被压制的、"false" 只看没被压制的；suppressReason 逗号分隔、优先 */
  suppressed?: "true" | "false"
  suppressReason?: string
  sortBy?: string
  sortOrder?: "asc" | "desc"
}

export function alertSearchParams(params: AlertListParams): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue
    query.set(key, String(value))
  }
  return query.toString()
}

export const alertKeys = {
  all: ["alerts"] as const,
  list: (params: AlertListParams) => ["alerts", "list", params] as const,
  detail: (id: string) => ["alert", id] as const,
}

async function get<T>(path: string): Promise<T> {
  const { ok, data, raw } = await apiJson<T>(path)
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || `GET ${path} 失败`)
  }
  return data
}

/** 表格的默认查询参数。必须跟 AlertTable 的初始 state 逐字对上，
 *  否则 loader 预取的那一页跟组件第一次要的那一页 queryKey 不同，白取一次 */
export function tableQueryParams(scope?: string): AlertListParams {
  return {
    page: 1,
    limit: 25,
    category: scope,
    sortBy: "alertTime",
    sortOrder: "desc",
  }
}

/** 给路由 loader 用的裸函数版本。SSR 期间没有 React，用不了 hook */
export function fetchAlertList(
  params: AlertListParams
): Promise<AlertListResult> {
  return get<AlertListResult>(`/api/alerts?${alertSearchParams(params)}`)
}

export function useAlerts(
  params: AlertListParams,
  initialData?: AlertListResult
) {
  return useQuery({
    queryKey: alertKeys.list(params),
    queryFn: () => fetchAlertList(params),
    initialData,
  })
}

export function useAlert(id: string | null) {
  return useQuery({
    queryKey: alertKeys.detail(id ?? ""),
    queryFn: () => get<Alert>(`/api/alerts/${id}`),
    enabled: Boolean(id),
  })
}

async function mutate<T>(
  path: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: unknown
): Promise<T | null> {
  // apiJson 已经把非 JSON 错误体（代理 502 的 HTML、网关超时页）吞成 raw=null，
  // 这里别再自己 JSON.parse，否则 toast 里就是一句 SyntaxError
  const { ok, data, raw: parsed } = await apiJson<T>(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!ok) {
    // 后端的业务错误都带 error.message，比 HTTP 状态码可读得多：
    // 非法状态流转是 400、并发改写是 409、角色不够是 403，三种都要原样端给用户
    throw new Error(
      parsed?.error?.message || parsed?.message || `${method} ${path} 失败`
    )
  }
  return data
}

export function useUpdateAlert() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      id,
      ...patch
    }: {
      id: string
      status?: AlertStatus
      resolution?: string
    }) => mutate<Alert>(`/api/alerts/${id}`, "PATCH", patch),
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({ queryKey: alertKeys.all })
      queryClient.invalidateQueries({
        queryKey: alertKeys.detail(variables.id),
      })
    },
  })
}

export interface AlertBulkResult {
  updated: number
  requested: number
  skipped?: number
}

export function useBulkUpdateAlerts() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ ids, status }: { ids: string[]; status: AlertStatus }) =>
      mutate<AlertBulkResult>("/api/alerts/bulk", "POST", { ids, status }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: alertKeys.all })
    },
  })
}

export function useDeleteAlert() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`/api/alerts/${id}`, "DELETE"),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: alertKeys.all })
    },
  })
}
