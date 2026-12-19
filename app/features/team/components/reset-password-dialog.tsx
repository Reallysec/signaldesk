// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 管理员给某个成员重置密码。壳照 settings/components/add-domain-dialog.tsx
 * （同一模板的小对话框 + FieldGroup + useFormErrors）。
 *
 * 校验规则照后端 server/lib/password-policy.ts（8 位、大小写、数字、特殊字符），
 * 后端 passwordSchema 才是真门禁。「生成」复用邀请抽屉那种临时密码；重置成功后密码在 toast 里给出一次，
 * 管理员自己转交，被改者所有会话作废。
 */

import { useState, type FormEvent, type ReactElement } from "react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useFormErrors } from "@/features/shared/use-form-errors"
import { useResetUserPassword, type TeamUser } from "../api"

const FORM_ID = "reset-password-form"

function tempPassword(): string {
  const bytes = new Uint8Array(6)
  crypto.getRandomValues(bytes)
  const tail = Array.from(bytes, (b) => (b % 36).toString(36)).join("")
  // 后端 passwordSchema 要大写、小写、数字、特殊字符各一
  return `Tmp${tail}1a!`
}

export function ResetPasswordDialog({
  member,
  children,
}: {
  member: TeamUser
  children: ReactElement
}) {
  const { t } = useLanguage()
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState("")
  const [confirm, setConfirm] = useState("")
  const { errors, validate, clearError, resetErrors } = useFormErrors()
  const reset = useResetUserPassword()

  const rules = {
    "reset-password": () => {
      if (password.length < 8) return t("validation.passwordMin8")
      if (!/[A-Z]/.test(password)) return t("validation.passwordUppercase")
      if (!/[a-z]/.test(password)) return t("validation.passwordLowercase")
      if (!/\d/.test(password)) return t("validation.passwordDigit")
      if (!/[^A-Za-z0-9]/.test(password)) return t("validation.passwordSpecial")
      return undefined
    },
    "reset-password-confirm": () =>
      password === confirm ? undefined : t("validation.passwordMismatch"),
  }

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) {
      setPassword("")
      setConfirm("")
      resetErrors()
    }
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (!validate(rules)) return
    reset.mutate(
      { id: member.id, password },
      {
        onSuccess: () => {
          toast.success(t("team.resetPasswordDone"), { description: password })
          handleOpenChange(false)
        },
        onError: (error) => toast.error(error.message),
      }
    )
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger render={children} />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("team.resetPassword")}</DialogTitle>
          <DialogDescription>{t("team.resetPasswordDesc", member.name)}</DialogDescription>
        </DialogHeader>

        <form id={FORM_ID} noValidate onSubmit={handleSubmit}>
          <FieldGroup className="gap-4">
            <Field className="gap-1.5">
              <div className="flex items-center justify-between">
                <FieldLabel htmlFor="reset-password">{t("team.newPassword")}</FieldLabel>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    const next = tempPassword()
                    setPassword(next)
                    setConfirm(next)
                    resetErrors()
                  }}
                >
                  {t("team.generatePassword")}
                </Button>
              </div>
              <Input
                id="reset-password"
                type="text"
                autoComplete="off"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value)
                  clearError("reset-password")
                }}
              />
              {errors["reset-password"] ? <FieldError>{errors["reset-password"]}</FieldError> : null}
            </Field>
            <Field className="gap-1.5">
              <FieldLabel htmlFor="reset-password-confirm">{t("team.confirmPassword")}</FieldLabel>
              <Input
                id="reset-password-confirm"
                type="text"
                autoComplete="off"
                value={confirm}
                onChange={(event) => {
                  setConfirm(event.target.value)
                  clearError("reset-password-confirm")
                }}
              />
              {errors["reset-password-confirm"] ? (
                <FieldError>{errors["reset-password-confirm"]}</FieldError>
              ) : null}
            </Field>
          </FieldGroup>
        </form>

        <DialogFooter>
          <DialogClose render={<Button type="button" variant="ghost" size="default" />}>
            {t("common.cancel")}
          </DialogClose>
          <Button type="submit" form={FORM_ID} size="default" disabled={reset.isPending}>
            {t("team.resetPassword")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
