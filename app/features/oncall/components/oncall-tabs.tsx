// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 值班区的页签条，写法照 features/automation/components/automation-tabs.tsx：URL 是唯一真源。
 */

import { Link, useMatchRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"

const ONCALL_TABS = [
  { value: "now", labelKey: "oncall.tab.now", to: "/oncall" },
  { value: "schedules", labelKey: "oncall.tab.schedules", to: "/oncall/schedules" },
  { value: "pages", labelKey: "oncall.tab.pages", to: "/oncall/pages" },
  { value: "handovers", labelKey: "oncall.tab.handovers", to: "/oncall/handovers" },
] as const

export function OnCallTabs() {
  const { t } = useLanguage()
  const matchRoute = useMatchRoute()
  // 首页签是 /oncall 本身，fuzzy 会把所有子页都算成它，故只有它精确匹配
  const activeTab = ONCALL_TABS.find((tab) => matchRoute({ to: tab.to, fuzzy: tab.value !== "now" }))?.value

  return (
    <Tabs value={activeTab}>
      <TabsList aria-label={t("oncall.title")}>
        {ONCALL_TABS.map((tab) => (
          <TabsTrigger key={tab.value} value={tab.value} nativeButton={false} render={<Link to={tab.to} />}>
            {t(tab.labelKey)}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )
}
