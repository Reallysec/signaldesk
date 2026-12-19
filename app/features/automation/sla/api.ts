// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * SLA 规则数据层。列表一次全取（一个租户最多几条到十几条），排序分页留在网格里。
 * 写法照 features/settings/announcements/api.ts。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"
import type { TicketPriority } from "@/features/tickets/api"

/** 同 server/routes/configs.ts 的 slaTimingSchema，单位分钟 */
export interface SlaTiming {
  firstResponseMinutes: number
  firstHandleMinutes: number
  resolveMinutes: number
  closeMinutes: number
}

export const SLA_TIMING_KEYS: (keyof SlaTiming)[] = [
  "firstResponseMinutes",
  "firstHandleMinutes",
  "resolveMinutes",
  "closeMinutes",
]

export const SLA_PRIORITIES: TicketPriority[] = ["P1", "P2", "P3", "P4"]

/**
 * 同 server/services/sla.ts 的 BusinessHours。mode 缺省（老规则）按 "business" 处理；
 * "24x7" 时截止时间按自然分钟推进，工作日 / 时段 / 时区只作为切回工作时间时的初始值。
 */
export interface SlaBusinessHours {
  mode?: "business" | "24x7"
  workDays: number[] // 0=周日 … 6=周六
  startTime: string
  endTime: string
  timezone: string
  holidays: string[]
}

/**
 * 升级策略的一级，同 server/services/escalation-policy.ts 的 escalationStepSchema。
 * SlaRule.escalations 里还可能有老格式条目（违约升级目标组，不带 trigger），界面不编辑、
 * 不回传，后端保存时自己保留。
 */
export const ESCALATION_TRIGGERS = ["UNASSIGNED", "NO_RESPONSE", "UNRESOLVED", "SLA_PERCENT"] as const
export type EscalationTrigger = (typeof ESCALATION_TRIGGERS)[number]

export const ESCALATION_SLA_NODES = ["firstResponse", "firstHandle", "resolve"] as const
export type EscalationSlaNode = (typeof ESCALATION_SLA_NODES)[number]

/** ON_CALL = 值班表的一线当前值班人（可指定值班表，不指定按工单负责组选表） */
export type EscalationTargetType = "GROUP" | "GROUP_MANAGER" | "DUTY_MANAGER" | "ON_CALL"
export const ESCALATION_TARGET_OPTIONS: EscalationTargetType[] = ["GROUP", "GROUP_MANAGER", "DUTY_MANAGER", "ON_CALL"]

/** 可通知的角色；没有 CUSTOMER_USER —— 内部升级不发给报单人 */
export const ESCALATION_NOTIFY_ROLES = [
  "SOC_MANAGER",
  "OPS_ADMIN",
  "L3_EXPERT",
  "L2_ANALYST",
  "L1_ANALYST",
] as const
export type EscalationNotifyRole = (typeof ESCALATION_NOTIFY_ROLES)[number]

export const MAX_ESCALATION_STEPS = 10

export interface EscalationStep {
  id: string
  name?: string
  trigger: EscalationTrigger
  afterMinutes?: number
  slaNode?: EscalationSlaNode
  percent?: number
  notifyUserIds: string[]
  notifyGroups: string[]
  notifyRoles: EscalationNotifyRole[]
  reassign?: { type: EscalationTargetType; group?: string; scheduleId?: string } | null
  raisePriorityTo?: "P1" | "P2" | "P3" | null
  toLevel?: "L2" | "L3" | null
  telegram: boolean
}

/** 从规则的 escalations 里挑出新格式的级别（带 trigger 的） */
export function policyStepsOf(raw: unknown): EscalationStep[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (x): x is EscalationStep => !!x && typeof x === "object" && "trigger" in (x as object)
  )
}

export interface SlaRule {
  id: string
  name: string
  description: string | null
  isActive: boolean
  isDefault: boolean
  ticketPriority: TicketPriority
  businessHours: SlaBusinessHours | null
  businessHoursConfig: SlaTiming
  nonBusinessHoursConfig: SlaTiming
  notifyOnBreach: boolean
  notifyBeforeBreach: boolean
  notifyBeforeBreachMinutes: number
  /** 新老格式混存，读时用 policyStepsOf 取新格式 */
  escalations: unknown
  createdAt: string
  updatedAt: string
}

/** /api/configs/* 整组是 SOC_MANAGER / OPS_ADMIN 门禁，403 降级成说明 */
export interface SlaRulesResult {
  items: SlaRule[] | null
  forbidden: string | null
}

export const slaKeys = {
  list: ["configs", "sla-rules"] as const,
}

export async function fetchSlaRules(): Promise<SlaRulesResult> {
  const { ok, status, data, raw } = await apiJson<SlaRule[]>("/api/configs/sla-rules")
  if (status === 402 || status === 403) {
    return { items: null, forbidden: raw?.error?.message || raw?.message || String(status) }
  }
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || "GET /api/configs/sla-rules 失败")
  }
  return { items: data, forbidden: null }
}

export function useSlaRules(initialData?: SlaRulesResult) {
  return useQuery({
    queryKey: slaKeys.list,
    queryFn: fetchSlaRules,
    initialData,
  })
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
  if (!res.ok) {
    throw new Error(parsed?.error?.message || parsed?.message || `${method} ${path} 失败`)
  }
  return (parsed?.data ?? null) as T | null
}

/** POST 全量；PATCH 是 partial，行 Switch 只发 { isActive } */
export type SlaRuleInput = Partial<
  Pick<
    SlaRule,
    | "name"
    | "description"
    | "ticketPriority"
    | "businessHours"
    | "businessHoursConfig"
    | "nonBusinessHoursConfig"
    | "notifyOnBreach"
    | "notifyBeforeBreach"
    | "notifyBeforeBreachMinutes"
    | "isDefault"
    | "isActive"
  >
> & { escalations?: EscalationStep[] }

function useInvalidateSlaRules() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: slaKeys.list })
}

export function useSaveSlaRule() {
  const invalidate = useInvalidateSlaRules()
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & SlaRuleInput) =>
      id
        ? mutate<SlaRule>(`/api/configs/sla-rules/${id}`, "PATCH", input)
        : mutate<SlaRule>("/api/configs/sla-rules", "POST", input),
    onSettled: invalidate,
  })
}

export function useDeleteSlaRule() {
  const invalidate = useInvalidateSlaRules()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`/api/configs/sla-rules/${id}`, "DELETE"),
    onSettled: invalidate,
  })
}
