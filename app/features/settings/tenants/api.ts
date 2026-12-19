// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 租户数据层。列表一次全取（GET /api/tenants 不分页），排序分页留在网格里。
 * 写法照 features/team/api.ts。
 *
 * 核心只留只读部分（顶栏租户切换器与 /_app 预取要用）：GET 对所有登录用户开放，
 * 非管理员只回自己所在租户；402 / 403 吞成 forbidden 降级。
 * 新建 / 编辑 / 删除在企业版 app/ee/features/settings/tenants/api.ts。
 */
import { useQuery } from "@tanstack/react-query"

import { apiJson } from "@/lib/api"

export type TenantType = "INTERNAL" | "CUSTOMER"
export type TenantStatus = "ACTIVE" | "SUSPENDED" | "TRIAL" | "EXPIRED"
export type TicketVisibility = "TENANT" | "GROUP"

/** GET /api/tenants 的一行（server/routes/tenants.ts 的 select） */
export interface Tenant {
  id: string
  name: string
  displayName: string | null
  description: string | null
  type: TenantType
  status: TenantStatus
  contactEmail: string | null
  contactName: string | null
  maxUsers: number
  maxTicketsPerMonth: number
  enableAiSummary: boolean
  enableAutoAssignment: boolean
  enableSlaTracking: boolean
  enableSiemSync: boolean
  enforce2FA: boolean
  requireCloseApproval: boolean
  ticketVisibility: TicketVisibility
  createdAt: string
  _count: { users: number; tickets: number }
}

export interface TenantsResult {
  items: Tenant[] | null
  forbidden: string | null
}

export const tenantKeys = {
  list: ["tenants"] as const,
}

export async function fetchTenants(): Promise<TenantsResult> {
  const { ok, status, data, raw } = await apiJson<Tenant[]>("/api/tenants")
  if (status === 402 || status === 403) {
    return { items: null, forbidden: raw?.error?.message || raw?.message || String(status) }
  }
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || "GET /api/tenants 失败")
  }
  return { items: data, forbidden: null }
}

export function useTenants(initialData?: TenantsResult) {
  return useQuery({
    queryKey: tenantKeys.list,
    queryFn: fetchTenants,
    initialData,
  })
}
