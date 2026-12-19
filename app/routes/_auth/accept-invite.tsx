// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { AuthShell } from "@/features/auth/components/auth9/auth"
import { ResetPasswordForm } from "@/features/auth/components/reset-password-form"

// 公开页：邀请邮件指向 /accept-invite?token=，与 /reset-password 同一套 token 机制，只换文案
export const Route = createFileRoute("/_auth/accept-invite")({
  validateSearch: (search: Record<string, unknown>): { token?: string } =>
    typeof search.token === "string" && search.token ? { token: search.token } : {},
  component: AcceptInvitePage,
})

function AcceptInvitePage() {
  const { t } = useLanguage()
  const { token = "" } = Route.useSearch()
  return (
    <AuthShell title={t("auth.inviteTitle")} description={t("auth.inviteDesc")}>
      <ResetPasswordForm token={token} mode="invite" />
    </AuthShell>
  )
}
