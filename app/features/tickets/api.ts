// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 工单数据层。页面只跟这里打交道，不直接写 fetch。
 *
 * 状态机不在这里重写一份，直接引后端那个纯函数模块（server/services/ticket-state-machine.ts）。
 * why 跨目录引：状态流转规则只能有一处真源。前端复制一份的下场是后端加了个状态、
 * 前端还按旧表判断，用户拖了卡片才被 400 打回来。那个模块零依赖、纯 TypeScript，
 * 打包进前端没有副作用。改它的人请保持零依赖。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"
import {
  TICKET_STATUSES,
  type TicketStatus,
} from "../../../server/services/ticket-state-machine"

export { TICKET_STATUSES, type TicketStatus }
export {
  canTransition,
  VALID_TRANSITIONS,
} from "../../../server/services/ticket-state-machine"

export type TicketPriority = "P1" | "P2" | "P3" | "P4"
export type TicketSource = "SIEM" | "MANUAL" | "API" | "CUSTOMER"

/** 工单的 SLA 状态是一坨 JSON，只挑界面用得上的字段 */
export interface TicketSla {
  breached?: boolean
  breachedNodes?: string[]
  firstResponseDue?: string | null
  firstResponseAt?: string | null
  resolveDue?: string | null
  resolvedAt?: string | null
  closeDue?: string | null
  closedAt?: string | null
  pausedAt?: string | null
  slaRuleName?: string | null
}

export interface TicketAssignee {
  id: string
  name: string
  avatar: string | null
}

/** 列表接口返回的工单。详情接口在此基础上还带 timeline、comments 等关联 */
export interface Ticket {
  id: string
  tenantId: string
  ticketNumber: string
  title: string
  description: string
  source: TicketSource
  priority: TicketPriority
  status: TicketStatus
  assignmentGroup: string | null
  assigneeId: string | null
  assignee?: TicketAssignee | null
  category: string | null
  subcategory: string | null
  tags: string[]
  currentLevel: string | null
  customerName: string | null
  relatedAlertIds: string[]
  assetIds: string[]
  slaStatus: TicketSla | null
  aiSummary: string | null
  resolvedAt: string | null
  /** 结案码：结案时必选；旧数据与未结案的单为空 */
  closureCode?: ClosureCode | null
  closureNote?: string | null
  createdAt: string
  updatedAt: string
}

// 结案码只有 server/domain/enums.ts 一份。界面只让人选 HUMAN_CLOSURE_CODES，AUTO_* 只显示
export { CLOSURE_CODES, HUMAN_CLOSURE_CODES } from "../../../server/domain/enums"
import type {
  ClosureCodeValue as ClosureCode,
  HumanClosureCodeValue as HumanClosureCode,
} from "../../../server/domain/enums"
export type { ClosureCode, HumanClosureCode }

/** 去这两个状态要带结案码（与 server/services/closure.ts decideClosure 同口径） */
export function needsClosure(status: TicketStatus): boolean {
  return status === "RESOLVED" || status === "CLOSED"
}

export interface ClosurePayload {
  closureCode: HumanClosureCode
  closureNote?: string
}

export interface TicketListResult {
  items: Ticket[]
  total: number
  page: number
  limit: number
  totalPages: number
}

// ── 详情接口带出来的关联 ──

export interface TicketComment {
  id: string
  content: string
  authorId: string | null
  authorName: string | null
  isInternal: boolean
  createdAt: string
}

export interface TicketAttachment {
  id: string
  filename: string
  mimeType: string
  size: number
  uploadedByName: string | null
  createdAt: string
}

export interface TicketEscalation {
  id: string
  fromLevel: string
  toLevel: string
  reason: string
  isAutomatic: boolean
  slaNode: string | null
  createdAt: string
}

// 关联类型只有 server/domain/enums.ts 一份，直接引；下拉顺序按服务端定义
export { RELATION_TYPES } from "../../../server/domain/enums"
import type { RelationType } from "../../../server/domain/enums"
export type { RelationType }

export interface TicketRelation {
  id: string
  relationType: RelationType
  targetTicket: {
    id: string
    ticketNumber: string
    title: string
    status: TicketStatus
  }
}

export interface TicketTimelineEntry {
  id: string
  action: string
  description: string
  performedByName: string | null
  metadata: Record<string, unknown> | null
  isAutomatic: boolean
  createdAt: string
}

/**
 * 邮件回信落成的评论 → 发件地址。评论表没有来源列，来源记在 EMAIL_REPLIED 时间线的 metadata 里
 * （server/services/inbound-mail.ts）；按 commentId 对回评论。
 */
export function emailSourcesOf(timeline: TicketTimelineEntry[] | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const entry of timeline ?? []) {
    if (entry.action !== "EMAIL_REPLIED") continue
    const commentId = entry.metadata?.commentId
    const from = entry.metadata?.from
    if (typeof commentId === "string") out[commentId] = typeof from === "string" ? from : ""
  }
  return out
}

/** GET /api/tickets/:id 的 mailReply（server/services/mail-reply.ts MailReplyHint） */
export interface MailReplyHint {
  to: string
  /** 发件人认证：fail 可能是伪造；unverifiable 收件箱没配可信认证服务器，无法验证 */
  senderAuth: "pass" | "fail" | "unverifiable"
  /** 不会发：收件箱推不出 Reply-To */
  blocked: "no-reply-to" | null
}

export type MailReplyStatus = "sent" | "failed"

/**
 * 对外评论 → 邮件回复结果。出站回信的结果记在 EMAIL_REPLY_SENT / EMAIL_REPLY_FAILED 时间线的
 * metadata.commentId 上（server/services/mail-reply.ts）。同一评论两条都有时以「已发送」为准
 */
export function mailReplyStatusOf(timeline: TicketTimelineEntry[] | undefined): Record<string, MailReplyStatus> {
  const out: Record<string, MailReplyStatus> = {}
  for (const entry of timeline ?? []) {
    const commentId = entry.metadata?.commentId
    if (typeof commentId !== "string") continue
    if (entry.action === "EMAIL_REPLY_SENT") out[commentId] = "sent"
    else if (entry.action === "EMAIL_REPLY_FAILED" && out[commentId] !== "sent") out[commentId] = "failed"
  }
  return out
}

/** 套用到工单上的剧本快照，存在 ticket.customFields.playbookRun */
export interface PlaybookRun {
  playbookId: string
  title: string
  appliedAt: string
  appliedByName?: string
  steps: { title: string; description?: string; done: boolean }[]
}

/** 关联告警，带原始载荷，原始日志面板展平它 */
export interface RelatedAlert {
  id: string
  alertId: string
  sourcePlatform: string
  title: string
  severity: string
  rawPayload: unknown
  alertTime: string
  /** SIEM 回写（目前只有 Splunk ES）：SignalDesk 是否已把对应 notable 关掉 / 最近一次回写错误 */
  closedInSiem?: boolean
  closedInSiemAt?: string | null
  siemCloseError?: string | null
}

/** GET /api/tickets/:id，在列表行之上带出处置全过程 */
export interface TicketDetail extends Ticket {
  /** role 用来判断报单人是不是客户（评论框据此提示「客户看不到」） */
  createdBy: { id: string; name: string; role?: string } | null
  comments: TicketComment[]
  attachments: TicketAttachment[]
  escalations: TicketEscalation[]
  relations: TicketRelation[]
  /** 指向查看人可见范围外工单的关联条数（这些不在 relations 里） */
  hiddenRelationCount?: number
  timeline: TicketTimelineEntry[]
  relatedAlerts: RelatedAlert[]
  rawPayload: unknown
  customFields: ({ playbookRun?: PlaybookRun } & Record<string, unknown>) | null
  aiSummaryGeneratedAt: string | null
  /** 外部发件人邮件建单的单子：对外评论会邮件发给这个地址（server/services/mail-reply.ts）。null = 不发 */
  mailReply?: MailReplyHint | null
}

export interface TicketWorklog {
  id: string
  userId: string
  userName: string
  minutes: number
  note: string | null
  workedAt: string
  createdAt: string
}

export interface TicketWatcher {
  id: string
  userId: string
  addedById: string | null
  createdAt: string
  user: { id: string; name: string; email: string; role: string }
}

export interface TicketFacets {
  /** 工单与告警分类的并集，各带各的计数。作用域切换器用它，工单页与告警页共用 */
  categories: { name: string; ticketCount: number; alertCount: number }[]
  groups: { name: string; ticketCount: number }[]
}

export interface TicketListParams {
  page?: number
  limit?: number
  status?: string
  priority?: string
  assigneeId?: string
  /** 只看该用户创建的，服务门户「我提交的工单」 */
  createdById?: string
  unassigned?: boolean
  favorited?: boolean
  slaBreached?: boolean
  source?: string
  category?: string
  search?: string
  sortBy?: string
  sortOrder?: "asc" | "desc"
}

export function ticketSearchParams(params: TicketListParams): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue
    // 后端的布尔筛选收的是字符串 'true'，false 一律不传而不是传 'false'，
    // 传了会被当成「显式要求非收藏」，而后端并没有这条分支
    if (typeof value === "boolean") {
      if (value) query.set(key, "true")
      continue
    }
    query.set(key, String(value))
  }
  return query.toString()
}

export const ticketKeys = {
  all: ["tickets"] as const,
  list: (params: TicketListParams) => ["tickets", "list", params] as const,
  detail: (id: string) => ["ticket", id] as const,
  worklogs: (id: string) => ["ticket", id, "worklogs"] as const,
  watchers: (id: string) => ["ticket", id, "watchers"] as const,
  facets: () => ["tickets", "facets"] as const,
}

/** 带响应状态码的读取错误：路由 loader 按 status 判 404，不再匹配报错文案 */
export class ApiGetError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message)
    this.name = "ApiGetError"
  }
}

async function get<T>(path: string): Promise<T> {
  const { ok, status, data, raw } = await apiJson<T>(path)
  if (!ok || data === null) {
    throw new ApiGetError(
      raw?.error?.message || raw?.message || `GET ${path} 失败`,
      status
    )
  }
  return data
}

/**
 * 看板一次取这么多，不分页。
 *
 * why 不做无限滚动：看板的用处是「一眼看完在手的活」，七栏装到两百张已经远超
 * 一屏能读的量。真要按几千张干活的人用表格视图，那边有分页、排序和导出。
 */
export const BOARD_LIMIT = 200

/** 看板的查询参数。路由 loader 与组件必须用同一份，否则 initialData 对不上 queryKey */
export function boardQueryParams(
  scope?: string,
  assigneeId?: string
): TicketListParams {
  return {
    limit: BOARD_LIMIT,
    category: scope,
    assigneeId,
    sortBy: "updatedAt",
    sortOrder: "desc",
  }
}

/** 表格视图的默认查询参数。必须跟 TicketTable 的初始 state 逐字对上，
 *  否则 loader 预取的那一页跟组件第一次要的那一页 queryKey 不同，白取一次 */
export function tableQueryParams(
  scope?: string,
  assigneeId?: string
): TicketListParams {
  return {
    page: 1,
    limit: 25,
    category: scope,
    assigneeId,
    sortBy: "createdAt",
    sortOrder: "desc",
  }
}

/**
 * 仪表盘升级队列的查询参数。
 *
 * 未结案的五个状态显式列出来：后端没有「只要未结案」这个参数，而 slaBreached
 * 不排除已解决与已关闭，不带状态会把处置完的旧账也算进队列。
 * 组件与 loader 必须用同一份，否则预取的数据跟组件要的 queryKey 对不上。
 */
export const ESCALATION_QUEUE_PARAMS: TicketListParams = {
  slaBreached: true,
  status: "NEW,TRIAGE,IN_PROGRESS,PENDING,REOPENED",
  limit: 10,
  sortBy: "priority",
  sortOrder: "asc",
}

/** 给路由 loader 用的裸函数版本。SSR 期间没有 React，用不了 hook */
export function fetchTicketList(
  params: TicketListParams
): Promise<TicketListResult> {
  return get<TicketListResult>(`/api/tickets?${ticketSearchParams(params)}`)
}

export function useTickets(
  params: TicketListParams,
  initialData?: TicketListResult
) {
  return useQuery({
    queryKey: ticketKeys.list(params),
    queryFn: () => fetchTicketList(params),
    initialData,
  })
}

/** 给详情页路由 loader 用的裸函数版本 */
export function fetchTicketDetail(id: string): Promise<TicketDetail> {
  return get<TicketDetail>(`/api/tickets/${id}`)
}

export function useTicket(id: string | null, initialData?: TicketDetail) {
  return useQuery({
    queryKey: ticketKeys.detail(id ?? ""),
    queryFn: () => fetchTicketDetail(id ?? ""),
    enabled: Boolean(id),
    initialData,
  })
}

export function useTicketFacets() {
  return useQuery({
    queryKey: ticketKeys.facets(),
    queryFn: () => get<TicketFacets>("/api/tickets/facets"),
    // 分类不会一分钟变一次，别让每次进页面都多打一个请求
    staleTime: 5 * 60_000,
  })
}

export interface AssignableUser {
  id: string
  name: string
  email: string
  role: string
  avatar: string | null
  status?: string
}

/** 客户联系人与停用账号后端本来就拒绝指派（assertAssigneeInTenant），列表里就不该出现 */
export function fetchAssignableUsers(): Promise<AssignableUser[]> {
  return get<{ items: AssignableUser[] }>("/api/users?limit=100").then((data) =>
    (data.items ?? []).filter((u) => u.role !== "CUSTOMER_USER" && (u.status ?? "ACTIVE") === "ACTIVE")
  )
}

/** 可指派的人。新建与指派两个地方都要用，取一次缓存久一点 */
export function useAssignableUsers(initialData?: AssignableUser[]) {
  return useQuery({
    queryKey: ["users", "assignable"],
    queryFn: fetchAssignableUsers,
    staleTime: 5 * 60_000,
    initialData,
  })
}

// 导出给 app/ee 的工单扩展（如手动升级）复用同一套写请求与回源口径
export async function mutate<T>(
  path: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: unknown
): Promise<T | null> {
  // apiJson 已经把非 JSON 错误体（代理 502 的 HTML、网关超时页）吞成 raw=null，
  // 这里别再自己 JSON.parse，否则 toast 里就是一句 SyntaxError
  const { ok, data, raw: parsed } = await apiJson<T>(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!ok) {
    // 后端的业务错误都带 error.message，比 HTTP 状态码可读得多，
    // 非法状态流转返回的就是这一条，要原样端给用户
    throw new Error(
      parsed?.error?.message || parsed?.message || `${method} ${path} 失败`
    )
  }
  return data
}

export function useUpdateTicketStatus() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      id,
      status,
      reason,
      closure,
    }: {
      id: string
      status: TicketStatus
      reason?: string
      /** 去 RESOLVED / CLOSED 时必带（RESOLVED → CLOSED 且已有结案码可省） */
      closure?: ClosurePayload
    }) =>
      mutate<Ticket>(`/api/tickets/${id}/status`, "PATCH", {
        status,
        reason,
        ...(closure ?? {}),
      }),
    // 详情 key 是 ["ticket", id]，不在 ticketKeys.all 之下，得单独刷；否则详情页
    // 的状态徽章、可转换列表只能靠 SSE 兜底，断线时第二次转换会带旧 from 被 400
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({ queryKey: ticketKeys.all })
      queryClient.invalidateQueries({ queryKey: ticketKeys.detail(variables.id) })
    },
  })
}

export function useUpdateTicket() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...patch }: { id: string } & Partial<Ticket>) =>
      mutate<Ticket>(`/api/tickets/${id}`, "PATCH", patch),
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({ queryKey: ticketKeys.all })
      queryClient.invalidateQueries({
        queryKey: ticketKeys.detail(variables.id),
      })
    },
  })
}

export interface CreateTicketInput {
  title: string
  description: string
  priority: TicketPriority
  source?: TicketSource
  category?: string
  assigneeId?: string
}

export function useCreateTicket() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateTicketInput) =>
      mutate<Ticket>("/api/tickets", "POST", input),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ticketKeys.all })
    },
  })
}

export function useDeleteTicket() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`/api/tickets/${id}`, "DELETE"),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ticketKeys.all })
    },
  })
}

// ── 详情抽屉的七个子面板 ──

/** 面板里的每一笔写操作都让详情回源；列表行上的计数（评论数等）也跟着刷 */
export function useInvalidateDetail(id: string) {
  const queryClient = useQueryClient()
  return () => {
    queryClient.invalidateQueries({ queryKey: ticketKeys.detail(id) })
    queryClient.invalidateQueries({ queryKey: ticketKeys.all })
  }
}

export function useAddComment(ticketId: string) {
  const invalidate = useInvalidateDetail(ticketId)
  return useMutation({
    mutationFn: (input: {
      content: string
      isInternal: boolean
      mentions: string[]
      mentionUserIds?: string[]
    }) =>
      mutate<TicketComment>(`/api/tickets/${ticketId}/comments`, "POST", input),
    onSettled: invalidate,
  })
}

/** 附件走 multipart，不能经 mutate() 的 JSON 通道 */
export function useUploadAttachment(ticketId: string) {
  const invalidate = useInvalidateDetail(ticketId)
  return useMutation({
    mutationFn: async (file: File) => {
      const body = new FormData()
      body.append("file", file)
      const res = await apiFetch(`/api/tickets/${ticketId}/attachments`, {
        method: "POST",
        body,
      })
      const parsed = await res.json().catch(() => null)
      if (!res.ok) {
        throw new Error(parsed?.error?.message || parsed?.message || "上传失败")
      }
      return parsed?.data as TicketAttachment
    },
    onSettled: invalidate,
  })
}

export function useDeleteAttachment(ticketId: string) {
  const invalidate = useInvalidateDetail(ticketId)
  return useMutation({
    mutationFn: (attachmentId: string) =>
      mutate<null>(`/api/tickets/${ticketId}/attachments/${attachmentId}`, "DELETE"),
    onSettled: invalidate,
  })
}

export function attachmentDownloadUrl(ticketId: string, attachmentId: string) {
  return `/api/tickets/${ticketId}/attachments/${attachmentId}/download`
}

export function useWorklogs(ticketId: string | null) {
  return useQuery({
    queryKey: ticketKeys.worklogs(ticketId ?? ""),
    queryFn: () =>
      get<{ items: TicketWorklog[]; totalMinutes: number }>(
        `/api/tickets/${ticketId}/worklogs`
      ),
    enabled: Boolean(ticketId),
  })
}

export function useAddWorklog(ticketId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { minutes: number; note?: string; workedAt?: string }) =>
      mutate<TicketWorklog>(`/api/tickets/${ticketId}/worklogs`, "POST", input),
    // 工时会进详情的时间线，详情也要回源
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ticketKeys.worklogs(ticketId) })
      queryClient.invalidateQueries({ queryKey: ticketKeys.detail(ticketId) })
    },
  })
}

export function useDeleteWorklog(ticketId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (worklogId: string) =>
      mutate<null>(`/api/tickets/${ticketId}/worklogs/${worklogId}`, "DELETE"),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ticketKeys.worklogs(ticketId) })
      queryClient.invalidateQueries({ queryKey: ticketKeys.detail(ticketId) })
    },
  })
}

export function useWatchers(ticketId: string | null) {
  return useQuery({
    queryKey: ticketKeys.watchers(ticketId ?? ""),
    queryFn: () => get<TicketWatcher[]>(`/api/tickets/${ticketId}/watchers`),
    enabled: Boolean(ticketId),
  })
}

export function useAddWatcher(ticketId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (userId: string) =>
      mutate<TicketWatcher>(`/api/tickets/${ticketId}/watchers`, "POST", { userId }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ticketKeys.watchers(ticketId) })
    },
  })
}

export function useRemoveWatcher(ticketId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (userId: string) =>
      mutate<null>(`/api/tickets/${ticketId}/watchers/${userId}`, "DELETE"),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ticketKeys.watchers(ticketId) })
    },
  })
}

/** 关联搜索：输入两个字符以上才打接口，跟旧页一样 */
export function useTicketSearch(search: string, excludeId: string) {
  const q = search.trim()
  return useQuery({
    queryKey: ["tickets", "relation-search", q] as const,
    enabled: q.length >= 2,
    queryFn: () =>
      fetchTicketList({ search: q, limit: 8 }).then((data) =>
        data.items.filter((item) => item.id !== excludeId)
      ),
  })
}

export function useAddRelation(ticketId: string) {
  const invalidate = useInvalidateDetail(ticketId)
  return useMutation({
    mutationFn: (input: { targetTicketId: string; relationType: RelationType }) =>
      mutate<TicketRelation>(`/api/tickets/${ticketId}/relations`, "POST", input),
    onSettled: invalidate,
  })
}

export function useRemoveRelation(ticketId: string) {
  const invalidate = useInvalidateDetail(ticketId)
  return useMutation({
    mutationFn: (relationId: string) =>
      mutate<null>(`/api/tickets/${ticketId}/relations/${relationId}`, "DELETE"),
    onSettled: invalidate,
  })
}

export interface AiAnalysisResult {
  content: string
  model: string
  tokensUsed: number
  durationMs: number
}

/** 大模型一轮要跑几十秒，超时放到两分钟 */
export function useAiAnalyze(ticketId: string) {
  const invalidate = useInvalidateDetail(ticketId)
  return useMutation({
    mutationFn: async () => {
      const res = await apiFetch(`/api/tickets/${ticketId}/ai-analyze`, {
        method: "POST",
        signal: AbortSignal.timeout(120_000),
      })
      const parsed = await res.json().catch(() => null)
      if (!res.ok) {
        throw new Error(parsed?.error?.message || parsed?.message || "AI 分析失败")
      }
      return parsed?.data as AiAnalysisResult
    },
    onSettled: invalidate,
  })
}

// ── 剧本、结案报告 ──

export interface PublishedPlaybook {
  id: string
  title: string
  steps?: unknown[]
}

/** 只在打开选择器时取，已发布的剧本不会一分钟变一次 */
export function usePublishedPlaybooks(enabled: boolean) {
  return useQuery({
    queryKey: ["playbooks", "published"] as const,
    enabled,
    staleTime: 5 * 60_000,
    queryFn: () =>
      get<{ items: PublishedPlaybook[] }>("/api/playbooks?status=PUBLISHED&limit=100").then(
        (data) => data.items ?? []
      ),
  })
}

export function useApplyPlaybook(ticketId: string) {
  const invalidate = useInvalidateDetail(ticketId)
  return useMutation({
    mutationFn: (playbookId: string) =>
      mutate<TicketDetail>(`/api/tickets/${ticketId}/playbook`, "POST", { playbookId }),
    onSettled: invalidate,
  })
}

/** 勾选要即时反馈：先改缓存里的 done，失败再回滚 */
export function useTogglePlaybookStep(ticketId: string) {
  const queryClient = useQueryClient()
  const key = ticketKeys.detail(ticketId)
  return useMutation({
    mutationFn: (input: { index: number; done: boolean }) =>
      mutate<TicketDetail>(`/api/tickets/${ticketId}/playbook/step`, "PATCH", input),
    onMutate: async ({ index, done }) => {
      await queryClient.cancelQueries({ queryKey: key })
      const prev = queryClient.getQueryData<TicketDetail>(key)
      queryClient.setQueryData<TicketDetail>(key, (old) => {
        const run = old?.customFields?.playbookRun
        if (!old || !run) return old
        return {
          ...old,
          customFields: {
            ...old.customFields,
            playbookRun: {
              ...run,
              steps: run.steps.map((step, i) => (i === index ? { ...step, done } : step)),
            },
          },
        }
      })
      return { prev }
    },
    onError: (_error, _input, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(key, ctx.prev)
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: key })
    },
  })
}

export function useRemovePlaybook(ticketId: string) {
  const invalidate = useInvalidateDetail(ticketId)
  return useMutation({
    mutationFn: () => mutate<TicketDetail>(`/api/tickets/${ticketId}/playbook`, "DELETE"),
    onSettled: invalidate,
  })
}

/** AI 结案报告草稿，跟 ai-analyze 一样给两分钟 */
export function useClosingReport(ticketId: string) {
  return useMutation({
    mutationFn: async () => {
      const res = await apiFetch(`/api/tickets/${ticketId}/closing-report`, {
        method: "POST",
        signal: AbortSignal.timeout(120_000),
      })
      const parsed = await res.json().catch(() => null)
      if (!res.ok) {
        throw new Error(parsed?.error?.message || parsed?.message || "生成结案报告失败")
      }
      return parsed?.data as AiAnalysisResult
    },
  })
}
