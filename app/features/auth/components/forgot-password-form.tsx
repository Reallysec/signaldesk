// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 忘记密码：旧前端 forgot-password-form.tsx 的移植，换成 auth-9 的字段与按钮。
 * 后端为防枚举无论邮箱是否存在都回成功，前端统一展示「已发送」。
 */

import { useState, type ComponentProps } from "react"
import { Link } from "@tanstack/react-router"
import { ArrowRightIcon, MailCheckIcon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/context/language-provider"
import { useFormErrors } from "@/features/shared/use-form-errors"
import { apiFetch } from "@/lib/api"

type FormSubmitEvent = Parameters<NonNullable<ComponentProps<"form">["onSubmit"]>>[0]

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const FIELD_ID = "forgot-email"

export function ForgotPasswordForm() {
  const { t } = useLanguage()
  const [email, setEmail] = useState("")
  const [pending, setPending] = useState(false)
  const [sent, setSent] = useState(false)
  const { errors, validate, clearError } = useFormErrors()

  const rules = {
    [FIELD_ID]: () => {
      const value = email.trim()
      if (!value) return t("auth.emailRequired")
      if (!EMAIL_PATTERN.test(value)) return t("auth.emailInvalid")
      return undefined
    },
  }

  async function handleSubmit(event: FormSubmitEvent) {
    event.preventDefault()
    if (!validate(rules)) return
    setPending(true)
    try {
      const res = await apiFetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
      })
      if (!res.ok) throw new Error(t("auth.forgotError"))
      setSent(true)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("auth.forgotError"))
    } finally {
      setPending(false)
    }
  }

  if (sent) {
    return (
      <div className="flex flex-col items-center gap-3 py-4 text-center">
        <MailCheckIcon className="size-10 text-success" aria-hidden="true" />
        <p className="text-sm text-muted-foreground">{t("auth.forgotSentHint")}</p>
        <Link to="/sign-in" className="text-sm underline underline-offset-4">
          {t("auth.signInLink")}
        </Link>
      </div>
    )
  }

  return (
    <form className="flex flex-col gap-5" noValidate onSubmit={handleSubmit}>
      <FieldGroup className="gap-4">
        <Field className="gap-2">
          <FieldLabel htmlFor={FIELD_ID}>{t("auth.email")}</FieldLabel>
          <Input
            id={FIELD_ID}
            type="email"
            autoComplete="email"
            autoFocus
            placeholder="name@company.com"
            className="bg-background"
            value={email}
            aria-invalid={Boolean(errors[FIELD_ID])}
            onChange={(event) => {
              setEmail(event.target.value)
              clearError(FIELD_ID)
            }}
          />
          {errors[FIELD_ID] ? <FieldError>{errors[FIELD_ID]}</FieldError> : null}
        </Field>
      </FieldGroup>

      <Button type="submit" className="w-full" disabled={pending}>
        {t("auth.forgotContinue")}
        <ArrowRightIcon aria-hidden="true" data-icon="inline-end" />
      </Button>

      <p className="text-center text-sm text-muted-foreground">
        {t("auth.hasAccount")}{" "}
        <Link to="/sign-in" className="text-foreground underline underline-offset-4">
          {t("auth.signInLink")}
        </Link>
      </p>
    </form>
  )
}
