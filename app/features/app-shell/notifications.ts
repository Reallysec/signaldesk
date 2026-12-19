// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 站内通知的取数。key 都以 "notifications" 开头：hooks/use-sse.ts 收到推送时
 * 按这个前缀刷新，列表和未读数一起更新。
 */
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"

import { apiJson } from "@/lib/api"

export interface AppNotification {
  id: string
  type: string
  title: string
  message: string
  priority: "LOW" | "NORMAL" | "HIGH" | "URGENT"
  actionUrl: string | null
  isRead: boolean
  createdAt: string
}

interface NotificationPage {
  items: AppNotification[]
  page: number
  totalPages: number
}

// 审批等少数来源不发 SSE，连接断开时也收不到，轮询兜底
const POLL_MS = 60_000

async function request<T>(path: string, init?: RequestInit): Promise<T | null> {
  const { ok, data, raw } = await apiJson<T>(`/api/notifications${path}`, init)
  if (!ok) throw new Error(raw?.error?.message || raw?.message || `/api/notifications${path} 失败`)
  return data
}

export function useUnreadCount() {
  return useQuery({
    queryKey: ["notifications", "unread-count"],
    queryFn: async () => (await request<{ count: number }>("/unread-count"))?.count ?? 0,
    refetchInterval: POLL_MS,
  })
}

/** 弹层打开时才挂载，所以不需要 enabled */
export function useNotifications(unreadOnly: boolean) {
  return useInfiniteQuery({
    queryKey: ["notifications", "list", { unreadOnly }],
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      const page = await request<NotificationPage>(
        `?page=${pageParam}&limit=20${unreadOnly ? "&unreadOnly=true" : ""}`
      )
      return page ?? { items: [], page: 1, totalPages: 1 }
    },
    getNextPageParam: (last) => (last.page < last.totalPages ? last.page + 1 : undefined),
    // 与角标同步轮询：实时连接断开时，打开着的列表也会更新
    refetchInterval: POLL_MS,
  })
}

/** 传 id 标一条，不传标全部 */
export function useMarkNotificationsRead() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string | undefined) =>
      request<null>(id ? `/${id}/read` : "/read-all", { method: "PATCH" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["notifications"] }),
  })
}
