// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 许可证页数据层：GET / POST / DELETE /api/admin/license，页面只跟这里打交道。
 *
 * 三个接口都是 OPS_ADMIN 专属（server/routes/license.ts）。403 照团队页
 * fetchUserGroups 的做法吞成 `{ info: null, forbidden }`，低权账号打开这一页
 * 看到一句说明，不打崩 loader。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"

export type LicenseStatus =
  | "ACTIVE"
  | "COMMUNITY"
  | "UNKNOWN"
  | "GRACE"
  | "EXPIRED"
  | "REVOKED"
  | "INVALID"

export type LicenseEdition = "COMMUNITY" | "TRIAL" | "ENTERPRISE"

/** GET /api/admin/license 的 data */
export interface LicenseInfo {
  status: LicenseStatus
  mode: string
  edition: LicenseEdition
  licenseId?: string | null
  licenseType?: string | null
  expiryDate?: string | null
  /** 服务端算好的剩余天数，客户端不读当前时间（SSR 水合与宽限期判定都以服务端时钟为准） */
  daysLeft?: number | null
  fingerprint?: string | null
  lastValidatedAt?: string | null
  features: string[]
  reason?: string | null
  /** 编排里给了 RSTLIC_LICENSE_TOKEN：以环境变量为准，界面不给改 */
  tokenFromEnv?: boolean
  /** false = 这个构建没有企业版许可证实现（开源源码自建），不能激活 */
  licensing?: boolean
  /** 实例心跳看到的 App 实例数；needsLicense = 多实例但许可证不含 high_availability */
  instances?: { count: number; needsLicense: boolean }
}

export interface LicenseResult {
  info: LicenseInfo | null
  /** 403 时后端给的说明，页面原样显示 */
  forbidden: string | null
}

export const licenseKeys = {
  info: ["license", "info"] as const,
}

/**
 * 后端两种错误体：错误处理中间件是 `{ error: { message } }`，license 路由
 * 自己回的 400 / 409 是 `{ error: "..." }` 字符串，两种都认。
 */
function errorMessage(raw: any, fallback: string): string {
  const err = raw?.error
  if (typeof err === "string") return err
  return err?.message || raw?.message || fallback
}

export async function fetchLicense(): Promise<LicenseResult> {
  const { ok, status, data, raw } = await apiJson<LicenseInfo>(
    "/api/admin/license"
  )
  if (status === 403) {
    return { info: null, forbidden: errorMessage(raw, String(status)) }
  }
  if (!ok || data === null) {
    throw new Error(errorMessage(raw, "GET /api/admin/license 失败"))
  }
  return { info: data, forbidden: null }
}

export function useLicense(initialData?: LicenseResult) {
  return useQuery({
    queryKey: licenseKeys.info,
    queryFn: fetchLicense,
    initialData,
  })
}

async function mutate(path: string, method: "POST" | "DELETE", body?: unknown) {
  const res = await apiFetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  const parsed = text ? JSON.parse(text) : null
  if (!res.ok) throw new Error(errorMessage(parsed, `${method} ${path} 失败`))
  return parsed
}

function useInvalidateLicense() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: licenseKeys.info })
}

/** 贴 token 激活 / 换证。验签失败后端回 400 带原因（过期 / 指纹不符 / 证无效） */
export function useActivateLicense() {
  const invalidate = useInvalidateLicense()
  return useMutation({
    mutationFn: (token: string) =>
      mutate("/api/admin/license", "POST", { token }),
    onSettled: invalidate,
  })
}

/** 解绑，回到社区版 */
export function useDeactivateLicense() {
  const invalidate = useInvalidateLicense()
  return useMutation({
    mutationFn: () => mutate("/api/admin/license", "DELETE"),
    onSettled: invalidate,
  })
}
