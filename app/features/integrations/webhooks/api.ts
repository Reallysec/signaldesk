// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Webhook 接入页数据层：GET/POST /api/configs/webhooks、PATCH/DELETE /:id、
 * POST /:id/test、POST /:id/regenerate-secret。
 *
 * secret 后端明文回显（管理员要复制到 SIEM 侧），列表里直接可见。测试结果
 * 后端没有列（写 lastTestedAt 的 update 被 catch 吞掉），只活在本会话里。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { fetchList, mutate, type ListResult } from "../mutate"

export type WebhookStatus = "ACTIVE" | "INACTIVE"

/** GET /api/configs/webhooks 的一行 */
export interface WebhookConfig {
  id: string
  name: string
  description: string | null
  status: WebhookStatus
  eventTypes: string[]
  secret: string
  verifySignature: boolean
  signatureAlgorithm: string
  signatureHeader: string
  requestCount: number
  successCount: number
  failureCount: number
  lastRequestAt: string | null
  lastSuccessAt: string | null
  lastFailureAt: string | null
  lastError: string | null
  createdAt: string
  updatedAt: string
}

export type WebhooksResult = ListResult<WebhookConfig>

/** POST body 跟 server/routes/configs.ts 的 webhookCreateSchema */
export interface WebhookInput {
  name: string
  description?: string
  eventTypes: string[]
  verifySignature: boolean
}

export type WebhookPatch = Partial<WebhookInput> & { status?: WebhookStatus }

export interface WebhookTestResponse {
  message: string
  alertId?: string
  ticketId?: string
}

export const webhookKeys = {
  list: ["configs", "webhooks"] as const,
}

export function fetchWebhooks(): Promise<WebhooksResult> {
  return fetchList<WebhookConfig>("/api/configs/webhooks")
}

export function useWebhooks(initialData?: WebhooksResult) {
  return useQuery({ queryKey: webhookKeys.list, queryFn: fetchWebhooks, initialData })
}

function useInvalidate() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: webhookKeys.list })
}

export function useSaveWebhook() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & WebhookPatch) =>
      id
        ? mutate<WebhookConfig>(`/api/configs/webhooks/${id}`, "PATCH", input)
        : mutate<WebhookConfig>("/api/configs/webhooks", "POST", input),
    onSettled: invalidate,
  })
}

export function useDeleteWebhook() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`/api/configs/webhooks/${id}`, "DELETE"),
    onSettled: invalidate,
  })
}

/** 测试会真的建一条测试告警和工单；失败 400 由 mutate 抛成 Error */
export function useTestWebhook() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (id: string) =>
      mutate<WebhookTestResponse>(`/api/configs/webhooks/${id}/test`, "POST"),
    // 成功会把 requestCount / successCount 加一，列表要跟着刷
    onSettled: invalidate,
  })
}

export function useRegenerateWebhookSecret() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (id: string) =>
      mutate<WebhookConfig>(`/api/configs/webhooks/${id}/regenerate-secret`, "POST"),
    onSettled: invalidate,
  })
}
