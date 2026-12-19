// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 通知模板数据层。列表一次全取（按事件 x 渠道最多几十条），排序分页留在网格里。
 * 写法照 features/settings/announcements/api.ts；枚举直接引后端零依赖模块
 * server/domain/enums，不在前端另存一份。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"
import {
  NOTIFICATION_EVENTS,
  NOTIFICATION_TEMPLATE_CHANNELS,
} from "../../../../server/domain/enums"

export { NOTIFICATION_EVENTS, NOTIFICATION_TEMPLATE_CHANNELS }

export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number]
export type TemplateChannel = (typeof NOTIFICATION_TEMPLATE_CHANNELS)[number]

/** 同 server/services/notification-template.ts 的 TEMPLATE_VARIABLES（那个模块带 prisma，不能引进前端） */
export const TEMPLATE_VARIABLES = [
  "ticketNumber",
  "title",
  "priority",
  "status",
  "assigneeName",
  "description",
  "url",
  "authorName",
  "commentPreview",
  "slaNode",
  "slaDueAt",
  "slaDelayMinutes",
  "fromLevel",
  "toLevel",
  "escalationReason",
] as const

export interface TemplateContent {
  subject?: string
  body?: string
}

export interface NotificationTemplate {
  id: string
  name: string
  description: string | null
  channel: TemplateChannel
  eventType: NotificationEvent
  content: TemplateContent | null
  /** 后端从正文里扫出来的 {{变量}} */
  variables: string[]
  isActive: boolean
  /** 随产品内置，后端拒绝 PATCH / DELETE */
  isSystem: boolean
  createdAt: string
  updatedAt: string
}

/** GET /api/notification-templates 整条路由是 SOC_MANAGER / OPS_ADMIN 门禁，403 降级成说明 */
export interface TemplatesResult {
  items: NotificationTemplate[] | null
  forbidden: string | null
}

export const templateKeys = {
  list: ["notification-templates"] as const,
}

export async function fetchTemplates(): Promise<TemplatesResult> {
  const { ok, status, data, raw } = await apiJson<NotificationTemplate[]>("/api/notification-templates")
  if (status === 402 || status === 403) {
    return { items: null, forbidden: raw?.error?.message || raw?.message || String(status) }
  }
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || "GET /api/notification-templates 失败")
  }
  return { items: data, forbidden: null }
}

export function useTemplates(initialData?: TemplatesResult) {
  return useQuery({
    queryKey: templateKeys.list,
    queryFn: fetchTemplates,
    initialData,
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

export interface TemplateInput {
  name: string
  description?: string
  channel: TemplateChannel
  eventType: NotificationEvent
  content: TemplateContent
  isActive: boolean
}

function useInvalidateTemplates() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: templateKeys.list })
}

/** 新建 / 编辑 / 行内开关共用：带 id 就 PATCH（Partial），否则 POST */
export function useSaveTemplate() {
  const invalidate = useInvalidateTemplates()
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & Partial<TemplateInput>) =>
      id
        ? mutate<NotificationTemplate>(`/api/notification-templates/${id}`, "PATCH", input)
        : mutate<NotificationTemplate>("/api/notification-templates", "POST", input),
    onSettled: invalidate,
  })
}

export function useDeleteTemplate() {
  const invalidate = useInvalidateTemplates()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`/api/notification-templates/${id}`, "DELETE"),
    onSettled: invalidate,
  })
}

export interface TemplatePreview {
  subject: string
  html: string
  text: string
}

export function usePreviewTemplate() {
  return useMutation({
    mutationFn: (content: TemplateContent) =>
      mutate<TemplatePreview>("/api/notification-templates/preview", "POST", { content }),
  })
}
