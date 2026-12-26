// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 分派规则数据层。列表一次全取（按优先级降序，规则不会多到要分页），排序分页留在网格里。
 * 写法照 features/settings/announcements/api.ts。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"

/** 同 server/routes/configs.ts 的 assignmentRuleCreateSchema */
export type AssignmentStrategy =
  | "LEAST_LOADED"
  | "SKILL_MATCH"
  | "ROUND_ROBIN"
  | "CUSTOMER_OWNER"
  | "MANUAL"
export const ASSIGNMENT_STRATEGIES: AssignmentStrategy[] = [
  "LEAST_LOADED",
  "SKILL_MATCH",
  "ROUND_ROBIN",
  "CUSTOMER_OWNER",
  "MANUAL",
]

export type ConditionOperator = "eq" | "neq" | "in" | "contains"
export const CONDITION_OPERATORS: ConditionOperator[] = ["eq", "neq", "in", "contains"]

/** 后端 field 是自由字符串，旧页只放这四个 */
export type ConditionField = "priority" | "category" | "source" | "tags"
export const CONDITION_FIELDS: ConditionField[] = ["priority", "category", "source", "tags"]

export interface AssignmentCondition {
  field: string
  operator: ConditionOperator
  value: string | string[]
}

export interface AssignmentRule {
  id: string
  name: string
  description: string | null
  isActive: boolean
  priority: number
  conditions: AssignmentCondition[]
  strategy: AssignmentStrategy
  targetGroup: string
  fallbackGroups: string[]
  skillRequirements: string[]
  respectMaxWip: boolean
  onlyAvailableUsers: boolean
  isDefault: boolean
  createdAt: string
  updatedAt: string
}

/** /api/configs 整组是 SOC_MANAGER / OPS_ADMIN 门禁，403 降级成说明 */
export interface AssignmentRulesResult {
  items: AssignmentRule[] | null
  forbidden: string | null
}

export const assignmentKeys = {
  list: ["configs", "assignment-rules"] as const,
}

export async function fetchAssignmentRules(): Promise<AssignmentRulesResult> {
  const { ok, status, data, raw } = await apiJson<AssignmentRule[]>("/api/configs/assignment-rules")
  if (status === 402 || status === 403) {
    return { items: null, forbidden: raw?.error?.message || raw?.message || String(status) }
  }
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || "GET /api/configs/assignment-rules 失败")
  }
  return { items: data, forbidden: null }
}

export function useAssignmentRules(initialData?: AssignmentRulesResult) {
  return useQuery({
    queryKey: assignmentKeys.list,
    queryFn: fetchAssignmentRules,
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

export interface AssignmentRuleInput {
  name?: string
  description?: string
  priority?: number
  conditions?: AssignmentCondition[]
  strategy?: AssignmentStrategy
  targetGroup?: string
  skillRequirements?: string[]
  respectMaxWip?: boolean
  onlyAvailableUsers?: boolean
  isDefault?: boolean
  /** 只有 PATCH 收 */
  isActive?: boolean
}

function useInvalidateRules() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: assignmentKeys.list })
}

/** 有 id 走 PATCH（行 Switch 的 isActive 也从这里走），没有走 POST */
export function useSaveAssignmentRule() {
  const invalidate = useInvalidateRules()
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & AssignmentRuleInput) =>
      id
        ? mutate<AssignmentRule>(`/api/configs/assignment-rules/${id}`, "PATCH", input)
        : mutate<AssignmentRule>("/api/configs/assignment-rules", "POST", input),
    onSettled: invalidate,
  })
}

export function useDeleteAssignmentRule() {
  const invalidate = useInvalidateRules()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`/api/configs/assignment-rules/${id}`, "DELETE"),
    onSettled: invalidate,
  })
}
