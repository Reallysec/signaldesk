// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 外壳自己要的两条数据：侧栏公告卡读「当前用户此刻能看到的公告」，用户卡的
 * 在线档位写回 preferences.availability。人员名单直接用 features/team/api.ts 的
 * useUsers，不再抄一份。
 *
 * 取数都在客户端 useQuery，不进 /_app 的 loader：外壳每页都在，进 loader 就是
 * 每次导航多两个串行等待；顶栏的工单分类切换器（useTicketFacets）已经是这么做的，
 * 跟它保持一致。SSR 先出空组与无卡片，水合后补上，服务端与客户端首帧一致。
 */
import { useQuery } from "@tanstack/react-query"

import { apiJson } from "@/lib/api"
import type { Announcement } from "@/features/settings/announcements/api"
import { updateMe } from "@/features/account/api"
import { fetchCurrentUser, type AuthUser } from "@/lib/auth"
import { fetchTicketList, type Ticket } from "@/features/tickets/api"
import type { KnowledgeArticleSummary, KnowledgeListResult } from "@/features/knowledge-base/api"
import { AVAILABILITY_IDS, type AvailabilityId } from "./components/availability"

export const appShellKeys = {
  // 前缀 "announcements" 与管理端一致，公告页保存后 invalidate 的是这个前缀，
  // 侧栏卡片跟着刷
  announcements: ["announcements", "visible"] as const,
}

/** GET /api/announcements：所有登录角色可见，不带 audienceRoles 以外的过滤 */
export async function fetchVisibleAnnouncements(): Promise<Announcement[]> {
  const { ok, data, raw } = await apiJson<Announcement[]>("/api/announcements")
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || "GET /api/announcements 失败")
  }
  return data
}

export function useVisibleAnnouncements() {
  return useQuery({
    queryKey: appShellKeys.announcements,
    queryFn: fetchVisibleAnnouncements,
  })
}

// ── 在线档位 ──

/** preferences.availability 缺省或不合法一律按在线 */
export function availabilityOf(user: AuthUser | null | undefined): AvailabilityId {
  const raw = user?.preferences?.availability
  return (AVAILABILITY_IDS as readonly unknown[]).includes(raw)
    ? (raw as AvailabilityId)
    : "online"
}

/**
 * 档位只能存 preferences：PATCH /api/auth/me 不收 availableForAssignment，
 * PATCH /api/users/:id 又是 SOC_MANAGER / OPS_ADMIN 门禁，普通分析师改不了自己
 * 那一位。所以 preferences.availability 是唯一真源，能改派工位的人由调用方
 * 另打一条 users 接口。
 *
 * PATCH /me 的 preferences 是整体覆盖（server/routes/auth.ts），所以写之前先
 * GET /me 拿最新值再展开：/_app loader 里的 user 可能落后于账户偏好页刚保存的
 * 内容，拿它展开会把旧偏好写回去。拉不到时才退回 loader 里的那份。
 */
export async function saveAvailability(user: AuthUser, next: AvailabilityId) {
  const fresh = await fetchCurrentUser()
  return updateMe({
    preferences: { ...(fresh?.preferences ?? user.preferences ?? {}), availability: next },
  })
}

// ── 租户切换 ──

/**
 * POST /api/tenants/switch：后端重签 cookie，成功后由调用方 router.invalidate()
 * 让 /_app 的 loader 重新拉 /me。接口在企业版（server/ee/routes/tenants.ts）；未授权跨租户切换回 402，
 * 文案原样抛给 toast。
 */
export async function switchTenant(tenantId: string): Promise<void> {
  const { ok, raw } = await apiJson<null>("/api/tenants/switch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tenantId }),
  })
  if (!ok) {
    throw new Error(raw?.error?.message || raw?.message || "POST /api/tenants/switch 失败")
  }
}

// ── 全局搜索 ──

export interface GlobalSearchResult {
  tickets: Ticket[]
  articles: KnowledgeArticleSummary[]
}

/**
 * 工单与知识库并行查，跟旧前端 src/components/command-menu.tsx 一样各取一小页。
 * 知识库列表函数没有 search 参数（那页一次拉全），这里直接打接口。
 * 任一路失败按空组处理，不让另一组结果跟着丢。
 */
export async function fetchGlobalSearch(query: string): Promise<GlobalSearchResult> {
  const [tickets, articles] = await Promise.all([
    fetchTicketList({ search: query, limit: 6 })
      .then((r) => r.items)
      .catch(() => [] as Ticket[]),
    apiJson<KnowledgeListResult>(
      `/api/knowledge?search=${encodeURIComponent(query)}&limit=5`
    ).then((r) => r.data?.items ?? []),
  ])
  return { tickets, articles }
}

/** 输入两个字符以上才打接口，跟旧页与工单关联搜索一致 */
export function useGlobalSearch(query: string) {
  const q = query.trim()
  return useQuery({
    queryKey: ["search", "global", q] as const,
    enabled: q.length >= 2,
    queryFn: () => fetchGlobalSearch(q),
  })
}
