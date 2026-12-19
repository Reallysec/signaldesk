// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 处置剧本数据层。写法照 features/settings/announcements/api.ts。
 *
 * 列表走服务端分页 + 搜索 + 状态筛选（?page&limit&status&search），网格只端当前页；
 * 排序留在页内（后端没有排序参数）。
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"
import { toQueryString } from "@/features/shared/server-list"

/** 同 server/routes/playbooks.ts 的 upsertSchema 与 prisma Playbook */
export type PlaybookStatus = "DRAFT" | "PUBLISHED" | "ARCHIVED"
export const PLAYBOOK_STATUSES: PlaybookStatus[] = ["DRAFT", "PUBLISHED", "ARCHIVED"]

/** 同 server/routes/playbooks.ts 的 stepSchema；旧页只用前三个字段，其余原样带回 */
export interface PlaybookStep {
  order: number
  title: string
  description?: string
  expectedDuration?: number
  isOptional?: boolean
  checklistItems?: string[]
}

export interface Playbook {
  id: string
  title: string
  description: string | null
  status: PlaybookStatus
  steps: PlaybookStep[]
  alertTypes: string[]
  ticketCategories: string[]
  tags: string[]
  /** 分钟 */
  estimatedDuration: number
  createdByName: string | null
  usageCount: number
  lastUsedAt: string | null
  version: number
  createdAt: string
  updatedAt: string
}

/** 402 / 403 降级成说明（当前后端只有 auth()，留着是为了跟其他页面同一套写法） */
export interface PlaybooksResult {
  /** 当前页 */
  items: Playbook[] | null
  total: number
  totalPages: number
  forbidden: string | null
}

export interface PlaybookListParams {
  page?: number
  limit?: number
  search?: string
  status?: PlaybookStatus | ""
  sortBy?: string
  sortOrder?: "asc" | "desc"
}

/** 路由 loader 与面板第一次渲染都用它，两边参数逐字一致预取才命中 */
export const DEFAULT_LIST_PARAMS: PlaybookListParams = { page: 1, limit: 10 }

export const playbookKeys = {
  all: ["playbooks", "list"] as const,
  list: (params: PlaybookListParams) => ["playbooks", "list", params] as const,
}

export async function fetchPlaybooks(params: PlaybookListParams = DEFAULT_LIST_PARAMS): Promise<PlaybooksResult> {
  const { ok, status, data, raw } = await apiJson<{ items: Playbook[]; total: number; totalPages: number }>(
    `/api/playbooks${toQueryString(params)}`
  )
  if (status === 402 || status === 403) {
    return { items: null, total: 0, totalPages: 0, forbidden: raw?.error?.message || raw?.message || String(status) }
  }
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || "GET /api/playbooks 失败")
  }
  return { items: data.items, total: data.total ?? 0, totalPages: data.totalPages ?? 1, forbidden: null }
}

export function usePlaybooks(params: PlaybookListParams, initialData?: PlaybooksResult) {
  return useQuery({
    queryKey: playbookKeys.list(params),
    queryFn: () => fetchPlaybooks(params),
    initialData,
    // 翻页 / 改筛选时先端着上一页，不闪骨架屏
    placeholderData: keepPreviousData,
  })
}

async function mutate<T>(
  path: string,
  method: "POST" | "PATCH" | "DELETE",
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

export interface PlaybookInput {
  title: string
  description?: string
  status: PlaybookStatus
  steps: PlaybookStep[]
  tags: string[]
  estimatedDuration: number
}

function useInvalidatePlaybooks() {
  const queryClient = useQueryClient()
  // 工单详情页的剧本卡也走 ["playbooks"] 前缀，一起刷
  return () => queryClient.invalidateQueries({ queryKey: ["playbooks"] })
}

export function useSavePlaybook() {
  const invalidate = useInvalidatePlaybooks()
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & PlaybookInput) =>
      id
        ? mutate<Playbook>(`/api/playbooks/${id}`, "PATCH", input)
        : mutate<Playbook>("/api/playbooks", "POST", input),
    onSettled: invalidate,
  })
}

/** 复制：POST 一份副本，标题加后缀、状态回到草稿，步骤与标签原样 */
export function useDuplicatePlaybook() {
  const invalidate = useInvalidatePlaybooks()
  return useMutation({
    mutationFn: ({ source, suffix }: { source: Playbook; suffix: string }) =>
      mutate<Playbook>("/api/playbooks", "POST", {
        title: `${source.title}${suffix}`,
        description: source.description ?? undefined,
        status: "DRAFT",
        steps: source.steps,
        alertTypes: source.alertTypes,
        ticketCategories: source.ticketCategories,
        tags: source.tags,
        estimatedDuration: source.estimatedDuration,
      }),
    onSettled: invalidate,
  })
}

export function useDeletePlaybook() {
  const invalidate = useInvalidatePlaybooks()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`/api/playbooks/${id}`, "DELETE"),
    onSettled: invalidate,
  })
}
