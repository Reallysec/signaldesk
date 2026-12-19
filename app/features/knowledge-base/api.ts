// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 知识库数据层。页面只跟这里打交道，不直接写 fetch。
 *
 * 列表接口不带正文（后端 select 里刻意去掉了 content，减小负载），所以卡片网格
 * 只用列表，抽屉打开时才按 id 拉一次详情。详情接口每调一次 viewCount 自增一，
 * 这决定了 useKnowledgeArticle 的 staleTime 必须够长，否则重渲染就是刷浏览量。
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiJson } from "@/lib/api"
import { toQueryString } from "@/features/shared/server-list"

export type KnowledgeStatus = "DRAFT" | "PUBLISHED" | "ARCHIVED"

/** 列表接口返回的文章，没有正文 */
export interface KnowledgeArticleSummary {
  id: string
  title: string
  summary: string | null
  status: KnowledgeStatus
  category: string
  tags: string[]
  viewCount: number
  helpfulCount: number
  notHelpfulCount: number
  /** 前端按作者隐藏改删按钮用；后端 PATCH/DELETE 同样只放作者或管理员 */
  createdById: string | null
  createdByName: string | null
  updatedByName: string | null
  updatedAt: string
  createdAt: string
}

export interface KnowledgeAttachment {
  filename: string
  originalName: string
  mimeType: string
  size: number
  uploadedAt: string
}

/** 详情接口返回的完整文章 */
export interface KnowledgeArticle extends KnowledgeArticleSummary {
  /** Markdown */
  content: string
  attachments: KnowledgeAttachment[]
  relatedAlertTypes: string[]
  relatedTicketCategories: string[]
  version: number
}

export interface KnowledgeListResult {
  items: KnowledgeArticleSummary[]
  total: number
  page: number
  limit: number
  totalPages: number
}

/** 同 server/routes/knowledge.ts 的 listQuerySchema */
export interface KnowledgeListParams {
  page?: number
  limit?: number
  search?: string
  status?: KnowledgeStatus | ""
  category?: string
  sortBy?: string
  sortOrder?: "asc" | "desc"
}

/** 表格视图：路由 loader 与表格第一次渲染都用它，两边参数逐字一致预取才命中 */
export const DEFAULT_TABLE_PARAMS: KnowledgeListParams = { page: 1, limit: 10 }

export const knowledgeKeys = {
  all: ["knowledge"] as const,
  list: () => ["knowledge", "list"] as const,
  /** 表格视图的分页结果集，前缀与 list 相同，invalidate list 时一并失效 */
  table: (params: KnowledgeListParams) => ["knowledge", "list", "table", params] as const,
  /** 分类全集，同样挂在 list 前缀下，增删改文章后一并失效 */
  categories: () => ["knowledge", "list", "categories"] as const,
  detail: (id: string) => ["knowledge", id] as const,
}

async function get<T>(path: string): Promise<T> {
  const { ok, data, raw } = await apiJson<T>(path)
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || `GET ${path} 失败`)
  }
  return data
}

async function mutate<T>(path: string, method: string, body?: unknown) {
  const { ok, data, raw } = await apiJson<T>(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!ok || data === null) {
    throw new Error(
      raw?.error?.message || raw?.message || `${method} ${path} 失败`
    )
  }
  return data
}

/**
 * 卡片视图一页拉全，前端按分类分组。
 *
 * why 不分页：卡片网格要的是「每个分类下有哪些文章」，分页拉一半就分不出完整的类
 * （同工单看板先例）。表格视图走服务端分页，见 useKnowledgeTable。
 */
export const LIST_LIMIT = 200

/** 路由 loader 用的裸函数版本，SSR 期间没有 React。不传参即卡片视图的全量 */
export function fetchKnowledgeList(
  params: KnowledgeListParams = { limit: LIST_LIMIT }
): Promise<KnowledgeListResult> {
  return get<KnowledgeListResult>(`/api/knowledge${toQueryString(params)}`)
}

export function useKnowledgeList(initialData?: KnowledgeListResult, enabled = true) {
  return useQuery({
    queryKey: knowledgeKeys.list(),
    queryFn: () => fetchKnowledgeList(),
    initialData,
    enabled,
  })
}

/** 表格视图的分类下拉与编辑抽屉候选：GET /api/knowledge/categories，不再多拉一次全量列表 */
export function useKnowledgeCategories(enabled = true) {
  return useQuery({
    queryKey: knowledgeKeys.categories(),
    queryFn: () => get<string[]>("/api/knowledge/categories"),
    enabled,
  })
}

/**
 * 表格视图：服务端分页 + 搜索（title / summary / content contains）+ 状态 / 分类筛选，
 * 网格只端当前页。
 */
export function useKnowledgeTable(params: KnowledgeListParams, initialData?: KnowledgeListResult) {
  return useQuery({
    queryKey: knowledgeKeys.table(params),
    queryFn: () => fetchKnowledgeList(params),
    initialData,
    // 翻页 / 改筛选时先端着上一页，不闪骨架屏
    placeholderData: keepPreviousData,
  })
}

export function useKnowledgeArticle(id: string | null) {
  return useQuery({
    queryKey: knowledgeKeys.detail(id ?? ""),
    queryFn: () => get<KnowledgeArticle>(`/api/knowledge/${id}`),
    enabled: Boolean(id),
    // 详情接口自增 viewCount，五分钟内重开同一篇复用缓存，不再计一次浏览
    staleTime: 5 * 60_000,
    // 404 是「文章不存在」，重试三次也不会长出来
    retry: false,
  })
}

/** POST 与 PATCH 共用的表单字段。后端 PATCH 全部可选，POST 只有标题与正文必填 */
export interface ArticleInput {
  title: string
  content: string
  summary?: string
  status?: KnowledgeStatus
  category?: string
  tags?: string[]
}

export function useCreateArticle() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: ArticleInput) =>
      mutate<KnowledgeArticle>("/api/knowledge", "POST", input),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.list() })
    },
  })
}

export function useUpdateArticle() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...patch }: { id: string } & Partial<ArticleInput>) =>
      mutate<KnowledgeArticle>(`/api/knowledge/${id}`, "PATCH", patch),
    onSettled: (_data, _error, { id }) => {
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.list() })
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.detail(id) })
    },
  })
}

export function useDeleteArticle() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      // 删除接口返回 { success: true } 没有 data，不能走 mutate 那条「data 为空即失败」的判断
      const { ok, raw } = await apiJson<null>(`/api/knowledge/${id}`, {
        method: "DELETE",
      })
      if (!ok) {
        throw new Error(raw?.error?.message || raw?.message || "删除失败")
      }
    },
    onSuccess: (_data, id) => {
      queryClient.removeQueries({ queryKey: knowledgeKeys.detail(id) })
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.list() })
    },
  })
}

export function useKnowledgeFeedback() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, helpful }: { id: string; helpful: boolean }) =>
      mutate<{ id: string; helpfulCount: number; notHelpfulCount: number }>(
        `/api/knowledge/${id}/feedback`,
        "POST",
        { helpful }
      ),
    onSuccess: (counts, { id }) => {
      // 详情缓存直接改数字，不重拉：重拉会再计一次浏览
      queryClient.setQueryData<KnowledgeArticle>(
        knowledgeKeys.detail(id),
        (prev) => (prev ? { ...prev, ...counts } : prev)
      )
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.list() })
    },
  })
}
