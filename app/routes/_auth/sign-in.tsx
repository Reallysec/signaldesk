// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute, redirect } from "@tanstack/react-router"

import { Auth } from "@/features/auth/components/auth9/auth"
import { fetchDemoLogin, loadSession } from "@/lib/auth"

/**
 * 登录后回跳地址只收站内相对路径：单个 `/` 开头、不是 `//`（协议相对 URL）、
 * 不含反斜杠（浏览器把 `/\` 归一化成 `//`）。不合规一律丢掉，回首页。
 *
 * 在 loaderDeps 与组件两处都过一遍，而不是只靠 validateSearch：路由默认是
 * search.strict=false，validateSearch 没返回的键会原样保留在 search 里，
 * 光靠它过滤等于没过滤（实测 ?redirect=https://evil.com 能穿过去）。
 */
function safeRedirect(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return undefined
  return raw
}

export const Route = createFileRoute("/_auth/sign-in")({
  // sso_mfa=1：SSO 回调已发 mfaPending 半会话 cookie，页面直接进验证码步骤
  validateSearch: (
    search: Record<string, unknown>
  ): { sso_mfa?: "1"; redirect?: string } => {
    const redirectTo = safeRedirect(search.redirect)
    return {
      ...(search.sso_mfa === "1" || search.sso_mfa === 1 ? { sso_mfa: "1" } : {}),
      ...(redirectTo ? { redirect: redirectTo } : {}),
    }
  },
  loaderDeps: ({ search }) => ({ redirect: safeRedirect(search.redirect) }),
  // 已登录的人打开登录页直接送进站。跟 /_app 一样只认服务器明确的回答：
  // 半会话（SSO 2FA 待验证）是 403，后端连不上也留在登录页，都不算已登录
  loader: async ({ deps }) => {
    const [{ status }, demoLogin] = await Promise.all([loadSession(), fetchDemoLogin()])
    if (status === "authenticated") {
      throw redirect({ href: deps.redirect ?? "/" })
    }
    return { demoLogin }
  },
  component: SignInPage,
})

// The page shell lives in `_auth.tsx`, which carries `bg-background min-h-svh
// w-full`. A second one here stacked two `min-h-svh` boxes and put a scrollbar
// on the screen. The screen draws its own `<h1>Sign in</h1>`, so there is no
// `sr-only` heading either — two would be two headings for one page.
function SignInPage() {
  const { sso_mfa, redirect } = Route.useSearch()
  const { demoLogin } = Route.useLoaderData()
  return (
    <Auth
      ssoMfaPending={sso_mfa === "1"}
      redirectTo={safeRedirect(redirect)}
      demoLogin={demoLogin}
    />
  )
}
