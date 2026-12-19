// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 服务门户的数据层。
 *
 * 门户只碰两个接口：GET /api/templates（服务目录）与 /api/tickets（提单、我的
 * 工单）。工单那一半直接复用 features/tickets/api.ts 的类型、fetch 与 hooks，
 * 这里只补目录项的类型与「我的工单」的固定查询参数。
 */

import { useQuery } from "@tanstack/react-query"

import { apiJson } from "@/lib/api"
import {
  fetchTicketDetail,
  fetchTicketList,
  ticketKeys,
  type Ticket,
  type TicketListParams,
  type TicketListResult,
  type TicketPriority,
} from "@/features/tickets/api"

export type { Ticket, TicketListResult }

/** GET /api/templates 返回的目录项（后端 select 的那几个字段） */
export interface CatalogItem {
  id: string
  name: string
  description: string | null
  category: string | null
  /** 运营在模板上配的图标名：shield / key / laptop / mail / help */
  icon: string | null
  catalogVisible: boolean
  catalogOrder: number | null
  usageCount: number
  defaultValues: {
    title?: string
    description?: string
    priority?: TicketPriority
    category?: string
    tags?: string[]
  } | null
}

/** 客户能选的紧急程度，与后端 REPORTER_PRIORITIES 一致：P1 由服务台分诊时定 */
export const PORTAL_PRIORITIES = ["P2", "P3", "P4"] as const
export type PortalPriority = (typeof PORTAL_PRIORITIES)[number]

/**
 * 我的工单的查询参数。带 createdById 让后端只回本人的单（报单人角色后端本就
 * 强制，内部人员进门户看客户视角时靠这个参数）。
 * loader 与组件第一次 useQuery 必须用同一个 userId 构造，键才对得上。
 */
export function myTicketsParams(userId: string): TicketListParams {
  return { createdById: userId, limit: 50, sortBy: "createdAt", sortOrder: "desc" }
}

export const portalKeys = {
  catalog: ["portal", "catalog"] as const,
  myTickets: (userId: string) => ticketKeys.list(myTicketsParams(userId)),
}

/**
 * 用某个目录项提交了工单：记一次使用，目录按使用量排序。失败不影响提单，静默忽略。
 * 后端对报单人只认对外可见、启用中的目录项（POST /api/templates/:id/use）。
 */
export function recordCatalogUse(templateId: string): void {
  apiJson(`/api/templates/${templateId}/use`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  }).catch(() => {})
}

/** 内部人员要显式传 catalog=true 才只拿对外项；报单人后端会强制 */
export async function fetchCatalog(): Promise<CatalogItem[]> {
  const { ok, data, raw } = await apiJson<{ items: CatalogItem[] }>(
    "/api/templates?catalog=true"
  )
  if (!ok || !data) {
    throw new Error(raw?.error?.message || raw?.message || "加载服务目录失败")
  }
  return data.items
}

export function useCatalog(initialData?: CatalogItem[]) {
  return useQuery({
    queryKey: portalKeys.catalog,
    queryFn: fetchCatalog,
    initialData,
  })
}

export function fetchMyTickets(userId: string): Promise<TicketListResult> {
  return fetchTicketList(myTicketsParams(userId))
}

export function useMyTickets(userId: string, initialData?: TicketListResult) {
  return useQuery({
    queryKey: portalKeys.myTickets(userId),
    queryFn: () => fetchMyTickets(userId),
    initialData,
  })
}

/**
 * 报单人看到的工单详情（GET /api/tickets/:id 对 CUSTOMER_USER 的收窄返回，
 * 见 server/services/portal.ts REPORTER_TICKET_SELECT / toReporterComments）。
 * 评论只有对外的，署名只有「我 / 服务台 / 系统」，不含服务台成员姓名。
 */
export interface PortalComment {
  id: string
  content: string
  author: "me" | "service_desk" | "system"
  createdAt: string
}

export interface PortalTicketDetail {
  id: string
  ticketNumber: string
  title: string
  description: string | null
  status: string
  priority: string
  category: string | null
  subcategory: string | null
  source: string
  createdAt: string
  updatedAt: string
  resolvedAt: string | null
  comments: PortalComment[]
}

/** 同一个接口：后端按角色返回收窄的形状，这里只换类型 */
export function fetchPortalTicket(id: string): Promise<PortalTicketDetail> {
  return fetchTicketDetail(id) as unknown as Promise<PortalTicketDetail>
}

/**
 * 与内部详情共用 queryKey：发评论的 useAddComment 失效的是 ticketKeys.detail，
 * 报单人发完评论对话区随之刷新
 */
export function usePortalTicket(id: string, initialData?: PortalTicketDetail) {
  return useQuery({
    queryKey: ticketKeys.detail(id),
    queryFn: () => fetchPortalTicket(id),
    initialData,
  })
}
