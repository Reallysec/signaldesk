// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * The sign-in screen.
 *
 * Ported from @reui/auth-9 · https://reui.io/blocks/auth-9
 *   Taken as it ships. Every class string, the two-column grid, the 520px
 *   sidebar and the animated grid pattern are the block's. Diff against the
 *   registry copy:
 *
 *     1. `"use client"` stripped — `components.json` has `rsc: false`, so the
 *        directive is meaningless here and the template forbids leaving it in.
 *     2. `IconPlaceholder` replaced with the lucide icons it named
 *        (`StarIcon`, `ArrowRightIcon`). The CLI cannot install placeholders.
 *     3. The form and the three provider buttons are wired. The block ships
 *        `onSubmit` as a bare `preventDefault()` and the providers with no
 *        handler at all; the standard does not allow a control that ships
 *        inert. Validation is this template's one pattern — `useFormErrors()`
 *        with `FieldError` under the control, error key === the control's id —
 *        and it runs on submit, never on blur.
 *     4. 2026-09-14：右栏证言轮播与背景里的 18 个虚构客户标一并删掉，换成
 *        产品自述（ProductPitch）；左上角 logo 换 RST 默认标。
 *
 *   Nothing else moved. The heading, the description, the field label, the
 *   helper line and the divider copy are the block's own words, which already
 *   describe a magic-link sign-in.
 *
 * Signing in is the whole of "signed in" for the demo: there is no session to
 * create, so it toasts and redirects. The buyer keeps the redirect and puts
 * their provider's callback in front of it.
 */

import { useEffect, useState, type ComponentProps, type ReactNode } from "react"

import { Link, useNavigate } from "@tanstack/react-router"
import { useQueryClient } from "@tanstack/react-query"
import { ArrowRightIcon, CheckIcon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"

import { useFormErrors } from "@/features/shared/use-form-errors"
import { useLanguage } from "@/context/language-provider"
import { useAuthStore } from "@/stores/auth-store"
import { apiFetch } from "@/lib/api"
import { signIn, signOut } from "@/lib/auth"
import { TwoFactorSetupDialog } from "@/features/account/components/security/security-settings"
import { BRAND_NAME } from "@/lib/brand"

import { ProductLogo } from "@/features/app-shell/components/logo"

import { AuthLogo } from "./auth-logo"
import { GridPattern } from "./grid-pattern"

type FormSubmitHandler = NonNullable<ComponentProps<"form">["onSubmit"]>
type FormSubmitEvent = Parameters<FormSubmitHandler>[0]

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const FIELD_ID = "auth-9-email"
const PASSWORD_FIELD_ID = "auth-9-password"
const OTP_FIELD_ID = "auth-9-otp"

const GRID_CELL_SIZE = 56

function SidebarBackground() {
  return (
    <div aria-hidden="true" className="absolute inset-0 overflow-hidden">
      <GridPattern width={GRID_CELL_SIZE} height={GRID_CELL_SIZE} />
    </div>
  )
}

/**
 * 模板这里是三条虚构客户证言轮播（五星 + 头像 + 公司标）。安全产品的登录页放
 * 假客户评价不合适，换成产品自己的三句话，静态，不轮播。
 */
function ProductPitch() {
  const { t } = useLanguage()
  const points = [t("auth.pitchAlerts"), t("auth.pitchSla"), t("auth.pitchAi")]
  return (
    <div className="mx-auto flex w-full max-w-120 flex-col items-start gap-6">
      <ProductLogo markClassName="h-8" />
      <p className="text-2xl leading-[1.3] font-semibold text-balance">{t("auth.pitchTitle")}</p>
      <ul className="flex flex-col gap-3 text-base text-muted-foreground">
        {points.map((p) => (
          <li key={p} className="flex items-start gap-2.5">
            <CheckIcon aria-hidden="true" className="mt-1 size-4 shrink-0 text-primary" />
            <span className="text-pretty">{p}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Sidebar() {
  return (
    <aside className="relative flex min-h-136 overflow-hidden border-border/70 bg-muted/25 px-8 py-10 sm:px-12 lg:min-h-svh lg:border-l lg:px-14 lg:py-12">
      {/* Sidebar */}
      <SidebarBackground />

      {/* 品牌墙：产品自述居中（公开页不放厂商署名：自托管的登录页属于部署方） */}
      <div className="relative z-10 flex min-h-full w-full flex-col items-center justify-center">
        <ProductPitch />
      </div>
    </aside>
  )
}

/**
 * auth-9 的页面外壳：左栏 logo + 标题 + 表单，右栏证言侧栏。
 * 忘记密码 / 重置密码 / 满意度评价这几个公开页共用它，登录页也走这里，
 * 免得四个页面各抄一份两栏网格，模板升级时要改四处。
 */
export function AuthShell({
  title,
  description,
  children,
}: {
  title: ReactNode
  description: ReactNode
  children: ReactNode
}) {
  return (
    <div className="w-full lg:grid lg:min-h-svh lg:grid-cols-[minmax(0,1fr)_520px]">
      {/* Section */}
      <section className="flex min-h-svh items-center px-6 py-10 sm:px-10 lg:px-16 xl:px-20">
        <div className="mx-auto flex w-full max-w-88 flex-col gap-8">
          <div className="flex flex-col gap-6">
            <AuthLogo />

            <div className="flex flex-col gap-2">
              <h1 className="text-3xl leading-tight font-semibold text-balance">
                {title}
              </h1>
              <p className="text-base text-pretty text-muted-foreground">
                {description}
              </p>
            </div>
          </div>

          {children}
        </div>
      </section>

      {/* Sidebar */}
      <Sidebar />
    </div>
  )
}

/**
 * ssoMfaPending：SSO 回调带 sso_mfa=1 回来，半会话 cookie 已在，直接进验证码步骤。
 * redirectTo：被 /_app 踢回来时的原地址（路由层已校验只能是站内路径），登录成功后回去。
 */
export function Auth({
  ssoMfaPending = false,
  redirectTo,
}: {
  ssoMfaPending?: boolean
  redirectTo?: string
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { t } = useLanguage()
  const { auth } = useAuthStore()
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [otp, setOtp] = useState("")
  const [pending, setPending] = useState(false)
  // 租户强制 2FA 而本人未绑定：后端只发 mfaSetup 半会话，这里弹账户页同一个绑定向导，
  // enable 成功后后端重签完整会话，再拉用户进站
  const [setupRequired, setSetupRequired] = useState(false)
  const { errors, validate, clearError, setError } = useFormErrors()

  // 两步验证不另开路由：半会话只活在这一次登录里，跳走再回来等于要求把
  // 「登录到一半」这个状态持久化。同一块表单换一组字段，状态天然跟着走。
  const needs2FA = auth.needs2FA

  // 三条成功路径（密码、验证码、首次绑定 2FA）都从这里进站
  function enter() {
    void navigate({ href: redirectTo ?? "/" })
  }

  useEffect(() => {
    if (!ssoMfaPending) return
    useAuthStore.setState((state) => ({
      auth: { ...state.auth, needs2FA: true },
    }))
  }, [ssoMfaPending])

  const rules = {
    [FIELD_ID]: () => {
      const value = email.trim()
      if (!value) return t("auth.emailRequired")
      if (!EMAIL_PATTERN.test(value)) return t("auth.emailInvalid")
      return undefined
    },
    [PASSWORD_FIELD_ID]: () =>
      password ? undefined : t("auth.passwordRequired"),
  }

  const otpRules = {
    [OTP_FIELD_ID]: () =>
      otp.trim().length >= 6 ? undefined : t("auth.otpRequired"),
  }

  async function handleSubmit(event: FormSubmitEvent) {
    event.preventDefault()
    if (!validate(rules)) return

    setPending(true)
    try {
      // 不走 store.login：它只认 mfaRequired，看不到 mfaSetupRequired
      const data = await signIn(email.trim(), password)
      if (data?.mfaSetupRequired) {
        setSetupRequired(true)
        return
      }
      // 需要两步验证时把 needs2FA 置真，这块表单随之换成验证码字段。
      // 此时 /api/auth/me 还是 403，不能去拉用户。
      if (data?.mfaRequired) {
        useAuthStore.setState((state) => ({
          auth: { ...state.auth, needs2FA: true },
        }))
        return
      }
      await auth.fetchUser()

      const displayName = useAuthStore.getState().auth.user?.name || email
      // 会话过期被踢回来后换账号登录：QueryProvider 挂在根上没有卸载，缓存要清
      queryClient.clear()
      toast.success(t("auth.welcomeBack", displayName))
      enter()
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : t("auth.signInFailed")
      )
    } finally {
      setPending(false)
    }
  }

  async function handleSetupDone() {
    await auth.fetchUser()
    queryClient.clear()
    toast.success(t("settings.2fa.enableSuccess"))
    enter()
  }

  // 中途关掉向导：半会话没资格进站，顺手把 cookie 清掉，回到登录表单
  async function handleSetupCancel() {
    setSetupRequired(false)
    await signOut().catch(() => undefined)
  }

  async function handleVerify(event: FormSubmitEvent) {
    event.preventDefault()
    if (!validate(otpRules)) return

    setPending(true)
    try {
      // 登录挑战：半会话换完整会话，新 Cookie 由后端签发
      const res = await apiFetch("/api/auth/2fa/challenge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: otp.trim() }),
      })
      if (res.status === 401) {
        // 半会话 10 分钟过期，验证码再对也过不去，只能回密码步骤重新登录
        setOtp("")
        auth.reset()
        toast.error(t("auth.otpSessionExpired"))
        return
      }
      if (!res.ok) {
        setOtp("")
        setError(OTP_FIELD_ID, () => t("auth.otpFailed"))
        return
      }

      auth.complete2FA()
      await auth.fetchUser()
      queryClient.clear()
      toast.success(t("auth.otpSuccess"))
      enter()
    } catch (error) {
      setOtp("")
      setError(OTP_FIELD_ID, () =>
        error instanceof Error ? error.message : t("auth.otpFailed")
      )
    } finally {
      setPending(false)
    }
  }

  return (
    <AuthShell
      title={needs2FA ? t("auth.otpTitle") : t("auth.signInTitle", BRAND_NAME)}
      description={needs2FA ? t("auth.otpDesc") : t("auth.signInDesc")}
    >
          {/* `noValidate`: without it the browser's own bubble fires first and
              the styled FieldError never renders. */}
          <form
            className="flex flex-col gap-5"
            noValidate
            onSubmit={needs2FA ? handleVerify : handleSubmit}
          >
            <FieldGroup className="gap-4">
              {needs2FA ? (
                <Field className="gap-2">
                  <FieldLabel htmlFor={OTP_FIELD_ID}>
                    {t("auth.otpLabel")}
                  </FieldLabel>
                  <Input
                    id={OTP_FIELD_ID}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    className="bg-background"
                    value={otp}
                    aria-invalid={Boolean(errors[OTP_FIELD_ID])}
                    onChange={(event) => {
                      setOtp(event.target.value)
                      clearError(OTP_FIELD_ID)
                    }}
                  />
                  {errors[OTP_FIELD_ID] ? (
                    <FieldError>{errors[OTP_FIELD_ID]}</FieldError>
                  ) : (
                    <FieldDescription>{t("auth.otpBackup")}</FieldDescription>
                  )}
                </Field>
              ) : (
                <>
                  <Field className="gap-2">
                    <FieldLabel htmlFor={FIELD_ID}>{t("auth.email")}</FieldLabel>
                    <Input
                      id={FIELD_ID}
                      type="email"
                      autoComplete="email"
                      placeholder="name@company.com"
                      className="bg-background"
                      value={email}
                      aria-invalid={Boolean(errors[FIELD_ID])}
                      onChange={(event) => {
                        setEmail(event.target.value)
                        clearError(FIELD_ID)
                      }}
                    />
                    {errors[FIELD_ID] ? (
                      <FieldError>{errors[FIELD_ID]}</FieldError>
                    ) : null}
                  </Field>

                  <Field className="gap-2">
                    <div className="flex items-center justify-between">
                      <FieldLabel htmlFor={PASSWORD_FIELD_ID}>
                        {t("auth.password")}
                      </FieldLabel>
                      <Link
                        to="/forgot-password"
                        className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                      >
                        {t("auth.forgotPassword")}
                      </Link>
                    </div>
                    <Input
                      id={PASSWORD_FIELD_ID}
                      type="password"
                      autoComplete="current-password"
                      className="bg-background"
                      value={password}
                      aria-invalid={Boolean(errors[PASSWORD_FIELD_ID])}
                      onChange={(event) => {
                        setPassword(event.target.value)
                        clearError(PASSWORD_FIELD_ID)
                      }}
                    />
                    {errors[PASSWORD_FIELD_ID] ? (
                      <FieldError>{errors[PASSWORD_FIELD_ID]}</FieldError>
                    ) : null}
                  </Field>
                </>
              )}
            </FieldGroup>

            {/* Stays enabled: a greyed-out button can never explain what is
                missing. `validate()` does. 只在请求在途时禁用，防重复提交。 */}
            <Button type="submit" className="w-full" disabled={pending}>
              {needs2FA ? t("auth.otpVerify") : t("auth.signInBtn")}
              <ArrowRightIcon aria-hidden="true" data-icon="inline-end" />
            </Button>
          </form>

          {setupRequired ? (
            <TwoFactorSetupDialog
              open
              onOpenChange={(open) => {
                if (!open) void handleSetupCancel()
              }}
              onDone={() => void handleSetupDone()}
            />
          ) : null}

          {/* 模板这里是三个演示用的社交登录按钮。SignalDesk 的第三方登录是企业身份源
              （SAML 与 OIDC），列表由 /api/sso/providers 下发，还带强制登录与应急账号
              两种模式，跟演示按钮不是一回事。整块跟 SSO 设置页一起放到第 4 期接，
              先不留一排点了没反应的按钮。 */}
    </AuthShell>
  )
}
