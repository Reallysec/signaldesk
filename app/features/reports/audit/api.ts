// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 审计日志数据层。日志量大，服务端分页：page / limit / type / search 全进 queryKey，
 * 写法照 features/tickets/api.ts 的 useTickets。角色门禁（403）吞成 forbidden。
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"

/** 同 prisma AuditSeverity */
export type AuditSeverity = "INFO" | "WARNING" | "CRITICAL"

/** 类型筛选下拉的候选：后端固定集合（零依赖，直接引） */
export { AUDIT_TYPES, type AuditType } from "../../../../server/domain/enums"

/** 同 prisma AuditLog（before / after 快照列表里用不到，不取） */
export interface AuditLog {
  id: string
  userId: string | null
  userName: string | null
  type: string
  action: string
  description: string | null
  severity: AuditSeverity
  resourceType: string | null
  resourceId: string | null
  resourceName: string | null
  ipAddress: string | null
  userAgent: string | null
  createdAt: string
}

export interface AuditListParams {
  page: number
  limit: number
  type?: string
  search?: string
}

export interface AuditListResult {
  items: AuditLog[]
  total: number
  page: number
  limit: number
  totalPages: number
  /** 403 时后端给的说明；此时 items 为空 */
  forbidden: string | null
}

export const auditKeys = {
  list: (params: AuditListParams) => ["audit-logs", params] as const,
}

const EMPTY: Omit<AuditListResult, "forbidden"> = {
  items: [],
  total: 0,
  page: 1,
  limit: 25,
  totalPages: 0,
}

export async function fetchAuditLogs(params: AuditListParams): Promise<AuditListResult> {
  const qs = new URLSearchParams({ page: String(params.page), limit: String(params.limit) })
  if (params.type) qs.set("type", params.type)
  if (params.search) qs.set("search", params.search)

  const { ok, status, data, raw } = await apiJson<Omit<AuditListResult, "forbidden">>(
    `/api/audit-logs?${qs}`
  )
  if (status === 402 || status === 403) {
    return { ...EMPTY, forbidden: raw?.error?.message || raw?.message || String(status) }
  }
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || "GET /api/audit-logs 失败")
  }
  return { ...data, items: Array.isArray(data.items) ? data.items : [], forbidden: null }
}

export function useAuditLogs(params: AuditListParams, initialData?: AuditListResult) {
  return useQuery({
    queryKey: auditKeys.list(params),
    queryFn: () => fetchAuditLogs(params),
    initialData,
    // 翻页时保留上一页的行，表格不闪成骨架屏
    placeholderData: keepPreviousData,
  })
}

// ---------------------------------------------------------------------------
// 防篡改：链校验 / 导出 / 保留期（server/routes/audit.ts）
// ---------------------------------------------------------------------------

/** 同 server/lib/audit-chain.ts ChainBreakReason */
export type ChainBreakReason =
  | "SEQ_GAP"
  | "PREV_HASH_MISMATCH"
  | "HASH_MISMATCH"
  | "MISSING_PREDECESSOR"
  | "LEGACY_TAIL_MISMATCH"

/** 同 server/services/audit-chain.ts ChainVerifyStatus */
export type ChainVerifyStatus = "OK" | "BROKEN" | "BACKFILLING" | "UNSEALED" | "CHANGED"

export interface ChainVerifyResult {
  ok: boolean
  status: ChainVerifyStatus
  /** range = 最近 90 天（或指定时间范围），full = 整条链 */
  scope: "range" | "full"
  from: string | null
  backfill: { legacyCount: number | null; legacyDone: number; completed: boolean } | null
  fromSeq: number | null
  toSeq: number | null
  checked: number
  headSeq: number | null
  anchor: { seq: number; hash: string; cutoff: string } | null
  break: {
    reason: ChainBreakReason
    seq: number
    id: string | null
    createdAt: string | null
    expected: string
    actual: string
  } | null
  verifiedAt: string
}

export interface AuditRetention {
  configuredDays: number | null
  effectiveDays: number
  defaultDays: number
  minDays: number
  maxDays: number
  /** 库内当前生效的清理下限（天），0 = 永久保留 */
  floorDays: number
  /** 挂起中的下限降低（新值与生效时间）；降低要 30 天后才生效 */
  pendingFloor: { days: number; effectiveAt: string } | null
}

async function readError(res: Response, fallback: string): Promise<Error> {
  const text = await res.text()
  try {
    const parsed = JSON.parse(text)
    return new Error(parsed?.error?.message || parsed?.message || fallback)
  } catch {
    return new Error(fallback)
  }
}

/** 默认校验最近 90 天；full 校验整条链（大租户可能要几分钟） */
export async function verifyAuditChain(range: { full?: boolean; from?: string; to?: string } = {}): Promise<ChainVerifyResult> {
  const res = await apiFetch("/api/audit-logs/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(range),
  })
  if (!res.ok) throw await readError(res, `HTTP ${res.status}`)
  const parsed = await res.json()
  return parsed.data as ChainVerifyResult
}

export function useVerifyAuditChain() {
  return useMutation({ mutationFn: verifyAuditChain })
}

/**
 * 导出走同源直链（<a download>，浏览器自动带会话 cookie），由浏览器边收边落盘。
 *
 * why 不用 fetch + blob：审计导出可达 50 万行，blob 会把整份文件读进页面内存。
 * 直链的代价是 401 时不会自动刷新会话 —— 所以先打一个轻量的已认证请求（走 apiFetch，
 * 过期会自动刷新），确认会话有效、角色有权限，再触发下载。
 */
export async function downloadAuditExport(
  format: "csv" | "jsonl",
  filter: { type?: string; search?: string }
): Promise<void> {
  const probe = await apiFetch("/api/audit-logs/retention")
  if (!probe.ok) throw await readError(probe, `HTTP ${probe.status}`)

  const qs = new URLSearchParams({ format })
  if (filter.type) qs.set("type", filter.type)
  if (filter.search) qs.set("search", filter.search)
  const a = document.createElement("a")
  // 浏览器端 API 一律同源相对路径（见 lib/api.ts apiBase），cookie 自动带上
  a.href = `/api/audit-logs/export?${qs}`
  a.download = ""
  a.rel = "noopener"
  document.body.appendChild(a)
  a.click()
  a.remove()
}

export const auditRetentionKey = ["audit-logs", "retention"] as const

export function useAuditRetention(enabled: boolean) {
  return useQuery({
    queryKey: auditRetentionKey,
    enabled,
    queryFn: async () => {
      const { ok, status, data, raw } = await apiJson<AuditRetention>("/api/audit-logs/retention")
      if (!ok || data === null) throw new Error(raw?.error?.message || raw?.message || `HTTP ${status}`)
      return data
    },
  })
}

export function useUpdateAuditRetention() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (days: number) => {
      const res = await apiFetch("/api/audit-logs/retention", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days }),
      })
      if (!res.ok) throw await readError(res, `HTTP ${res.status}`)
      return ((await res.json()).data ?? null) as AuditRetention | null
    },
    onSuccess: (data) => {
      if (data) queryClient.setQueryData(auditRetentionKey, data)
    },
  })
}
