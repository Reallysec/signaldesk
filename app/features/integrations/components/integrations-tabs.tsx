// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 接入区的页签条。写法照 features/settings/components/settings-tabs.tsx：
 * Tabs 原样、URL 是唯一真源、每个 TabsTrigger 就是一个 Link。
 *
 * 旧页（src/features/integrations/index.tsx）是一个页面里五个 Tabs，切页签不进
 * URL，刷新回到第一个。这里拆成五条子路由，深链与后退都成立。
 */

import { Link, useMatchRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"

const INTEGRATION_TABS = [
  { value: "webhooks", labelKey: "operations.tabWebhook", to: "/integrations" },
  { value: "api-keys", labelKey: "operations.tabApiKeys", to: "/integrations/api-keys" },
  { value: "email", labelKey: "operations.tabEmail", to: "/integrations/email" },
  { value: "telegram", labelKey: "soc.telegram.tab", to: "/integrations/telegram" },
  { value: "inbound", labelKey: "operations.tabInboundMail", to: "/integrations/inbound" },
  { value: "templates", labelKey: "tpl.title", to: "/integrations/templates" },
  { value: "connectors", labelKey: "socConn.tab", to: "/integrations/connectors" },
] as const

export function IntegrationsTabs() {
  const { t } = useLanguage()
  const matchRoute = useMatchRoute()

  // Webhook 是 /integrations 本身，fuzzy 会把所有子页都算成它，故只有它精确匹配
  const activeTab = INTEGRATION_TABS.find((tab) =>
    matchRoute({ to: tab.to, fuzzy: tab.value !== "webhooks" })
  )?.value

  return (
    <Tabs value={activeTab}>
      <TabsList aria-label={t("integrations.title")}>
        {INTEGRATION_TABS.map((tab) => (
          <TabsTrigger
            key={tab.value}
            value={tab.value}
            nativeButton={false}
            render={<Link to={tab.to} search={true} />}
          >
            {t(tab.labelKey)}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )
}
