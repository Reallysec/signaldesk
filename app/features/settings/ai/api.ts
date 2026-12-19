// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * AI 模型页数据层：模型配置列表与 AI 护栏，页面只跟这里打交道。
 *
 * 两组接口都挂在 server/routes/configs.ts 上，整段 requireRoles(SOC_MANAGER,
 * OPS_ADMIN)，非管理员打开会 403。照 team/api.ts 的 fetchUserGroups，403 吞成
 * `{ items: null, forbidden }`，页面显示一句说明而不是打崩。
 *
 * AI 护栏（配额 / 输出上限 / 敏感词 / 自动应用）没有独立接口：它存在默认 AI 配置
 * 的 rateLimit 与 features 两个 Json 列里，保存就是 PATCH 那条配置。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"

export type AiProvider =
  | "OPENAI"
  | "ANTHROPIC"
  | "AZURE_OPENAI"
  | "DOUBAO"
  | "QWEN"
  | "ZHIPU"
  | "DEEPSEEK"
  | "BAICHUAN"
  | "MINIMAX"
  | "MOONSHOT"
  | "SPARK"
  | "HUNYUAN"
  | "CUSTOM"

export type AiConfigStatus = "ACTIVE" | "INACTIVE"

export interface AiFeatures {
  summaryEnabled?: boolean
  classificationEnabled?: boolean
  threatIntelEnabled?: boolean
  maxOutputChars?: number
  sensitiveWords?: string[]
  autoApplyTriage?: { enabled?: boolean; minConfidence?: number }
}

export interface AiRateLimit {
  enabled?: boolean
  maxRequestsPerMinute?: number
  maxTokensPerDay?: number
}

export interface AiTestResult {
  success: boolean
  reply?: string
  tokensUsed?: number
  duration?: number
  error?: string
}

/** GET /api/configs/ai 的一行。apiKey 是后端打过码的（sk-1****abcd），空串表示没填 */
export interface AiConfig {
  id: string
  name: string
  description: string | null
  provider: AiProvider
  status: AiConfigStatus
  auth: { apiKey: string; organizationId?: string }
  modelParams: {
    model: string
    maxTokens?: number
    temperature?: number
    topP?: number
  }
  endpoint: { baseUrl?: string; apiVersion?: string; timeout?: number }
  features: AiFeatures
  rateLimit: AiRateLimit
  isDefault: boolean
  lastTestedAt: string | null
  lastTestResult: AiTestResult | null
  totalRequestsMade: number
  totalTokensUsed: number
  lastUsedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface AiConfigsResult {
  items: AiConfig[] | null
  /** 403 时后端给的说明，页面原样显示 */
  forbidden: string | null
}

/** POST /api/configs/ai 的 body，PATCH 是它的 partial 加 status */
export interface AiConfigInput {
  name: string
  description?: string
  provider: AiProvider
  auth: { apiKey: string; organizationId?: string }
  modelParams: {
    model: string
    maxTokens: number
    temperature: number
    topP: number
  }
  endpoint: { baseUrl?: string; apiVersion?: string; timeout: number }
  features?: AiFeatures
  rateLimit?: AiRateLimit
  isDefault: boolean
}

export type AiConfigPatch = Partial<AiConfigInput> & { status?: AiConfigStatus }

export interface AiTestResponse {
  message: string
  status: number
  model: string
  tokensUsed: number
  duration: string
}

export const aiKeys = {
  configs: ["configs", "ai"] as const,
}

function errorMessage(raw: any, fallback: string): string {
  return raw?.error?.message || raw?.message || fallback
}

async function mutate<T>(
  path: string,
  method: "POST" | "PATCH" | "PUT" | "DELETE",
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

// ── 模型配置 ──

export async function fetchAiConfigs(): Promise<AiConfigsResult> {
  const { ok, status, data, raw } = await apiJson<AiConfig[]>("/api/configs/ai")
  if (status === 402 || status === 403) {
    return { items: null, forbidden: errorMessage(raw, String(status)) }
  }
  if (!ok || data === null) {
    throw new Error(errorMessage(raw, "GET /api/configs/ai 失败"))
  }
  return { items: data, forbidden: null }
}

export function useAiConfigs(initialData?: AiConfigsResult) {
  return useQuery({
    queryKey: aiKeys.configs,
    queryFn: fetchAiConfigs,
    initialData,
  })
}

function useInvalidateAiConfigs() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: aiKeys.configs })
}

export function useSaveAiConfig() {
  const invalidate = useInvalidateAiConfigs()
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & AiConfigPatch) =>
      id
        ? mutate<AiConfig>(`/api/configs/ai/${id}`, "PATCH", input)
        : mutate<AiConfig>("/api/configs/ai", "POST", input),
    onSettled: invalidate,
  })
}

export function useDeleteAiConfig() {
  const invalidate = useInvalidateAiConfigs()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`/api/configs/ai/${id}`, "DELETE"),
    onSettled: invalidate,
  })
}

/** 测试失败后端回 400 带 message，mutate 会把它抛成 Error，面板直接 toast */
export function useTestAiConfig() {
  const invalidate = useInvalidateAiConfigs()
  return useMutation({
    mutationFn: (id: string) =>
      mutate<AiTestResponse>(`/api/configs/ai/${id}/test`, "POST"),
    // 成功失败都写了 lastTestedAt / lastTestResult，列表要跟着刷
    onSettled: invalidate,
  })
}
