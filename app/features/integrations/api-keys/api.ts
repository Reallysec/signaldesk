// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * API Key 子页数据层：列表、签发、编辑、吊销、删除，页面只跟这里打交道。
 *
 * 接口全在 server/routes/api-keys.ts：auth + requireRoles(OPS_ADMIN)（403）。API 密钥是
 * 社区版能力；403（以及兜底的 402）照 team/api.ts 的 fetchUserGroups 吞成
 * `{ items: null, forbidden }`，页面显示一句说明而不是打崩。
 *
 * 明文 key 只在 POST 的响应里出现一次（库里存 sha256），列表只回 keyPrefix。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"

export type ApiKeyStatus = "ACTIVE" | "REVOKED" | "EXPIRED"

/** 与 server/services/api-key.ts 的 API_KEY_SCOPES 一一对应；列表接口也会回 scopes */
export const API_KEY_SCOPES = [
  "tickets:read",
  "tickets:write",
  "tickets:sync",
  "tickets:comment",
  "tickets:update",
  "alerts:ingest",
  "scim",
] as const

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number]

/** GET /api/api-keys 的一行（publicFields，不含哈希） */
export interface ApiKeyRecord {
  id: string
  name: string
  description: string | null
  keyPrefix: string
  status: ApiKeyStatus
  permissions: string[]
  expiresAt: string | null
  allowedIps: string[]
  requestCount: number
  lastUsedAt: string | null
  lastUsedIp: string | null
  createdBy: string | null
  createdAt: string
}

export interface ApiKeysResult {
  items: ApiKeyRecord[] | null
  /** 后端回的作用域枚举，列表拿不到时退回本地常量 */
  scopes: readonly string[]
  /** 402 / 403 时后端给的说明，页面原样显示 */
  forbidden: string | null
}

export interface ApiKeyInput {
  name: string
  description?: string
  permissions: string[]
  /** ISO 字符串；创建时不传 = 永不过期，编辑时 null = 改成永不过期 */
  expiresAt?: string | null
  allowedIps?: string[]
}

/** POST 的响应比列表多一个 plaintext，只出现这一次 */
export type IssuedApiKey = ApiKeyRecord & { plaintext: string }

export const apiKeyKeys = {
  list: ["api-keys"] as const,
}

function errorMessage(raw: any, fallback: string): string {
  return raw?.error?.message || raw?.message || fallback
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

export async function fetchApiKeys(): Promise<ApiKeysResult> {
  const { ok, status, data, raw } = await apiJson<ApiKeyRecord[]>("/api/api-keys")
  if (status === 402 || status === 403) {
    return { items: null, scopes: API_KEY_SCOPES, forbidden: errorMessage(raw, String(status)) }
  }
  if (!ok || data === null) {
    throw new Error(errorMessage(raw, "GET /api/api-keys 失败"))
  }
  return { items: data, scopes: raw?.scopes ?? API_KEY_SCOPES, forbidden: null }
}

export function useApiKeys(initialData?: ApiKeysResult) {
  return useQuery({
    queryKey: apiKeyKeys.list,
    queryFn: fetchApiKeys,
    initialData,
  })
}

function useInvalidateApiKeys() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: apiKeyKeys.list })
}

export function useCreateApiKey() {
  const invalidate = useInvalidateApiKeys()
  return useMutation({
    mutationFn: (input: ApiKeyInput) =>
      mutate<IssuedApiKey>("/api/api-keys", "POST", {
        ...input,
        // createSchema 的 expiresAt 是 optional 不是 nullable，永不过期就不传
        expiresAt: input.expiresAt ?? undefined,
      }),
    onSettled: invalidate,
  })
}

export function useUpdateApiKey() {
  const invalidate = useInvalidateApiKeys()
  return useMutation({
    mutationFn: ({ id, ...patch }: { id: string } & Partial<ApiKeyInput>) =>
      mutate<ApiKeyRecord>(`/api/api-keys/${id}`, "PATCH", patch),
    onSettled: invalidate,
  })
}

export function useRevokeApiKey() {
  const invalidate = useInvalidateApiKeys()
  return useMutation({
    mutationFn: (id: string) => mutate<ApiKeyRecord>(`/api/api-keys/${id}/revoke`, "POST"),
    onSettled: invalidate,
  })
}

export function useDeleteApiKey() {
  const invalidate = useInvalidateApiKeys()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`/api/api-keys/${id}`, "DELETE"),
    onSettled: invalidate,
  })
}
