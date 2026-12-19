// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 重置密码：旧前端 reset-password-form.tsx 的移植。token 由路由的 search 传进来，
 * 不再在组件里读 window.location（SSR 那一趟没有 window）。
 * 密码强度规则以后端 password-policy 为准，这里只做最短长度，后端的报错原样展示。
 */

import { useState, type ComponentProps } from "react"
import { Link, useNavigate } from "@tanstack/react-router"
import { ArrowRightIcon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/context/language-provider"
import { useFormErrors } from "@/features/shared/use-form-errors"
import { apiJson } from "@/lib/api"

type FormSubmitEvent = Parameters<NonNullable<ComponentProps<"form">["onSubmit"]>>[0]

const PASSWORD_ID = "reset-password"
const CONFIRM_ID = "reset-confirm"

/** invite：邀请链接设首个密码，同一个接口（token 机制与重置密码相同），只换文案 */
export function ResetPasswordForm({ token, mode = "reset" }: { token: string; mode?: "reset" | "invite" }) {
  const { t } = useLanguage()
  const navigate = useNavigate()
  const [password, setPassword] = useState("")
  const [confirm, setConfirm] = useState("")
  const [pending, setPending] = useState(false)
  const { errors, validate, clearError } = useFormErrors()

  const rules = {
    [PASSWORD_ID]: () =>
      password.length >= 8 ? undefined : t("auth.passwordMinSignUp"),
    [CONFIRM_ID]: () => {
      if (!confirm) return t("auth.confirmPasswordRequired")
      if (confirm !== password) return t("auth.passwordMismatch")
      return undefined
    },
  }

  async function handleSubmit(event: FormSubmitEvent) {
    event.preventDefault()
    if (!validate(rules)) return
    setPending(true)
    try {
      const res = await apiJson<null>("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      })
      if (!res.ok) {
        throw new Error(
          res.raw?.error?.message || res.raw?.message || t("auth.resetFailed")
        )
      }
      toast.success(t(mode === "invite" ? "auth.inviteSuccess" : "auth.resetSuccess"))
      void navigate({ to: "/sign-in", replace: true })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("auth.resetFailed"))
    } finally {
      setPending(false)
    }
  }

  if (!token) {
    return (
      <div className="flex flex-col gap-3 text-center">
        <p className="text-sm text-destructive">
          {t(mode === "invite" ? "auth.inviteInvalidToken" : "auth.resetInvalidToken")}
        </p>
        {mode === "invite" ? null : (
          <Link to="/forgot-password" className="text-sm underline underline-offset-4">
            {t("auth.forgotTitle")}
          </Link>
        )}
      </div>
    )
  }

  return (
    <form className="flex flex-col gap-5" noValidate onSubmit={handleSubmit}>
      <FieldGroup className="gap-4">
        <Field className="gap-2">
          <FieldLabel htmlFor={PASSWORD_ID}>{t("auth.newPassword")}</FieldLabel>
          <Input
            id={PASSWORD_ID}
            type="password"
            autoComplete="new-password"
            autoFocus
            className="bg-background"
            value={password}
            aria-invalid={Boolean(errors[PASSWORD_ID])}
            onChange={(event) => {
              setPassword(event.target.value)
              clearError(PASSWORD_ID)
            }}
          />
          {errors[PASSWORD_ID] ? <FieldError>{errors[PASSWORD_ID]}</FieldError> : null}
        </Field>

        <Field className="gap-2">
          <FieldLabel htmlFor={CONFIRM_ID}>{t("auth.confirmPassword")}</FieldLabel>
          <Input
            id={CONFIRM_ID}
            type="password"
            autoComplete="new-password"
            className="bg-background"
            value={confirm}
            aria-invalid={Boolean(errors[CONFIRM_ID])}
            onChange={(event) => {
              setConfirm(event.target.value)
              clearError(CONFIRM_ID)
            }}
          />
          {errors[CONFIRM_ID] ? <FieldError>{errors[CONFIRM_ID]}</FieldError> : null}
        </Field>
      </FieldGroup>

      <Button type="submit" className="w-full" disabled={pending}>
        {t(mode === "invite" ? "auth.inviteSubmit" : "auth.resetSubmit")}
        <ArrowRightIcon aria-hidden="true" data-icon="inline-end" />
      </Button>
    </form>
  )
}
