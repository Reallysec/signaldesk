// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute, getRouteApi } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { isManager } from "@/lib/roles"
import { fetchOnCallNow, useOnCallNow } from "@/features/oncall/api"
import { CalendarPanel } from "@/features/oncall/components/calendar-panel"
import { OnCallNowPanel } from "@/features/oncall/components/oncall-now-panel"
import { PageDetailCard } from "@/features/oncall/components/page-detail-card"

const appRoute = getRouteApi("/_app")

export const Route = createFileRoute("/_app/oncall/")({
  // ?page= 来自值班呼叫的站内信链接：把那次呼叫排在最前并高亮
  validateSearch: (search: Record<string, unknown>): { page?: string } =>
    typeof search.page === "string" && search.page ? { page: search.page } : {},
  // 报单人在 /api/oncall 一律 403：吞掉，界面显示空态而不是把 loader 打崩
  loader: async () => ({ now: await fetchOnCallNow().catch(() => undefined) }),
  component: OnCallNowPage,
})

function OnCallNowPage() {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const { now } = Route.useLoaderData()
  const { page } = Route.useSearch()
  const { data } = useOnCallNow(now)
  const schedules = (data?.schedules ?? []).filter((s) => s.isActive)
  return (
    <section aria-label={t("oncall.now.title")} className="flex flex-col gap-5">
      {page ? <PageDetailCard pageId={page} /> : null}
      <OnCallNowPanel initialNow={now} highlightPageId={page} currentUserId={user?.userId} />
      <CalendarPanel schedules={schedules} currentUserId={user?.userId} canManage={isManager(user?.role)} />
    </section>
  )
}
