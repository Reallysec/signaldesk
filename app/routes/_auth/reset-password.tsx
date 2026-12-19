// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { AuthShell } from "@/features/auth/components/auth9/auth"
import { ResetPasswordForm } from "@/features/auth/components/reset-password-form"

// 公开页：后端重置邮件指向 /reset-password?token=，token 从 search 读，SSR 也拿得到
export const Route = createFileRoute("/_auth/reset-password")({
  validateSearch: (search: Record<string, unknown>): { token?: string } =>
    typeof search.token === "string" && search.token ? { token: search.token } : {},
  component: ResetPasswordPage,
})

function ResetPasswordPage() {
  const { t } = useLanguage()
  const { token = "" } = Route.useSearch()
  return (
    <AuthShell title={t("auth.resetTitle")} description={t("auth.resetDesc")}>
      <ResetPasswordForm token={token} />
    </AuthShell>
  )
}
