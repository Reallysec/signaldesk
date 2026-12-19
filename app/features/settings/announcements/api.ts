// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 站内公告数据层。管理端列表一次全取（公告不会多到需要分页），排序分页留在网格里。
 * 写法照 features/team/api.ts。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"
import type { UserRole } from "@/features/team/api"

/** 同 server/routes/announcements.ts 的 bodySchema */
export type AnnouncementLevel = "INFO" | "WARNING" | "CRITICAL"
export const ANNOUNCEMENT_LEVELS: AnnouncementLevel[] = ["INFO", "WARNING", "CRITICAL"]

export interface Announcement {
  id: string
  title: string
  content: string
  level: AnnouncementLevel
  /** 空 = 全员可见 */
  audienceRoles: UserRole[]
  publishAt: string
  expireAt: string | null
  createdByName: string | null
  createdAt: string
  updatedAt: string
}

/** GET /api/announcements/manage 是 SOC_MANAGER / OPS_ADMIN 门禁，403 降级成说明 */
export interface AnnouncementsResult {
  items: Announcement[] | null
  forbidden: string | null
}

export const announcementKeys = {
  manage: ["announcements", "manage"] as const,
}

export async function fetchAnnouncements(): Promise<AnnouncementsResult> {
  const { ok, status, data, raw } = await apiJson<Announcement[]>("/api/announcements/manage")
  if (status === 402 || status === 403) {
    return { items: null, forbidden: raw?.error?.message || raw?.message || String(status) }
  }
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || "GET /api/announcements/manage 失败")
  }
  return { items: data, forbidden: null }
}

export function useAnnouncements(initialData?: AnnouncementsResult) {
  return useQuery({
    queryKey: announcementKeys.manage,
    queryFn: fetchAnnouncements,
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

export interface AnnouncementInput {
  title: string
  content: string
  level: AnnouncementLevel
  audienceRoles: UserRole[]
  publishAt: string
  /** 空 = 长期有效。PATCH 时必须显式发 null，缺省会被当成「不改」 */
  expireAt: string | null
}

function useInvalidateAnnouncements() {
  const queryClient = useQueryClient()
  // 顶部横幅走 GET /api/announcements，前缀相同，一起刷
  return () => queryClient.invalidateQueries({ queryKey: ["announcements"] })
}

export function useSaveAnnouncement() {
  const invalidate = useInvalidateAnnouncements()
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & AnnouncementInput) =>
      id
        ? mutate<Announcement>(`/api/announcements/${id}`, "PATCH", input)
        : mutate<Announcement>("/api/announcements", "POST", input),
    onSettled: invalidate,
  })
}

export function useDeleteAnnouncement() {
  const invalidate = useInvalidateAnnouncements()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`/api/announcements/${id}`, "DELETE"),
    onSettled: invalidate,
  })
}
