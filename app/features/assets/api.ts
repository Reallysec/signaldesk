// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 资产台账数据层：列表、详情、历史工单、关联告警、增删改，页面只跟这里打交道。
 *
 * 没有 sync hook：POST /api/assets/sync 是给 CMDB / SIEM 推数据的入口（body 必须
 * 带 assets 数组），页面上没有可拉的目标系统，「刷新」按钮只是 refetch 列表，同旧页。
 *
 * 列表走服务端分页 + 搜索 + 筛选（?page&limit&search&type&criticality&status），
 * 网格只端当前页；排序留在页内（后端没有排序参数）。KPI 行与健康条要数整本台账，
 * 后端在同一响应里带 `summary`（不受筛选影响），不从当前页算。
 *
 * 门禁：资产台账是社区版能力，写操作有 requireRoles(SOC_MANAGER, OPS_ADMIN)。
 * 403（以及兜底的 402）照 team/api.ts 的 fetchUserGroups 吞成 `{ items: null, forbidden }`，
 * 页面降级成一句说明。
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"
import { toQueryString } from "@/features/shared/server-list"
import {
  ASSET_CRITICALITIES,
  ASSET_STATUSES,
  ASSET_TYPES,
} from "../../../server/domain/enums"

export { ASSET_CRITICALITIES, ASSET_STATUSES, ASSET_TYPES }

export type AssetType = (typeof ASSET_TYPES)[number]
export type AssetStatus = (typeof ASSET_STATUSES)[number]
export type AssetCriticality = (typeof ASSET_CRITICALITIES)[number]

/** GET /api/assets 的一行 */
export interface AssetRow {
  id: string
  name: string
  type: AssetType
  status: AssetStatus
  criticality: AssetCriticality
  ipAddresses: string[]
  hostname: string | null
  fqdn: string | null
  owner: string | null
  department: string | null
  operatingSystem: string | null
  cloudProvider: string | null
  tags: string[]
  lastScanDate: string | null
  updatedAt: string
  openTicketCount: number
}

/** GET /api/assets/:id：整张 Asset 表 */
export interface AssetDetail extends AssetRow {
  description: string | null
  macAddress: string | null
  location: string | null
  datacenter: string | null
  rack: string | null
  ownerEmail: string | null
  osVersion: string | null
  vendor: string | null
  model: string | null
  serialNumber: string | null
  cloudRegion: string | null
  cloudAccountId: string | null
  cloudResourceId: string | null
  customFields: Record<string, unknown>
  createdAt: string
  createdByName: string | null
}

/** GET /api/assets/:id/tickets 的一行（listTicketsForAsset 的 select） */
export interface AssetTicket {
  id: string
  ticketNumber: string
  title: string
  status: string
  priority: string
  category: string | null
  createdAt: string
  resolvedAt: string | null
}

/** GET /api/assets/:id/alerts 的一行（listAlertsForAsset 的 select） */
export interface AssetAlert {
  id: string
  alertId: string
  title: string
  severity: string
  status: string
  sourcePlatform: string | null
  sourceIps: string[]
  destIps: string[]
  hostnames: string[]
  ticketId: string | null
  ticketNumber: string | null
  alertTime: string
}

export interface Paged<T> {
  items: T[]
  total: number
}

/** GET /api/assets 的 summary：整本台账的计数，不受筛选影响 */
export interface AssetSummary {
  total: number
  byStatus: Partial<Record<AssetStatus, number>>
  byCriticality: Partial<Record<AssetCriticality, number>>
  /** 有在办工单的资产数 / 在办工单数之和（一张工单挂两台计两次） */
  withTickets: number
  openTickets: number
  /** 有 lastScanDate 的资产数 / 最近一次同步时间 */
  syncedCount: number
  lastSync: string | null
}

export interface AssetListResult {
  /** 当前页 */
  items: AssetRow[] | null
  total: number
  totalPages: number
  summary: AssetSummary | null
  /** 402 / 403 时后端给的说明，页面原样显示 */
  forbidden: string | null
}

export interface AssetListParams {
  page?: number
  limit?: number
  search?: string
  type?: AssetType | ""
  criticality?: AssetCriticality | ""
  status?: AssetStatus | ""
  tag?: string
  sortBy?: string
  sortOrder?: "asc" | "desc"
}

/** 路由 loader 与网格第一次渲染都用它，两边参数逐字一致预取才命中 */
export const DEFAULT_LIST_PARAMS: AssetListParams = { page: 1, limit: 10 }

/** POST / PATCH 的可写字段，跟 server/routes/assets.ts 的 assetFields 走 */
export interface AssetInput {
  name: string
  type: AssetType
  status: AssetStatus
  criticality: AssetCriticality
  ipAddresses: string[]
  hostname: string | null
  fqdn: string | null
  operatingSystem: string | null
  osVersion: string | null
  owner: string | null
  department: string | null
  location: string | null
  serialNumber: string | null
  cloudProvider: string | null
  cloudRegion: string | null
  cloudResourceId: string | null
  tags: string[]
}

const SUB_LIMIT = 50

export const assetKeys = {
  all: ["assets"] as const,
  list: (params: AssetListParams) => ["assets", "list", params] as const,
  detail: (id: string) => ["assets", id] as const,
  tickets: (id: string) => ["assets", id, "tickets"] as const,
  alerts: (id: string) => ["assets", id, "alerts"] as const,
}

function errorMessage(raw: any, fallback: string): string {
  return raw?.error?.message || raw?.message || fallback
}

async function get<T>(path: string): Promise<T> {
  const { ok, data, raw } = await apiJson<T>(path)
  if (!ok || data === null) throw new Error(errorMessage(raw, `GET ${path} 失败`))
  return data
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
  if (!res.ok) throw new Error(errorMessage(parsed, `${method} ${path} 失败`))
  return (parsed?.data ?? null) as T | null
}

// ── 列表 ──

export async function fetchAssets(params: AssetListParams = DEFAULT_LIST_PARAMS): Promise<AssetListResult> {
  const { ok, status, data, raw } = await apiJson<
    Paged<AssetRow> & { totalPages: number; summary: AssetSummary }
  >(`/api/assets${toQueryString(params)}`)
  if (status === 402 || status === 403) {
    return { items: null, total: 0, totalPages: 0, summary: null, forbidden: errorMessage(raw, String(status)) }
  }
  if (!ok || data === null) {
    throw new Error(errorMessage(raw, "GET /api/assets 失败"))
  }
  return {
    items: data.items ?? [],
    total: data.total ?? 0,
    totalPages: data.totalPages ?? 1,
    summary: data.summary ?? null,
    forbidden: null,
  }
}

export function useAssets(params: AssetListParams, initialData?: AssetListResult) {
  return useQuery({
    queryKey: assetKeys.list(params),
    queryFn: () => fetchAssets(params),
    initialData,
    // 翻页 / 改筛选时先端着上一页，不闪骨架屏
    placeholderData: keepPreviousData,
  })
}

// ── 详情三段 ──

export function fetchAsset(id: string): Promise<AssetDetail> {
  return get<AssetDetail>(`/api/assets/${id}`)
}

export function useAsset(id: string | null) {
  return useQuery({
    queryKey: assetKeys.detail(id ?? ""),
    queryFn: () => fetchAsset(id as string),
    enabled: id !== null,
  })
}

export function useAssetTickets(id: string | null) {
  return useQuery({
    queryKey: assetKeys.tickets(id ?? ""),
    queryFn: () =>
      get<Paged<AssetTicket>>(`/api/assets/${id}/tickets?limit=${SUB_LIMIT}`),
    enabled: id !== null,
  })
}

export function useAssetAlerts(id: string | null) {
  return useQuery({
    queryKey: assetKeys.alerts(id ?? ""),
    queryFn: () =>
      get<Paged<AssetAlert>>(`/api/assets/${id}/alerts?limit=${SUB_LIMIT}`),
    enabled: id !== null,
  })
}

// ── 写操作 ──

function useInvalidateAssets() {
  const queryClient = useQueryClient()
  return () => {
    // 前缀命中列表与所有详情 / 子面板
    queryClient.invalidateQueries({ queryKey: assetKeys.all })
  }
}

export function useSaveAsset() {
  const invalidate = useInvalidateAssets()
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & AssetInput) =>
      id
        ? mutate<AssetDetail>(`/api/assets/${id}`, "PATCH", input)
        : mutate<AssetDetail>("/api/assets", "POST", input),
    onSettled: invalidate,
  })
}

export function useDeleteAsset() {
  const invalidate = useInvalidateAssets()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`/api/assets/${id}`, "DELETE"),
    onSettled: invalidate,
  })
}
