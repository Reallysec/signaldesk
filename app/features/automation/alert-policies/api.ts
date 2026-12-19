// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 告警策略数据层：建单阈值、维护窗口、静默规则（/api/alert-policies，见 server/routes/alert-policies.ts）。
 * 写法照 ../recurring/api.ts：列表一次全取，403 降级成说明。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"
import { alertKeys } from "@/features/alerts/api"

/** 与后端 routes/alert-policies.ts 的 SILENCE_ROLES 一致：L2 以上能建 / 提前结束静默 */
export const SILENCE_ROLES: readonly string[] = ["L2_ANALYST", "L3_EXPERT", "SOC_MANAGER", "OPS_ADMIN"]

export function canSilence(role?: string | null): boolean {
  return !!role && SILENCE_ROLES.includes(role)
}

export const SEVERITY_LEVELS =["INFO", "LOW", "MEDIUM", "HIGH", "CRITICAL"] as const
export type SeverityLevel = (typeof SEVERITY_LEVELS)[number]

/** 同 server/services/alert-policy.ts AlertMatcher */
export interface AlertMatcher {
  hosts: string[]
  /** 主机条件也比对源 IP（默认只比对主机名与目标 IP） */
  hostsIncludeSourceIps: boolean
  assetIds: string[]
  sources: string[]
  ruleNames: string[]
  tags: string[]
  fingerprints: string[]
}

export interface AlertPolicy {
  minSeverity: SeverityLevel
  sourceMinSeverity: Record<string, SeverityLevel>
  countThreshold: { enabled: boolean; count: number; windowMinutes: number; exemptFrom: SeverityLevel }
  autoResolve: { enabled: boolean; opsCategories: string[]; opsSources: string[] }
  acceptSecurityRecovery: boolean
}

/** 同 server/services/alert-suppression.ts MatcherPreview */
export interface MatcherPreview {
  matched: number
  matchedHigh: number
  total: number
  sampled: boolean
  broad: boolean
}

export interface WindowRecurrence {
  days: number[]
  startTime: string
  endTime: string
}

export interface MaintenanceWindow {
  id: string
  name: string
  description: string | null
  enabled: boolean
  matcher: Partial<AlertMatcher>
  includeSecurity: boolean
  startsAt: string
  endsAt: string | null
  recurrence: WindowRecurrence | null
  timezone: string
  createdByName: string | null
  createdAt: string
  activeNow: boolean
  suppressedCount: number
}

export interface AlertSilence {
  id: string
  matcher: Partial<AlertMatcher>
  includeSecurity: boolean
  reason: string
  startsAt: string
  endsAt: string
  sourceAlertId: string | null
  createdByName: string
  expiredByName: string | null
  createdAt: string
  activeNow: boolean
  suppressedCount: number
}

export interface Listed<T> {
  items: T[] | null
  forbidden: string | null
}

const BASE = "/api/alert-policies"

export const alertPolicyKeys = {
  policy: ["alert-policies", "policy"] as const,
  windows: ["alert-policies", "windows"] as const,
  silences: (state: "active" | "all") => ["alert-policies", "silences", state] as const,
}

async function list<T>(path: string): Promise<Listed<T>> {
  const { ok, status, data, raw } = await apiJson<T[]>(path)
  if (status === 402 || status === 403) {
    return { items: null, forbidden: raw?.error?.message || raw?.message || String(status) }
  }
  if (!ok || data === null) throw new Error(raw?.error?.message || raw?.message || `GET ${path} 失败`)
  return { items: data, forbidden: null }
}

async function mutate<T>(path: string, method: "POST" | "PUT" | "PATCH" | "DELETE", body?: unknown): Promise<T | null> {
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
  if (!res.ok) throw new Error(parsed?.error?.message || parsed?.message || `${method} ${path} 失败`)
  return (parsed?.data ?? null) as T | null
}

export function useAlertPolicy() {
  return useQuery({
    queryKey: alertPolicyKeys.policy,
    queryFn: async () => {
      const { ok, data, raw } = await apiJson<AlertPolicy>(`${BASE}/policy`)
      if (!ok || !data) throw new Error(raw?.error?.message || raw?.message || "load failed")
      return data
    },
  })
}

export function useSaveAlertPolicy() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (policy: AlertPolicy) => mutate<AlertPolicy>(`${BASE}/policy`, "PUT", policy),
    onSuccess: (next) => {
      if (next) queryClient.setQueryData(alertPolicyKeys.policy, next)
    },
  })
}

export function fetchMaintenanceWindows() {
  return list<MaintenanceWindow>(`${BASE}/maintenance-windows`)
}

export function useMaintenanceWindows(initialData?: Listed<MaintenanceWindow>) {
  return useQuery({ queryKey: alertPolicyKeys.windows, queryFn: fetchMaintenanceWindows, initialData })
}

export type MaintenanceWindowInput = Partial<
  Pick<
    MaintenanceWindow,
    "name" | "description" | "enabled" | "includeSecurity" | "startsAt" | "endsAt" | "recurrence" | "timezone"
  >
> & { matcher?: AlertMatcher }

/** 匹配条件在最近 7 天告警上的命中预估：建规则前给人看，太宽要二次确认 */
export function usePreviewMatcher() {
  return useMutation({
    mutationFn: (input: { matcher: AlertMatcher; includeSecurity: boolean }) =>
      mutate<MatcherPreview>(`${BASE}/preview`, "POST", input),
  })
}

export function useSaveMaintenanceWindow() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & MaintenanceWindowInput) =>
      id
        ? mutate<MaintenanceWindow>(`${BASE}/maintenance-windows/${id}`, "PATCH", input)
        : mutate<MaintenanceWindow>(`${BASE}/maintenance-windows`, "POST", input),
    onSettled: () => queryClient.invalidateQueries({ queryKey: alertPolicyKeys.windows }),
  })
}

export function useDeleteMaintenanceWindow() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`${BASE}/maintenance-windows/${id}`, "DELETE"),
    onSettled: () => queryClient.invalidateQueries({ queryKey: alertPolicyKeys.windows }),
  })
}

export function useSilences(state: "active" | "all") {
  return useQuery({
    queryKey: alertPolicyKeys.silences(state),
    queryFn: () => list<AlertSilence>(`${BASE}/silences?state=${state}`),
  })
}

function useInvalidateSilences() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: ["alert-policies", "silences"] })
}

export function useCreateSilence() {
  const invalidate = useInvalidateSilences()
  return useMutation({
    mutationFn: (input: { matcher: AlertMatcher; includeSecurity: boolean; reason: string; durationHours: number }) =>
      mutate<AlertSilence>(`${BASE}/silences`, "POST", input),
    onSettled: invalidate,
  })
}

/** 告警详情「静默此类 N 小时」 */
export function useSilenceFromAlert() {
  const invalidate = useInvalidateSilences()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      alertId: string
      hours: number
      reason: string
      scope: "fingerprint" | "rule"
      includeSecurity: boolean
    }) =>
      mutate<AlertSilence>(`${BASE}/silences/from-alert`, "POST", input),
    onSettled: () => {
      invalidate()
      queryClient.invalidateQueries({ queryKey: alertKeys.all })
    },
  })
}

export function useExpireSilence() {
  const invalidate = useInvalidateSilences()
  return useMutation({
    mutationFn: (id: string) => mutate<AlertSilence>(`${BASE}/silences/${id}/expire`, "POST"),
    onSettled: invalidate,
  })
}

/** 逗号 / 换行分隔的输入 → 去空去重的列表 */
export function splitList(text: string): string[] {
  return [...new Set(text.split(/[\n,，]+/).map((s) => s.trim()).filter(Boolean))]
}

/** 匹配条件的表单草稿：文本框存原文、提交时再拆（边输入边拆，逗号一打出来就被吃掉） */
export interface MatcherDraft {
  hosts: string
  hostsIncludeSourceIps: boolean
  sources: string
  ruleNames: string
  tags: string
  fingerprints: string
  assets: { id: string; name: string }[]
}

export function draftFromMatcher(m: Partial<AlertMatcher> | null | undefined): MatcherDraft {
  return {
    hosts: (m?.hosts ?? []).join(", "),
    hostsIncludeSourceIps: m?.hostsIncludeSourceIps ?? false,
    sources: (m?.sources ?? []).join(", "),
    ruleNames: (m?.ruleNames ?? []).join(", "),
    tags: (m?.tags ?? []).join(", "),
    fingerprints: (m?.fingerprints ?? []).join(", "),
    // 编辑已有规则时手里只有资产 id，先显示 id 尾号；重新勾选后换成名字
    assets: (m?.assetIds ?? []).map((id) => ({ id, name: id.slice(-8) })),
  }
}

export function matcherFromDraft(d: MatcherDraft): AlertMatcher {
  return {
    hosts: splitList(d.hosts),
    hostsIncludeSourceIps: d.hostsIncludeSourceIps,
    sources: splitList(d.sources),
    ruleNames: splitList(d.ruleNames),
    tags: splitList(d.tags),
    fingerprints: splitList(d.fingerprints),
    assetIds: d.assets.map((a) => a.id),
  }
}

export function isDraftEmpty(d: MatcherDraft): boolean {
  const m = matcherFromDraft(d)
  return [m.hosts, m.assetIds, m.sources, m.ruleNames, m.tags, m.fingerprints].every((list) => list.length === 0)
}

/** 同后端 isTooBroadPattern：去掉 * 与分隔符后不足 3 个字符的模式几乎匹配一切 */
export function isTooBroadPattern(v: string): boolean {
  return v.replace(/[*.\-_:/\s]/g, "").length < 3
}

export function draftHasBroadPattern(d: MatcherDraft): boolean {
  const m = matcherFromDraft(d)
  return [...m.hosts, ...m.sources, ...m.ruleNames, ...m.tags].some(isTooBroadPattern)
}

/** 匹配条件的一行摘要，表格里看 */
export function matcherSummary(m: Partial<AlertMatcher>, t: (key: string, ...args: string[]) => string): string {
  const parts: string[] = []
  const add = (key: keyof AlertMatcher, label: string) => {
    const values = m[key]
    if (Array.isArray(values) && values.length > 0) parts.push(`${label}: ${values.join(", ")}`)
  }
  add("hosts", t("alertPolicy.matcher.hosts"))
  add("sources", t("alertPolicy.matcher.sources"))
  add("ruleNames", t("alertPolicy.matcher.ruleNames"))
  add("tags", t("alertPolicy.matcher.tags"))
  add("fingerprints", t("alertPolicy.matcher.fingerprints"))
  if (m.assetIds?.length) parts.push(`${t("alertPolicy.matcher.assets")}: ${m.assetIds.length}`)
  return parts.join(" · ")
}
