// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute, getRouteApi } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { isManager } from "@/lib/roles"
import { fetchSchedules } from "@/features/oncall/api"
import { SchedulesPanel } from "@/features/oncall/components/schedules-panel"

const appRoute = getRouteApi("/_app")

export const Route = createFileRoute("/_app/oncall/schedules")({
  // 403（报单人）在 fetchSchedules 里吞成 forbidden，loader 不会崩
  loader: async () => ({ schedules: await fetchSchedules() }),
  component: SchedulesPage,
})

function SchedulesPage() {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const { schedules } = Route.useLoaderData()
  return (
    <section aria-label={t("oncall.schedule.title")} className="flex flex-col gap-5">
      <SchedulesPanel canManage={isManager(user?.role)} initialData={schedules} />
    </section>
  )
}
