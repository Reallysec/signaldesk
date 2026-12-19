// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Outlet, createFileRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { PageHeader } from "@/features/shared/page-header"
import { SettingsTabs } from "@/features/settings/components/settings-tabs"

/**
 * Settings 的布局路由：页头 + 页签条挂在这里，子路由只渲染自己那块。
 * 形态照 /account（account.tsx）。`@container` 的用处见 tickets.tsx 头注释。
 */
export const Route = createFileRoute("/_app/settings")({
  component: SettingsLayout,
})

function SettingsLayout() {
  const { t } = useLanguage()
  return (
    <div className="@container mx-auto flex w-full max-w-[71rem] flex-col gap-5">
      <PageHeader
        page={t("settings.title")}
      />
      <SettingsTabs />
      <Outlet />
    </div>
  )
}
