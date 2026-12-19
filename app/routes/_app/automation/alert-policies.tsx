// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute, getRouteApi } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { isManager } from "@/lib/roles"
import {
  canSilence,
  fetchMaintenanceWindows,
  type Listed,
  type MaintenanceWindow,
} from "@/features/automation/alert-policies/api"
import { AlertPolicyPanel } from "@/features/automation/alert-policies/alert-policy-panel"
import { MaintenanceWindowsPanel } from "@/features/automation/alert-policies/maintenance-windows-panel"
import { SilencesPanel } from "@/features/automation/alert-policies/silences-panel"

const appRoute = getRouteApi("/_app")

export const Route = createFileRoute("/_app/automation/alert-policies")({
  // 403（报单人等）在 fetchMaintenanceWindows 里吞成 forbidden，loader 不会崩
  loader: async (): Promise<{ windows: Listed<MaintenanceWindow> }> => ({
    windows: await fetchMaintenanceWindows(),
  }),
  component: AlertPoliciesPage,
})

// 页头与页签条挂在 /automation 布局路由上，这里只渲染自己那块
function AlertPoliciesPage() {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const { windows } = Route.useLoaderData()
  return (
    <section aria-label={t("alertPolicy.title")} className="flex flex-col gap-5">
      <AlertPolicyPanel canManage={isManager(user?.role)} />
      <MaintenanceWindowsPanel canManage={isManager(user?.role)} initialData={windows} />
      <SilencesPanel canSilence={canSilence(user?.role)} canManage={isManager(user?.role)} />
    </section>
  )
}
