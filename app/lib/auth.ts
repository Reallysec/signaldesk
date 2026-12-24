// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 前端认证工具库。
 *
 * 会话由 httpOnly Cookie 承载，前端不碰 token 本身，所有请求走 apiFetch。
 */
import { apiFetch, apiJson } from "@/lib/api"
import { currentLanguage, translate } from "@/context/language-provider"

// 这些是纯函数模块，拿不到 useLanguage()。错误消息会原样进 toast，
// 所以抛出前就按当前语言翻好，语言取自 cookie。
const tr = (key: string) => translate(currentLanguage(), key)

export interface AuthUser {
  userId: string
  /** 当前作用域租户（OPS_ADMIN 切换后可能不是归属租户） */
  tenantId: string
  /** 归属租户 */
  homeTenantId: string
  tenantName: string | null
  /** 租户自传的左上角 logo 取路径；null 用内置 RST logo */
  tenantLogo: string | null
  /** 设置 → 通用 里前端要用的部分 */
  tenantSettings: {
    dateFormat: "auto" | "ymd" | "dmy" | "mdy"
    brandColor: string
    portalUrl: string
    /** 有启用的 EMAIL 渠道：邀请抽屉走邮件邀请，否则临时密码模式 */
    emailInviteAvailable: boolean
  } | null
  email: string
  name: string
  role: string
  permissions: string[]
  avatar?: string
  totpEnabled?: boolean
  emailNotifications?: boolean
  pushNotifications?: boolean
  /** User.preferences 原样下发；侧栏用户卡的在线档位存在 preferences.availability */
  preferences?: Record<string, unknown>
  /** 安装级授权信息，随 /me 下发。仅用于隐藏 EE 入口，真门禁在后端。 */
  edition?: "COMMUNITY" | "TRIAL" | "ENTERPRISE"
  features?: string[]
  /** 公开演示环境：顶栏显示「演示」标记 */
  demo?: boolean
}

export async function signIn(email: string, password: string) {
  const { ok, data, raw } = await apiJson<{ mfaRequired?: boolean; mfaSetupRequired?: boolean }>(
    "/api/auth/signin",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    }
  )

  if (!raw) throw new Error(tr("common.serverUnavailable"))

  if (!ok) {
    // 后端用 error.code 区分「凭据错」和「被强制 SSO 挡住」，后者要引导去身份源，
    // 不是让用户再试一次密码
    const err = new Error(
      raw.message || raw.error?.message || tr("auth.signInFailed")
    ) as Error & { code?: string }
    err.code = raw.error?.code
    throw err
  }

  return data
}

/** 演示环境公开的登录账号；普通部署与取不到时都是 null */
export async function fetchDemoLogin(): Promise<{ email: string; password: string } | null> {
  try {
    const { data } = await apiJson<{ demoLogin?: { email: string; password: string } | null }>(
      "/api/auth/public-config"
    )
    return data?.demoLogin ?? null
  } catch {
    return null
  }
}

export async function signOut() {
  await apiFetch("/api/auth/signout", { method: "POST" })
}

/**
 * 会话检查的三种结果。
 *
 * why 不是 boolean：把「后端连不上」「后端 500」和「你没登录」塌缩成同一个 false，
 * 路由守卫会据此把用户踢回登录页。后端抖一下，值班分析师就丢掉处置现场。
 * 只有服务器明确否认身份（401/403）才算未认证。
 */
export type SessionStatus = "authenticated" | "unauthenticated" | "unreachable"

export async function checkSession(): Promise<SessionStatus> {
  let res: Response
  try {
    res = await apiFetch("/api/auth/me")
  } catch {
    return "unreachable" // 网络错误、服务未启动、DNS 失败
  }
  if (res.ok) return "authenticated"
  if (res.status === 401 || res.status === 403) return "unauthenticated"
  return "unreachable" // 5xx、502、503 是服务端故障，不是「你没登录」
}

/**
 * 一次请求同时拿到会话状态与用户。
 *
 * why 不是 checkSession() 加 fetchCurrentUser()：那是两次 /api/auth/me，SSR 阶段
 * 每个页面都要多付一个来回。路由守卫要的「能不能进」和布局要的「你是谁」本来就
 * 出自同一个响应。
 */
export async function loadSession(): Promise<{
  status: SessionStatus
  user: AuthUser | null
}> {
  let res: Response
  try {
    res = await apiFetch("/api/auth/me")
  } catch {
    return { status: "unreachable", user: null }
  }

  if (res.status === 401 || res.status === 403) {
    return { status: "unauthenticated", user: null }
  }
  if (!res.ok) return { status: "unreachable", user: null }

  try {
    const { data } = await res.json()
    return { status: "authenticated", user: data ? toAuthUser(data) : null }
  } catch {
    return { status: "unreachable", user: null }
  }
}

function toAuthUser(data: any): AuthUser {
  return {
    userId: data.id,
    tenantId: data.tenantId,
    homeTenantId: data.homeTenantId ?? data.tenantId,
    tenantName: data.tenantName ?? null,
    tenantLogo: data.tenantLogo ?? null,
    tenantSettings: data.tenantSettings ?? null,
    email: data.email,
    name: data.name,
    role: data.role,
    permissions: data.permissions || [],
    avatar: data.avatar,
    totpEnabled: data.totpEnabled,
    emailNotifications: data.emailNotifications,
    pushNotifications: data.pushNotifications,
    preferences: data.preferences ?? {},
    edition: data.edition,
    features: data.features || [],
    demo: data.demo === true,
  }
}

/** 拉当前用户。未登录或后端不可达一律返回 null，调用方自己决定怎么处理 */
export async function fetchCurrentUser(): Promise<AuthUser | null> {
  try {
    const { ok, data } = await apiJson<any>("/api/auth/me")
    if (!ok || !data) return null
    return toAuthUser(data)
  } catch {
    return null
  }
}
