// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 问题与变更（ITIL Problem / Change）数据层。页面只跟这里打交道。
 *
 * 枚举直接引后端唯一真源 server/domain/enums（零依赖）。状态机的合法流转表在
 * server/services/itsm.ts，但那个模块 import 了 prisma，前端 bundle 不动，只能
 * 把两张表抄一份过来。ponytail: 表很小，改后端表时同步改这里；后端仍是最终裁判，
 * 这里只用来决定下拉框列什么、拖拽前先拦一道。
 *
 * 写法照 features/tickets/api.ts 与 features/team/api.ts（403 门禁降级）。
 */
import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"
import { toQueryString } from "@/features/shared/server-list"
import {
  CHANGE_RISKS,
  CHANGE_STATUSES,
  CHANGE_TYPES,
  PROBLEM_STATUSES,
  type ChangeStatus,
  type ChangeType,
  type ProblemStatus,
} from "../../../server/domain/enums"
import { fetchTicketDetail, type TicketPriority, type TicketStatus } from "@/features/tickets/api"

export {
  CHANGE_RISKS,
  CHANGE_STATUSES,
  CHANGE_TYPES,
  PROBLEM_STATUSES,
  type ChangeStatus,
  type ChangeType,
  type ProblemStatus,
}
export type ChangeRisk = (typeof CHANGE_RISKS)[number]

export type ItsmKind = "problems" | "changes"

/** 同 server/routes/itsm.ts 的 WRITE_ROLES：写操作要 L3 及以上 */
export const ITSM_WRITE_ROLES = ["L3_EXPERT", "SOC_MANAGER", "OPS_ADMIN"] as const

export function canWriteItsm(role?: string | null): boolean {
  return !!role && (ITSM_WRITE_ROLES as readonly string[]).includes(role)
}

// ── 状态机（抄自 server/services/itsm.ts，见文件头） ──

export const PROBLEM_TRANSITIONS: Record<ProblemStatus, ProblemStatus[]> = {
  NEW: ["INVESTIGATING", "CLOSED"],
  INVESTIGATING: ["KNOWN_ERROR", "RESOLVED", "CLOSED"],
  KNOWN_ERROR: ["INVESTIGATING", "RESOLVED", "CLOSED"],
  RESOLVED: ["CLOSED", "INVESTIGATING"],
  CLOSED: [],
}

export const CHANGE_TRANSITIONS: Record<ChangeStatus, ChangeStatus[]> = {
  DRAFT: ["PENDING_APPROVAL", "CANCELLED"],
  PENDING_APPROVAL: ["APPROVED", "DRAFT", "CANCELLED"],
  APPROVED: ["SCHEDULED", "IN_PROGRESS", "CANCELLED"],
  SCHEDULED: ["IN_PROGRESS", "CANCELLED"],
  IN_PROGRESS: ["COMPLETED", "FAILED"],
  FAILED: ["ROLLED_BACK", "IN_PROGRESS"],
  ROLLED_BACK: [],
  COMPLETED: [],
  CANCELLED: [],
}

export const CHANGE_TERMINAL: readonly ChangeStatus[] = [
  "COMPLETED", "FAILED", "ROLLED_BACK", "CANCELLED",
]

export function nextStatuses(kind: ItsmKind, from: string): string[] {
  return kind === "problems"
    ? (PROBLEM_TRANSITIONS[from as ProblemStatus] ?? [])
    : (CHANGE_TRANSITIONS[from as ChangeStatus] ?? [])
}

export function canTransitionItsm(kind: ItsmKind, from: string, to: string): boolean {
  return nextStatuses(kind, from).includes(to)
}

// ── 类型 ──

export interface Problem {
  id: string
  tenantId: string
  problemNumber: string
  title: string
  description: string
  status: ProblemStatus
  priority: TicketPriority
  rootCause: string | null
  workaround: string | null
  assigneeId: string | null
  assigneeName: string | null
  ticketIds: string[]
  assetIds: string[]
  createdById: string | null
  createdByName: string | null
  resolvedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface ProblemTicketRef {
  id: string
  ticketNumber: string
  title: string
  status: TicketStatus
}

export interface ProblemDetail extends Problem {
  changes: { id: string; changeNumber: string; title: string; status: ChangeStatus }[]
  tickets: ProblemTicketRef[]
}

export interface Change {
  id: string
  tenantId: string
  changeNumber: string
  title: string
  description: string
  type: ChangeType
  status: ChangeStatus
  risk: ChangeRisk
  implementationPlan: string | null
  rollbackPlan: string | null
  plannedStart: string | null
  plannedEnd: string | null
  actualStart: string | null
  actualEnd: string | null
  approvalId: string | null
  problemId: string | null
  ticketIds: string[]
  assetIds: string[]
  assigneeId: string | null
  assigneeName: string | null
  createdById: string | null
  createdByName: string | null
  outcome: string | null
  createdAt: string
  updatedAt: string
}

export interface ChangeDetail extends Change {
  problem: { id: string; problemNumber: string; title: string; status: ProblemStatus } | null
  /** 现查 Approval 的状态；没关联审批就是 null */
  approvalStatus: string | null
}

export type ItsmItem = Problem | Change

export function isChange(item: ItsmItem): item is Change {
  return "changeNumber" in item
}

export function isProblem(item: ItsmItem): item is Problem {
  return !isChange(item)
}

export function itemNumber(item: ItsmItem): string {
  return isChange(item) ? item.changeNumber : item.problemNumber
}

/**
 * 列表接口不门禁角色，但报单人（CUSTOMER_USER）被全局 reporter-guard 挡在外面，
 * 会得到 403；吞成 forbidden 让页面显示一句说明而不是打崩。
 */
export interface ItsmListResult<T extends ItsmItem = ItsmItem> {
  items: T[] | null
  total: number
  totalPages: number
  forbidden: string | null
}

/** 同 server/routes/itsm.ts 的 listQuerySchema：?page&limit&status&search */
export interface ItsmListParams {
  page?: number
  limit?: number
  search?: string
  status?: string
  sortBy?: string
  sortOrder?: "asc" | "desc"
}

// 看板一次取完，跟工单看板同一个上限（server/lib/pagination MAX_LIMIT）
export const ITSM_LIMIT = 200
export const BOARD_PARAMS: ItsmListParams = { limit: ITSM_LIMIT }
/** 表格视图第一页；路由 loader 与组件第一次 useQuery 都用它，逐字一致预取才命中 */
export const DEFAULT_TABLE_PARAMS: ItsmListParams = { page: 1, limit: 10 }

export const itsmKeys = {
  all: ["itsm"] as const,
  lists: (kind: ItsmKind) => ["itsm", kind, "list"] as const,
  list: (kind: ItsmKind, params: ItsmListParams) => ["itsm", kind, "list", params] as const,
  detail: (kind: ItsmKind, id: string) => ["itsm", kind, "detail", id] as const,
}

async function get<T>(path: string): Promise<T> {
  const { ok, data, raw } = await apiJson<T>(path)
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || `GET ${path} 失败`)
  }
  return data
}

async function mutate<T>(
  path: string,
  method: "POST" | "PATCH",
  body?: unknown
): Promise<T | null> {
  const res = await apiFetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  const parsed = text ? JSON.parse(text) : null
  if (!res.ok) {
    throw new Error(parsed?.error?.message || parsed?.message || `${method} ${path} 失败`)
  }
  return (parsed?.data ?? null) as T | null
}

// ── 列表 ──

export async function fetchItsmList<T extends ItsmItem = ItsmItem>(
  kind: ItsmKind,
  params: ItsmListParams
): Promise<ItsmListResult<T>> {
  const { ok, status, data, raw } = await apiJson<{ items: T[]; total: number; totalPages: number }>(
    `/api/itsm/${kind}${toQueryString(params)}`
  )
  if (status === 402 || status === 403) {
    return { items: null, total: 0, totalPages: 0, forbidden: raw?.error?.message || raw?.message || String(status) }
  }
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || `GET /api/itsm/${kind} 失败`)
  }
  return { items: data.items, total: data.total, totalPages: data.totalPages ?? 1, forbidden: null }
}

export function useItsmList<T extends ItsmItem = ItsmItem>(
  kind: ItsmKind,
  params: ItsmListParams,
  initialData?: ItsmListResult<T>
) {
  return useQuery({
    queryKey: itsmKeys.list(kind, params),
    queryFn: () => fetchItsmList<T>(kind, params),
    initialData,
    // 翻页 / 改筛选时先端着上一页，不闪骨架屏
    placeholderData: keepPreviousData,
  })
}

// ── 详情 ──

export type ItsmDetail = ProblemDetail | ChangeDetail

export function useItsmDetail(kind: ItsmKind, id: string | null) {
  return useQuery({
    queryKey: itsmKeys.detail(kind, id ?? ""),
    queryFn: () => get<ItsmDetail>(`/api/itsm/${kind}/${id}`),
    enabled: Boolean(id),
  })
}

/**
 * 变更详情只带 ticketIds（问题详情带 tickets 摘要），要显示单号得逐个取。
 * ponytail: 关联工单通常个位数，逐个 GET 够用；上百再让后端加聚合。
 */
export function useTicketRefs(ids: string[]) {
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: ["ticket", id] as const,
      queryFn: () => fetchTicketDetail(id),
      staleTime: 60_000,
    })),
    combine: (results) => ({
      refs: results.flatMap((r) => (r.data ? [r.data] : [])),
      isLoading: results.some((r) => r.isLoading),
    }),
  })
}

// ── 写 ──

export interface ProblemInput {
  title: string
  description: string
  priority: TicketPriority
  rootCause?: string | null
  workaround?: string | null
  ticketIds?: string[]
}

export interface ChangeInput {
  title: string
  description: string
  type: ChangeType
  risk: ChangeRisk
  implementationPlan?: string | null
  rollbackPlan?: string | null
  plannedStart?: string | null
  plannedEnd?: string | null
  outcome?: string | null
  ticketIds?: string[]
}

export type ItsmInput = ProblemInput | ChangeInput

function useInvalidate(kind: ItsmKind) {
  const queryClient = useQueryClient()
  return (id?: string) => {
    queryClient.invalidateQueries({ queryKey: itsmKeys.lists(kind) })
    if (id) queryClient.invalidateQueries({ queryKey: itsmKeys.detail(kind, id) })
  }
}

export function useCreateItsm(kind: ItsmKind) {
  const invalidate = useInvalidate(kind)
  return useMutation({
    mutationFn: (input: ItsmInput) => mutate<ItsmItem>(`/api/itsm/${kind}`, "POST", input),
    onSettled: () => invalidate(),
  })
}

export function useUpdateItsm(kind: ItsmKind) {
  const invalidate = useInvalidate(kind)
  return useMutation({
    mutationFn: ({ id, ...patch }: { id: string } & Partial<ItsmInput>) =>
      mutate<ItsmItem>(`/api/itsm/${kind}/${id}`, "PATCH", patch),
    onSettled: (_data, _error, variables) => invalidate(variables.id),
  })
}

/** 流转：问题带 rootCause，变更带 outcome；后端各有闸门（见 server/services/itsm.ts） */
export function useTransitionItsm(kind: ItsmKind) {
  const invalidate = useInvalidate(kind)
  return useMutation({
    mutationFn: ({
      id,
      status,
      rootCause,
      outcome,
    }: {
      id: string
      status: string
      rootCause?: string
      outcome?: string
    }) =>
      mutate<ItsmItem>(`/api/itsm/${kind}/${id}/status`, "PATCH", {
        status,
        ...(kind === "problems" && rootCause !== undefined ? { rootCause } : {}),
        ...(kind === "changes" && outcome !== undefined ? { outcome } : {}),
      }),
    onSettled: (_data, _error, variables) => invalidate(variables.id),
  })
}
