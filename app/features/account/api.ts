// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 账户页数据层：当前用户资料、通知偏好、改密码、TOTP 2FA。
 *
 * 资料与偏好都落在 /api/auth/me 上：GET 读，PATCH 写（name / avatar / phone /
 * preferences / emailNotifications / pushNotifications）。模板 profile-3 多出来的
 * 字段（preferredName、时区、语言等）后端没有列，统一塞进 preferences.profile，
 * 通知矩阵塞进 preferences.notifications。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"

export const accountKeys = {
  me: ["auth", "me"] as const,
}

// ── 类型 ──

/** preferences.profile：模板 profile-3 的非后端列，原样存 */
export interface ProfilePrefs {
  preferredName?: string
  website?: string
  language?: string
  timeFormat?: string
  startWeek?: string
  timezone?: string
}

/** preferences.notifications：通知偏好页的细开关 */
export interface NotificationPrefs {
  /** 矩阵每行每列：matrix[事件 id][email | inApp] */
  matrix?: Record<string, { email?: boolean; inApp?: boolean }>
}

export interface UserPreferences {
  profile?: ProfilePrefs
  notifications?: NotificationPrefs
  /** 工作区偏好（快捷键 / 拼写检查 / 邮件签名），形状见 preferences/workspace-card.tsx */
  workspace?: unknown
  [key: string]: unknown
}

/** GET /api/auth/me 的 data */
export interface Me {
  id: string
  tenantId: string
  email: string
  name: string
  avatar: string | null
  phone: string | null
  role: string
  permissions: string[]
  preferences: UserPreferences
  emailNotifications: boolean
  pushNotifications: boolean
  totpEnabled: boolean
  status: string
}

export interface UpdateMeInput {
  name?: string
  avatar?: string | null
  phone?: string
  preferences?: UserPreferences
  emailNotifications?: boolean
  pushNotifications?: boolean
}

export interface TwoFactorSetup {
  secret: string
  otpauthUri: string
  deviceName: string
  backupCodes: string[]
}

// ── 请求 ──

async function get<T>(path: string): Promise<T> {
  const { ok, data, raw } = await apiJson<T>(path)
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || `GET ${path} 失败`)
  }
  return data
}

async function mutate<T>(
  path: string,
  method: "POST" | "PATCH",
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
    // 校验失败的字段级原因已由 apiFetch 拼进 message（lib/api.ts withFieldErrors）
    throw new Error(parsed?.error?.message || parsed?.message || `${method} ${path} 失败`)
  }
  return (parsed?.data ?? null) as T | null
}

export function fetchMe(): Promise<Me> {
  return get<Me>("/api/auth/me").then((me) => ({
    ...me,
    preferences: me.preferences ?? {},
  }))
}

export function useMe(initialData?: Me) {
  return useQuery({ queryKey: accountKeys.me, queryFn: fetchMe, initialData })
}

export function updateMe(input: UpdateMeInput) {
  return mutate<Partial<Me>>("/api/auth/me", "PATCH", input)
}

/** 资料与偏好保存后让 /me 重新拉一次，顶栏与布局路由的 user 一起刷新 */
export function useUpdateMe() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: updateMe,
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: accountKeys.me }),
  })
}

/** POST /api/auth/me/avatar：multipart，字段名 file，2MB 内的图片 */
export async function uploadAvatar(file: File): Promise<string> {
  const form = new FormData()
  form.append("file", file)
  const res = await apiFetch("/api/auth/me/avatar", {
    method: "POST",
    body: form,
  })
  const parsed = await res.json().catch(() => null)
  if (!res.ok) {
    throw new Error(parsed?.error?.message || parsed?.message || "头像上传失败")
  }
  return parsed.data.avatar as string
}

// ── 账户安全 ──

export function changePassword(currentPassword: string, newPassword: string) {
  return mutate<{ message: string }>("/api/account/change-password", "POST", {
    currentPassword,
    newPassword,
  })
}

/** 不带密码先问一次：本地账号会得到 passwordRequired，强制绑定的半会话与刚登录的企业身份源账号直接拿到密钥 */
export function setupTwoFactor(currentPassword?: string) {
  return mutate<TwoFactorSetup | { passwordRequired: true }>("/api/account/2fa/setup", "POST", {
    currentPassword,
  })
}

export function enableTwoFactor(code: string) {
  return mutate<{ message: string }>("/api/account/2fa/enable", "POST", { code })
}

export function disableTwoFactor(code: string) {
  return mutate<{ message: string }>("/api/account/2fa/disable", "POST", { code })
}
