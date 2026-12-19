// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute, getRouteApi } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { isManager } from "@/lib/roles"
import { fetchSlaRules, type SlaRulesResult } from "@/features/automation/sla/api"
import { SlaRulesPanel } from "@/features/automation/sla/sla-rules-panel"

const appRoute = getRouteApi("/_app")

export const Route = createFileRoute("/_app/automation/")({
  // 403 在 fetchSlaRules 里吞成 forbidden，低权账号打开不会把 loader 打崩
  loader: async (): Promise<{ slaRules: SlaRulesResult }> => ({
    slaRules: await fetchSlaRules(),
  }),
  component: SlaPage,
})

// 页头与页签条挂在 /automation 布局路由上，这里只渲染自己那块
function SlaPage() {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const { slaRules } = Route.useLoaderData()
  return (
    <section aria-label={t("sla.title")}>
      <SlaRulesPanel canManage={isManager(user?.role)} initialData={slaRules} />
    </section>
  )
}
