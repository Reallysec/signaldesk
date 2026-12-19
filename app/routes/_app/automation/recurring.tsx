// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute, getRouteApi } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { isManager } from "@/lib/roles"
import { fetchRecurringRules, type RecurringRulesResult } from "@/features/automation/recurring/api"
import { RecurringRulesPanel } from "@/features/automation/recurring/recurring-rules-panel"

const appRoute = getRouteApi("/_app")

export const Route = createFileRoute("/_app/automation/recurring")({
  // 403 在 fetchRecurringRules 里吞成 forbidden，低权账号打开不会把 loader 打崩
  loader: async (): Promise<{ recurringRules: RecurringRulesResult }> => ({
    recurringRules: await fetchRecurringRules(),
  }),
  component: RecurringPage,
})

// 页头与页签条挂在 /automation 布局路由上，这里只渲染自己那块
function RecurringPage() {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const { recurringRules } = Route.useLoaderData()
  return (
    <section aria-label={t("recurring.title")}>
      <RecurringRulesPanel canManage={isManager(user?.role)} initialData={recurringRules} />
    </section>
  )
}
