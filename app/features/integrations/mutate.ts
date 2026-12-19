// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 接入区两份 api.ts 共用的写请求与 403 门禁帮手，同 settings/ai/api.ts 的写法。
 * server/routes/configs.ts 整段 requireRoles(SOC_MANAGER, OPS_ADMIN)，非管理员
 * GET 会 403；照 team/api.ts 吞成 forbidden，页面显示说明而不是打崩。
 */
import { apiFetch, apiJson } from "@/lib/api"

export interface ListResult<T> {
  items: T[] | null
  /** 403 时后端给的说明，页面原样显示 */
  forbidden: string | null
}

export function errorMessage(raw: any, fallback: string): string {
  return raw?.error?.message || raw?.message || fallback
}

export async function fetchList<T>(path: string): Promise<ListResult<T>> {
  const { ok, status, data, raw } = await apiJson<T[]>(path)
  if (status === 402 || status === 403) {
    return { items: null, forbidden: errorMessage(raw, String(status)) }
  }
  if (!ok || data === null) throw new Error(errorMessage(raw, `GET ${path} 失败`))
  return { items: data, forbidden: null }
}

/** 测试接口失败时后端回 400 带 message，这里抛成 Error，页面直接 toast */
export async function mutate<T>(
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
