// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 邮件建单子页数据层：收件邮箱列表、增删改、测试连接、立即拉取、处理记录，
 * 外加建单模板下拉用的 GET /api/templates。页面只跟这里打交道。
 *
 * 接口在 server/routes/inbound-mailboxes.ts，整段 requireRoles(OPS_ADMIN)：
 * 邮箱配置里带 IMAP 口令。照 team/api.ts 的 fetchUserGroups，403 吞成
 * `{ items: null, forbidden }`，页面显示「只有平台管理员可以配置收件邮箱」。
 *
 * 口令永远不回前端（后端 strip 只回 hasPassword），编辑时留空即不改。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"

export type MailPriority = "P1" | "P2" | "P3" | "P4"

/** GET /api/inbound-mailboxes 的一行 */
export interface InboundMailbox {
  id: string
  name: string
  host: string
  port: number
  secure: boolean
  username: string
  hasPassword: boolean
  folder: string
  templateId: string | null
  defaultPriority: MailPriority
  enabled: boolean
  /** 对外评论邮件回复原始发件人（server/services/mail-reply.ts） */
  replyEnabled: boolean
  replyToAddress: string | null
  /** 可信认证服务器标识（authserv-id） */
  trustedAuthservId: string | null
  lastPolledAt: string | null
  lastError: string | null
  totalCreated: number
  createdAt: string
  updatedAt: string
}

export interface InboundMailboxesResult {
  items: InboundMailbox[] | null
  /** 403 时后端给的说明，页面原样显示 */
  forbidden: string | null
}

/** POST 的 body；PATCH 是它的 partial，password 留空则不带 */
export interface InboundMailboxInput {
  name: string
  host: string
  port: number
  secure: boolean
  username: string
  password?: string
  folder: string
  templateId: string | null
  defaultPriority: MailPriority
  enabled: boolean
  replyEnabled: boolean
  replyToAddress: string | null
  /** 可信认证服务器标识（authserv-id） */
  trustedAuthservId: string | null
}

export type MailOutcome = "created" | "commented" | "ignored"

/** GET /:id/log 的一行（ProcessedInboundMail） */
export interface InboundMailLogEntry {
  id: string
  outcome: MailOutcome
  subject: string | null
  fromAddr: string | null
  reason: string | null
  ticketId: string | null
  createdAt: string
}

export interface PollStats {
  created: number
  commented: number
  ignored: number
}

/** GET /api/templates 只取下拉需要的两列 */
export interface TicketTemplateOption {
  id: string
  name: string
}

export const inboundKeys = {
  list: ["inbound-mailboxes"] as const,
  log: (id: string) => ["inbound-mail-log", id] as const,
  templates: ["ticket-templates", "options"] as const,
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

// ── 收件邮箱 ──

export async function fetchInboundMailboxes(): Promise<InboundMailboxesResult> {
  const { ok, status, data, raw } = await apiJson<InboundMailbox[]>("/api/inbound-mailboxes")
  if (status === 402 || status === 403) {
    return { items: null, forbidden: errorMessage(raw, String(status)) }
  }
  if (!ok || data === null) {
    throw new Error(errorMessage(raw, "GET /api/inbound-mailboxes 失败"))
  }
  return { items: data, forbidden: null }
}

export function useInboundMailboxes(initialData?: InboundMailboxesResult) {
  return useQuery({
    queryKey: inboundKeys.list,
    queryFn: fetchInboundMailboxes,
    initialData,
  })
}

function useInvalidateMailboxes() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: inboundKeys.list })
}

export function useSaveInboundMailbox() {
  const invalidate = useInvalidateMailboxes()
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & Partial<InboundMailboxInput>) =>
      id
        ? mutate<InboundMailbox>(`/api/inbound-mailboxes/${id}`, "PATCH", input)
        : mutate<InboundMailbox>("/api/inbound-mailboxes", "POST", input),
    onSettled: invalidate,
  })
}

export function useDeleteInboundMailbox() {
  const invalidate = useInvalidateMailboxes()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`/api/inbound-mailboxes/${id}`, "DELETE"),
    onSettled: invalidate,
  })
}

/** 连接失败后端回 400 带 message，mutate 抛成 Error，面板直接 toast */
export function useTestInboundMailbox() {
  return useMutation({
    mutationFn: (id: string) =>
      mutate<{ total: number }>(`/api/inbound-mailboxes/${id}/test`, "POST"),
  })
}

/** 失败原因同时落在 lastError 上，成功失败都刷新列表让它显示出来 */
export function usePollInboundMailbox() {
  const invalidate = useInvalidateMailboxes()
  return useMutation({
    mutationFn: (id: string) =>
      mutate<PollStats>(`/api/inbound-mailboxes/${id}/poll`, "POST"),
    onSettled: invalidate,
  })
}

// ── 处理记录 ──

export function fetchInboundMailLog(id: string): Promise<InboundMailLogEntry[]> {
  return get<InboundMailLogEntry[]>(`/api/inbound-mailboxes/${id}/log`)
}

export function useInboundMailLog(id: string | null) {
  return useQuery({
    queryKey: inboundKeys.log(id ?? ""),
    queryFn: () => fetchInboundMailLog(id as string),
    enabled: id !== null,
  })
}

// ── 工单模板下拉 ──

export function fetchTemplateOptions(): Promise<TicketTemplateOption[]> {
  return get<{ items: TicketTemplateOption[] }>("/api/templates").then(
    (data) => data.items ?? []
  )
}

export function useTemplateOptions(enabled = true) {
  return useQuery({
    queryKey: inboundKeys.templates,
    queryFn: fetchTemplateOptions,
    enabled,
  })
}
