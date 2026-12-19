// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { AuthShell } from "@/features/auth/components/auth9/auth"
import { SurveyForm } from "@/features/auth/components/survey-form"

// 公开页：结案满意度邮件指向 /survey?token=，凭 token 评分，不需要登录
export const Route = createFileRoute("/_auth/survey")({
  validateSearch: (search: Record<string, unknown>): { token?: string } =>
    typeof search.token === "string" && search.token ? { token: search.token } : {},
  component: SurveyPage,
})

function SurveyPage() {
  const { t } = useLanguage()
  const { token = "" } = Route.useSearch()
  return (
    <AuthShell title={t("survey.title")} description={t("survey.onceOnly")}>
      <SurveyForm token={token} />
    </AuthShell>
  )
}
