// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 审批页数据层：列表（待我审批 / 全部）、详情、发起、决策、撤回。
 *
 * 列表走服务端分页 + 搜索 + 状态筛选（?page&limit&search&status&mine），网格只端
 * 当前页；排序留在页内（后端没有排序参数）。
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"
import { toQueryString } from "@/features/shared/server-list"
import type {
  ApprovalStatus,
  ApprovalType,
  StepStatus,
} from "../../../server/services/approval"

export type { ApprovalStatus, ApprovalType, StepStatus }

export type ApprovalView = "mine" | "all"

/** GET /api/approvals 里的一条审批步骤 */
export interface ApprovalStep {
  id: string
  stepIndex: number
  approverRole: string | null
  approverId: string | null
  approverName: string | null
  status: StepStatus
  decidedById: string | null
  decidedByName: string | null
  comment: string | null
  decidedAt: string | null
}

/** GET /api/approvals 的一行（带步骤） */
export interface Approval {
  id: string
  type: ApprovalType
  status: ApprovalStatus
  title: string
  reason: string | null
  resourceType: string
  resourceId: string
  requestedById: string
  requestedByName: string
  currentStep: number
  decidedAt: string | null
  createdAt: string
  updatedAt: string
  steps: ApprovalStep[]
}

export interface ApprovalListParams {
  view: ApprovalView
  page?: number
  limit?: number
  search?: string
  status?: ApprovalStatus[]
  sortBy?: string
  sortOrder?: "asc" | "desc"
}

/** 路由 loader 与网格第一次渲染都用它，两边参数逐字一致预取才命中 */
export const DEFAULT_LIST_PARAMS = { page: 1, limit: 10 } as const

export const approvalKeys = {
  list: (params: ApprovalListParams) => ["approvals", params] as const,
  detail: (id: string) => ["approval", id] as const,
}

async function get<T>(path: string): Promise<T> {
  const { ok, data, raw } = await apiJson<T>(path)
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || `GET ${path} 失败`)
  }
  return data
}

async function mutate<T>(path: string, body?: unknown): Promise<T | null> {
  const res = await apiFetch(path, {
    method: "POST",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  const parsed = text ? JSON.parse(text) : null
  if (!res.ok) {
    throw new Error(parsed?.error?.message || parsed?.message || `POST ${path} 失败`)
  }
  return (parsed?.data ?? null) as T | null
}

export interface ApprovalListResult {
  /** 当前页 */
  items: Approval[]
  total: number
  totalPages: number
  /** 按状态的总数（只算搜索等其它条件，不算状态筛选本身）；mine 视图全是 PENDING，后端不回 */
  statusCounts: Record<string, number>
}

/** mine 走后端 listMyPending：只回「轮到我这一步」的，前面没走完的不进待办 */
export function fetchApprovals(params: ApprovalListParams): Promise<ApprovalListResult> {
  const { view, ...rest } = params
  const qs = toQueryString({ ...rest, mine: view === "mine" })
  return get<Partial<ApprovalListResult>>(`/api/approvals${qs}`).then((d) => ({
    items: d.items ?? [],
    total: d.total ?? 0,
    totalPages: d.totalPages ?? 1,
    statusCounts: d.statusCounts ?? {},
  }))
}

export function useApprovals(params: ApprovalListParams, initialData?: ApprovalListResult) {
  return useQuery({
    queryKey: approvalKeys.list(params),
    queryFn: () => fetchApprovals(params),
    initialData,
    // 翻页 / 改筛选时先端着上一页，不闪骨架屏
    placeholderData: keepPreviousData,
  })
}

export function fetchApproval(id: string): Promise<Approval> {
  return get<Approval>(`/api/approvals/${id}`)
}

export interface StepInput {
  approverRole?: string | null
  approverId?: string | null
  approverName?: string | null
}

export interface CreateApprovalInput {
  type: ApprovalType
  title: string
  reason?: string
  resourceType: string
  resourceId: string
  steps: StepInput[]
}

function useInvalidateApprovals() {
  const queryClient = useQueryClient()
  return () => {
    queryClient.invalidateQueries({ queryKey: ["approvals"] })
    queryClient.invalidateQueries({ queryKey: ["approval"] })
    // 工单详情的「关单审批」卡片也读这条审批，发起 / 决策后要跟着变
    queryClient.invalidateQueries({ queryKey: ["ticket-close-approval"] })
  }
}

export function useCreateApproval() {
  const invalidate = useInvalidateApprovals()
  return useMutation({
    mutationFn: (input: CreateApprovalInput) =>
      mutate<Approval>("/api/approvals", input),
    onSettled: invalidate,
  })
}

export function useDecideApproval() {
  const invalidate = useInvalidateApprovals()
  return useMutation({
    mutationFn: ({
      id,
      stepIndex,
      decision,
      comment,
    }: {
      id: string
      stepIndex: number
      decision: "APPROVED" | "REJECTED"
      comment?: string
    }) =>
      mutate<Approval>(`/api/approvals/${id}/steps/${stepIndex}/decide`, {
        decision,
        comment: comment || undefined,
      }),
    onSettled: invalidate,
  })
}

export function useCancelApproval() {
  const invalidate = useInvalidateApprovals()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`/api/approvals/${id}/cancel`),
    onSettled: invalidate,
  })
}

/**
 * 与后端 checkDecidable 同一套判断：轮到这一步 + 我是审批人 + 不是我自己发起的。
 * 这里只决定按钮显不显示，真门禁在后端，前端算错顶多是白点一次。
 */
export function canDecide(
  approval: Approval,
  me: { userId: string; role: string } | null | undefined
): boolean {
  if (!me || approval.status !== "PENDING") return false
  const step = approval.steps.find((s) => s.stepIndex === approval.currentStep)
  if (!step || step.status !== "PENDING") return false
  if (approval.requestedById === me.userId) return false
  return step.approverId ? step.approverId === me.userId : step.approverRole === me.role
}

export function canCancel(
  approval: Approval,
  me: { userId: string } | null | undefined
): boolean {
  return Boolean(me) && approval.status === "PENDING" && approval.requestedById === me!.userId
}
