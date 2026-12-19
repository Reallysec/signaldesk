// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute, getRouteApi } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { isManager } from "@/lib/roles"
import { fetchAnnouncements, type AnnouncementsResult } from "@/features/settings/announcements/api"
import { AnnouncementsPanel } from "@/features/settings/announcements/announcements-panel"

const appRoute = getRouteApi("/_app")

export const Route = createFileRoute("/_app/settings/announcements")({
  // 403 在 fetchAnnouncements 里吞成 forbidden，低权账号打开不会把 loader 打崩
  loader: async (): Promise<{ announcements: AnnouncementsResult }> => ({
    announcements: await fetchAnnouncements(),
  }),
  component: AnnouncementsPage,
})

// 页头与页签条挂在 /settings 布局路由上，这里只渲染自己那块
function AnnouncementsPage() {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const { announcements } = Route.useLoaderData()
  return (
    <section aria-label={t("announcement.title")}>
      <AnnouncementsPanel canManage={isManager(user?.role)} initialData={announcements} />
    </section>
  )
}
