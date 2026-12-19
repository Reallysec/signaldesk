// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 周期工单数据层。列表一次全取，排序分页留在网格里。写法照 ../sla/api.ts。
 * 工单模板下拉直接复用接入页的 fetchTemplateOptions / useTemplateOptions。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"

export { useTemplateOptions, type TicketTemplateOption } from "@/features/integrations/inbound/api"

/** 同 prisma RecurringTicket */
export interface RecurringRule {
  id: string
  name: string
  description: string | null
  templateId: string
  cronExpression: string
  timezone: string
  enabled: boolean
  lastRunAt: string | null
  lastTicketId: string | null
  lastError: string | null
  totalCreated: number
  createdAt: string
  updatedAt: string
}

/** /api/recurring-tickets 整组是 SOC_MANAGER / OPS_ADMIN 门禁，403 降级成说明 */
export interface RecurringRulesResult {
  items: RecurringRule[] | null
  forbidden: string | null
}

export const recurringKeys = {
  list: ["recurring-tickets"] as const,
}

export async function fetchRecurringRules(): Promise<RecurringRulesResult> {
  const { ok, status, data, raw } = await apiJson<RecurringRule[]>("/api/recurring-tickets")
  if (status === 402 || status === 403) {
    return { items: null, forbidden: raw?.error?.message || raw?.message || String(status) }
  }
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || "GET /api/recurring-tickets 失败")
  }
  return { items: data, forbidden: null }
}

export function useRecurringRules(initialData?: RecurringRulesResult) {
  return useQuery({
    queryKey: recurringKeys.list,
    queryFn: fetchRecurringRules,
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

/** 同 server/routes/recurring-tickets.ts 的 ruleSchema；PATCH 是 partial，行 Switch 只发 { enabled } */
export type RecurringRuleInput = Partial<
  Pick<RecurringRule, "name" | "description" | "templateId" | "cronExpression" | "timezone" | "enabled">
>

function useInvalidateRecurringRules() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: recurringKeys.list })
}

export function useSaveRecurringRule() {
  const invalidate = useInvalidateRecurringRules()
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & RecurringRuleInput) =>
      id
        ? mutate<RecurringRule>(`/api/recurring-tickets/${id}`, "PATCH", input)
        : mutate<RecurringRule>("/api/recurring-tickets", "POST", input),
    onSettled: invalidate,
  })
}

export function useDeleteRecurringRule() {
  const invalidate = useInvalidateRecurringRules()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`/api/recurring-tickets/${id}`, "DELETE"),
    onSettled: invalidate,
  })
}

/** 失败原因同时落在规则的 lastError 上，成败都刷列表让它显示出来 */
export function useRunRecurringRule() {
  const invalidate = useInvalidateRecurringRules()
  return useMutation({
    mutationFn: (id: string) =>
      mutate<{ ticketId: string }>(`/api/recurring-tickets/${id}/run`, "POST"),
    onSettled: invalidate,
  })
}
