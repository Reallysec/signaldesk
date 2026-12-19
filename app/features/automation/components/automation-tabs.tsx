// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 自动化区的页签条。写法照 features/integrations/components/integrations-tabs.tsx：
 * Tabs 原样、URL 是唯一真源、每个 TabsTrigger 就是一个 Link。
 *
 * 旧页（src/features/automation/index.tsx）是一个页面里四个 Tabs，切页签不进
 * URL，刷新回到第一个。这里拆成四条子路由，深链与后退都成立。
 */

import { Link, useMatchRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { LockMark } from "@/features/shared/edition-badge"

// feature：付费页签，未授权照样显示、点进去是锁定页，页签上加锁标
const AUTOMATION_TABS = [
  { value: "sla", labelKey: "operations.tabSla", to: "/automation" },
  { value: "assignment", labelKey: "operations.tabAssignment", to: "/automation/assignment" },
  { value: "rules", labelKey: "operations.tabAutomation", to: "/automation/rules", feature: "automation_rules" },
  { value: "recurring", labelKey: "operations.tabRecurring", to: "/automation/recurring" },
  { value: "alert-policies", labelKey: "alertPolicy.tab", to: "/automation/alert-policies" },
] as const

export function AutomationTabs() {
  const { t } = useLanguage()
  const matchRoute = useMatchRoute()

  // SLA 是 /automation 本身，fuzzy 会把所有子页都算成它，故只有它精确匹配
  const activeTab = AUTOMATION_TABS.find((tab) =>
    matchRoute({ to: tab.to, fuzzy: tab.value !== "sla" })
  )?.value

  return (
    <Tabs value={activeTab}>
      <TabsList aria-label={t("automationPage.title")}>
        {AUTOMATION_TABS.map((tab) => (
          <TabsTrigger
            key={tab.value}
            value={tab.value}
            nativeButton={false}
            render={<Link to={tab.to} search={true} />}
          >
            {t(tab.labelKey)}
            {"feature" in tab ? <LockMark feature={tab.feature} /> : null}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )
}
