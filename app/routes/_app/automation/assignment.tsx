// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute, getRouteApi } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { isManager } from "@/lib/roles"
import { fetchAssignmentRules, type AssignmentRulesResult } from "@/features/automation/assignment/api"
import { AssignmentRulesPanel } from "@/features/automation/assignment/assignment-rules-panel"

const appRoute = getRouteApi("/_app")

export const Route = createFileRoute("/_app/automation/assignment")({
  // 403 在 fetchAssignmentRules 里吞成 forbidden，低权账号打开不会把 loader 打崩
  loader: async (): Promise<{ rules: AssignmentRulesResult }> => ({
    rules: await fetchAssignmentRules(),
  }),
  component: AssignmentPage,
})

// 页头与页签条挂在 /automation 布局路由上，这里只渲染自己那块
function AssignmentPage() {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const { rules } = Route.useLoaderData()
  return (
    <section aria-label={t("assignment.title")}>
      {/* 规则与轮询 / 最小负载策略是社区版能力，付费策略在抽屉下拉里单独标注 */}
      <AssignmentRulesPanel canManage={isManager(user?.role)} initialData={rules} />
    </section>
  )
}
