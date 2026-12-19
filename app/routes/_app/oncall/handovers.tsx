// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute, getRouteApi, useNavigate } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { isManager } from "@/lib/roles"
import { useSchedules } from "@/features/oncall/api"
import { HandoversPanel } from "@/features/oncall/components/handovers-panel"

const appRoute = getRouteApi("/_app")

export const Route = createFileRoute("/_app/oncall/handovers")({
  // ?id= 指向某张交接单（交接班站内信的链接）：打开详情抽屉
  validateSearch: (search: Record<string, unknown>): { id?: string } =>
    typeof search.id === "string" && search.id ? { id: search.id } : {},
  component: HandoversPage,
})

function HandoversPage() {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const { id } = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const { data } = useSchedules()
  return (
    <section aria-label={t("oncall.handover.title")} className="flex flex-col gap-5">
      <HandoversPanel
        schedules={data?.items ?? []}
        currentUserId={user?.userId}
        canManage={isManager(user?.role)}
        openId={id}
        onOpenIdChange={(next) => navigate({ search: next ? { id: next } : {} })}
      />
    </section>
  )
}
