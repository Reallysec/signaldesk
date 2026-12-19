// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * The account section's tab bar.
 *
 * It is the `Tabs` primitive AS SHIPPED — `TabsList` with no `variant` and no
 * class override, so the default segmented pill look renders exactly as
 * `components/ui/tabs.tsx` defines it. Design decision: the shadcn
 * default, not the `variant="line"` icon bar that @reui/profile-2 ships.
 * Nothing here is styled by hand; every class comes from the primitive.
 *
 * THE URL IS THE SOURCE OF TRUTH, never `useState`. Each `TabsTrigger` IS a
 * `Link` to a real route and the active tab is read back off the matched
 * route, so a hard refresh, a deep link and the back button all keep the bar in
 * sync. `nativeButton={false}` tells Base UI to skip native-button semantics,
 * which is correct for a tab that is really a link. When nothing matches,
 * nothing is highlighted — never fall back to the first tab.
 *
 * `search={true}` carries the product filter across, like every other internal
 * link in this app.
 */

import { Link, useMatchRoute } from "@tanstack/react-router"

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useLanguage } from "@/context/language-provider"

import type { TFn } from "./data"

// Order is the owner's, 2026-08-18: Preferences before Billing, and the avatar
// menu lists the same three in the same order.
// 模块级拿不到 t，改成接收 t 的函数
const getAccountTabs = (t: TFn) =>
  [
    { value: "profile", label: t("settings.profileTitle"), to: "/account/profile" },
    {
      value: "preferences",
      label: t("account.tabs.preferences"),
      to: "/account/preferences",
    },
    // 账户安全（改密码、2FA）是 SignalDesk 旧页的功能，模板没有；模板的 Billing 页签已删
    { value: "security", label: t("account.security"), to: "/account/security" },
  ] as const

export function AccountTabs() {
  const matchRoute = useMatchRoute()
  const { t } = useLanguage()
  const ACCOUNT_TABS = getAccountTabs(t)

  const activeTab = ACCOUNT_TABS.find((tab) =>
    matchRoute({ to: tab.to, fuzzy: true })
  )?.value

  return (
    <Tabs value={activeTab}>
      <TabsList aria-label={t("account.tabs.ariaLabel")}>
        {ACCOUNT_TABS.map((tab) => (
          <TabsTrigger
            key={tab.value}
            value={tab.value}
            nativeButton={false}
            render={<Link to={tab.to} search={true} />}
          >
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )
}
