// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { AuthShell } from "@/features/auth/components/auth9/auth"
import { ForgotPasswordForm } from "@/features/auth/components/forgot-password-form"

// 公开页：挂在 _auth 之下，不经过 _app 的登录守卫
export const Route = createFileRoute("/_auth/forgot-password")({
  component: ForgotPasswordPage,
})

function ForgotPasswordPage() {
  const { t } = useLanguage()
  return (
    <AuthShell title={t("auth.forgotTitle")} description={t("auth.forgotDesc")}>
      <ForgotPasswordForm />
    </AuthShell>
  )
}
