// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 值班数据层：值班表、覆盖、日历、呼叫、交接班（/api/oncall，见 server/routes/oncall.ts）。
 * 写法照 ../automation/alert-policies/api.ts：列表 403 降级成说明，写请求统一 mutate。
 * SSE 的 ONCALL_CHANGED 刷掉整个 ["oncall"] 前缀（app/hooks/use-sse.ts）。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"

export const ROTATION_TYPES = ["DAILY", "WEEKLY", "CUSTOM"] as const
export type RotationType = (typeof ROTATION_TYPES)[number]
export const PAGE_PRIORITIES = ["P1", "P2", "P3", "P4"] as const

/** 同 server/services/oncall/rotation.ts */
export interface Rotation {
  type: RotationType
  startDate: string
  handoffTime: string
  handoffWeekday?: number
  shiftHours?: number
}

export interface OnCallLayer {
  id: string
  name: string
  level: number
  rotation: Rotation
  participants: string[]
}

export interface PagingConfig {
  enabled: boolean
  priorities: Array<(typeof PAGE_PRIORITIES)[number]>
  ackTimeoutMinutes: number
  repeats: number
  channels: { inApp: boolean; email: boolean; telegram: boolean }
}

export interface CurrentLayer {
  layerId: string
  layerName: string
  level: number
  /** 实际在岗的人（同层顺延后） */
  userId: string | null
  userName: string | null
  /** 排班上原本该谁（停用时与 userId 不同） */
  scheduledUserId: string | null
  /** 整层都没有在职的人时为 false */
  available: boolean
  /** userId 是顺延来的，不是排班上那个人 */
  fallback: boolean
  source: "ROTATION" | "OVERRIDE" | null
  start: string | null
  end: string | null
}

export interface OnCallSchedule {
  id: string
  name: string
  description: string | null
  timezone: string
  groupName: string | null
  isDutyManager: boolean
  /** 此刻生效那一版的层 */
  layers: OnCallLayer[]
  /** 已保存、还没生效的新版（默认下一交接时刻生效） */
  upcoming: { effectiveFrom: string; timezone: string; layers: OnCallLayer[] } | null
  paging: PagingConfig
  handoverEnabled: boolean
  isActive: boolean
  createdAt: string
  current: CurrentLayer[]
}

export type ScheduleInput = Partial<
  Pick<OnCallSchedule, "name" | "description" | "timezone" | "groupName" | "isDutyManager" | "layers" | "paging" | "handoverEnabled" | "isActive">
> & {
  /** 改层 / 时区什么时候生效：默认下一个交接时刻 */
  effective?: "NEXT_HANDOFF" | "NOW"
}

export interface CalendarSegment {
  layerId: string
  userId: string | null
  userName: string | null
  start: string
  end: string
  source: "ROTATION" | "OVERRIDE"
  overrideId: string | null
}

export interface CalendarData {
  from: string
  to: string
  timezone: string
  layers: Array<{ id: string; name: string; level: number }>
  segments: CalendarSegment[]
}

export interface OnCallOverride {
  id: string
  scheduleId: string
  layerId: string
  userId: string
  userName: string | null
  startsAt: string
  endsAt: string
  reason: string | null
  createdById: string | null
  createdByName: string | null
}

export type PageStatus = "OPEN" | "ACKED" | "RESOLVED" | "EXHAUSTED" | "CANCELLED"

export interface PageHistoryEntry {
  at: string
  stage: number
  level: number | null
  attempt: number
  userId: string | null
  userName: string | null
  channels?: { inApp?: boolean; email?: boolean; telegram?: boolean }
  event: string
  note?: string
}

export interface OnCallPage {
  id: string
  ticketId: string | null
  scheduleId: string | null
  source: "NEW_TICKET" | "ESCALATION_POLICY" | "MANUAL"
  /** 看不到这张工单（又没被这次呼叫呼过）时为 null */
  title: string | null
  visible: boolean
  /** 这次呼叫呼过我 */
  mine: boolean
  priority: string | null
  status: PageStatus
  stage: number
  attempt: number
  nextActionAt: string | null
  targetUserId: string | null
  targetUserName: string | null
  ackedAt: string | null
  ackedByName: string | null
  ackVia: string | null
  mttaSeconds: number | null
  history: PageHistoryEntry[]
  createdAt: string
}

export interface PageStats {
  days: number
  total: number
  acked: number
  open: number
  exhausted: number
  mttaMedianSeconds: number | null
  mttaAvgSeconds: number | null
}

export type HandoverStatus = "OPEN" | "SUBMITTED" | "ACCEPTED"

export interface SnapshotTicket {
  id: string
  ticketNumber: string
  title: string
  priority: string
  status: string
  assigneeName: string | null
  slaNode?: string
  slaDue?: string | null
  breached?: boolean
}

export interface HandoverSnapshot {
  generatedAt: string
  scope: { groupName: string | null }
  newTickets: { total: number; items: SnapshotTicket[] }
  openTickets: { total: number; items: SnapshotTicket[] }
  slaRisk: { total: number; items: SnapshotTicket[] }
  pendingApprovals: { total: number; items: Array<{ id: string; title: string; type: string; requestedByName: string; createdAt: string }> }
  activeActions: {
    total: number
    items: Array<{ id: string; ticketId: string; targetLabel: string; status: string; actionKey: string; rollbackAt: string | null }>
  }
  pages: { total: number; acked: number; unacked: number; mttaAvgSeconds: number | null }
}

/** 呼叫详情：被呼过的人即使不在工单的记录范围里也能看到这张单的只读摘要 */
export interface OnCallPageDetail extends Omit<OnCallPage, "visible"> {
  ticket: {
    id: string
    ticketNumber: string
    title: string
    priority: string
    status: string
    assignmentGroup: string | null
    assigneeName: string | null
    description: string
    createdAt: string
  } | null
}

export interface HandoverSummary {
  id: string
  scheduleId: string
  layerId: string
  shiftStart: string
  shiftEnd: string
  fromUserId: string | null
  fromUserName: string | null
  toUserId: string | null
  toUserName: string | null
  status: HandoverStatus
  /** 巡检停过、交接时刻过去一阵子才补建的 */
  backfilled: boolean
  submittedAt: string | null
  acceptedAt: string | null
  acceptedByName: string | null
  createdAt: string
  /** 所属值班表的名字（含已软删的表；表被彻底删掉时为 null） */
  scheduleName: string | null
  scheduleDeleted: boolean
}

export interface Handover extends HandoverSummary {
  snapshot: HandoverSnapshot
  notes: string | null
  aiSummary: string | null
  aiSummaryAt: string | null
  submittedByName: string | null
  acceptNote: string | null
  /** 按我的可见范围滤掉的条目数 */
  hiddenCount: number
}

export interface Listed<T> {
  items: T[] | null
  forbidden: string | null
}

const BASE = "/api/oncall"

export const oncallKeys = {
  all: ["oncall"] as const,
  now: ["oncall", "now"] as const,
  schedules: ["oncall", "schedules"] as const,
  calendar: (id: string, from: string, to: string) => ["oncall", "calendar", id, from, to] as const,
  overrides: (id: string) => ["oncall", "overrides", id] as const,
  pages: (status: "OPEN" | "ALL", mine: boolean) => ["oncall", "pages", status, mine] as const,
  stats: (days: number) => ["oncall", "stats", days] as const,
  handovers: (scheduleId?: string) => ["oncall", "handovers", scheduleId ?? "all"] as const,
  handover: (id: string) => ["oncall", "handover", id] as const,
  page: (id: string) => ["oncall", "page", id] as const,
}

async function get<T>(path: string): Promise<T> {
  const { ok, data, raw } = await apiJson<T>(path)
  if (!ok || data === null) throw new Error(raw?.error?.message || raw?.message || `GET ${path} failed`)
  return data
}

async function list<T>(path: string): Promise<Listed<T>> {
  const { ok, status, data, raw } = await apiJson<T[]>(path)
  if (status === 402 || status === 403) {
    return { items: null, forbidden: raw?.error?.message || raw?.message || String(status) }
  }
  if (!ok || data === null) throw new Error(raw?.error?.message || raw?.message || `GET ${path} failed`)
  return { items: data, forbidden: null }
}

async function mutate<T>(path: string, method: "POST" | "PATCH" | "DELETE", body?: unknown): Promise<T | null> {
  const res = await apiFetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let parsed: { data?: unknown; error?: { message?: string }; message?: string } | null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  if (!res.ok) throw new Error(parsed?.error?.message || parsed?.message || `${method} ${path} failed`)
  return (parsed?.data ?? null) as T | null
}

function useInvalidateOnCall() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: oncallKeys.all })
}

// ========== 当前值班 / 值班表 ==========

export interface OnCallNow {
  at: string
  /** 到点 2 分钟以上还没推进的呼叫数：> 0 说明值班巡检停摆 */
  overduePages: number
  schedules: OnCallSchedule[]
}

export function fetchOnCallNow() {
  return get<OnCallNow>(`${BASE}/now`)
}

export function useOnCallNow(initialData?: OnCallNow) {
  // 交接时刻会换人：没有事件也每分钟自己刷一次
  return useQuery({ queryKey: oncallKeys.now, queryFn: fetchOnCallNow, initialData, refetchInterval: 60_000 })
}

export function fetchSchedules() {
  return list<OnCallSchedule>(`${BASE}/schedules`)
}

export function useSchedules(initialData?: Listed<OnCallSchedule>) {
  return useQuery({ queryKey: oncallKeys.schedules, queryFn: fetchSchedules, initialData })
}

export function useSaveSchedule() {
  const invalidate = useInvalidateOnCall()
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & ScheduleInput) =>
      id
        ? mutate<OnCallSchedule>(`${BASE}/schedules/${id}`, "PATCH", input)
        : mutate<OnCallSchedule>(`${BASE}/schedules`, "POST", input),
    onSettled: invalidate,
  })
}

export function useDeleteSchedule() {
  const invalidate = useInvalidateOnCall()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`${BASE}/schedules/${id}`, "DELETE"),
    onSettled: invalidate,
  })
}

export function useCalendar(scheduleId: string | null, from: string, to: string) {
  return useQuery({
    queryKey: oncallKeys.calendar(scheduleId ?? "", from, to),
    queryFn: () => get<CalendarData>(`${BASE}/schedules/${scheduleId}/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    enabled: !!scheduleId,
  })
}

// ========== 覆盖 ==========

export function useOverrides(scheduleId: string | null) {
  return useQuery({
    queryKey: oncallKeys.overrides(scheduleId ?? ""),
    queryFn: () => get<OnCallOverride[]>(`${BASE}/schedules/${scheduleId}/overrides`),
    enabled: !!scheduleId,
  })
}

export function useCreateOverride() {
  const invalidate = useInvalidateOnCall()
  return useMutation({
    mutationFn: ({ scheduleId, ...input }: { scheduleId: string; layerId: string; userId: string; startsAt: string; endsAt: string; reason?: string | null }) =>
      mutate<OnCallOverride>(`${BASE}/schedules/${scheduleId}/overrides`, "POST", input),
    onSettled: invalidate,
  })
}

export function useDeleteOverride() {
  const invalidate = useInvalidateOnCall()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`${BASE}/overrides/${id}`, "DELETE"),
    onSettled: invalidate,
  })
}

// ========== 呼叫 ==========

export function fetchPages(status: "OPEN" | "ALL", mine: boolean) {
  return get<OnCallPage[]>(`${BASE}/pages?status=${status}${mine ? "&mine=1" : ""}`)
}

export function usePages(status: "OPEN" | "ALL", mine = false) {
  return useQuery({ queryKey: oncallKeys.pages(status, mine), queryFn: () => fetchPages(status, mine) })
}

export function usePageStats(days = 30) {
  return useQuery({ queryKey: oncallKeys.stats(days), queryFn: () => get<PageStats>(`${BASE}/pages/stats?days=${days}`) })
}

export type AckResult =
  | { ok: true; pageId: string; mttaSeconds: number; assigned: boolean }
  | { ok: false; code: "ALREADY_ACKED" | "CLOSED"; ackedByName?: string | null }

export function usePageDetail(id: string | null) {
  return useQuery({
    queryKey: oncallKeys.page(id ?? ""),
    queryFn: () => get<OnCallPageDetail>(`${BASE}/pages/${id}`),
    enabled: !!id,
    retry: false,
  })
}

/** 一次确认呼到我的全部 OPEN 呼叫（告警风暴时的摘要「全部确认」） */
export function useAckMyPages() {
  const invalidate = useInvalidateOnCall()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => mutate<{ acked: number }>(`${BASE}/pages/ack-mine`, "POST"),
    onSettled: () => {
      invalidate()
      queryClient.invalidateQueries({ queryKey: ["tickets"] })
      queryClient.invalidateQueries({ queryKey: ["notifications"] })
    },
  })
}

export function useAckPage() {
  const invalidate = useInvalidateOnCall()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => mutate<AckResult>(`${BASE}/pages/${id}/ack`, "POST"),
    onSettled: () => {
      invalidate()
      // 确认可能把工单派给了确认人
      queryClient.invalidateQueries({ queryKey: ["tickets"] })
      queryClient.invalidateQueries({ queryKey: ["notifications"] })
    },
  })
}

// ========== 交接班 ==========

export function useHandovers(scheduleId?: string) {
  return useQuery({
    queryKey: oncallKeys.handovers(scheduleId),
    queryFn: () => list<HandoverSummary>(`${BASE}/handovers${scheduleId ? `?scheduleId=${scheduleId}` : ""}`),
  })
}

export function useHandover(id: string | null) {
  return useQuery({
    queryKey: oncallKeys.handover(id ?? ""),
    queryFn: () => get<Handover>(`${BASE}/handovers/${id}`),
    enabled: !!id,
  })
}

export function useSaveHandoverNotes() {
  const invalidate = useInvalidateOnCall()
  return useMutation({
    mutationFn: ({ id, notes, submit }: { id: string; notes: string; submit: boolean }) =>
      submit ? mutate<Handover>(`${BASE}/handovers/${id}/submit`, "POST", { notes }) : mutate<Handover>(`${BASE}/handovers/${id}`, "PATCH", { notes }),
    onSettled: invalidate,
  })
}

export function useAcceptHandover() {
  const invalidate = useInvalidateOnCall()
  return useMutation({
    mutationFn: ({ id, note }: { id: string; note: string | null }) => mutate<Handover>(`${BASE}/handovers/${id}/accept`, "POST", { note }),
    onSettled: invalidate,
  })
}

export function useHandoverAiSummary() {
  const invalidate = useInvalidateOnCall()
  return useMutation({
    mutationFn: (id: string) => mutate<{ summary: string }>(`${BASE}/handovers/${id}/ai-summary`, "POST"),
    onSettled: invalidate,
  })
}

// ========== 展示用 ==========

/** 秒数 → 「3 分 20 秒」这类短文本，两种语言共用的格式交给调用方的 t */
export function splitDuration(sec: number): { h: number; m: number; s: number } {
  return { h: Math.floor(sec / 3600), m: Math.floor((sec % 3600) / 60), s: sec % 60 }
}

/** 管理层：排班增删改。与后端 routes/oncall.ts 的 MANAGE_ROLES 一致 */
export { isManager as canManageSchedules } from "@/lib/roles"
