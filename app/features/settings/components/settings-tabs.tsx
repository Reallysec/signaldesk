// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Settings 区的页签条。写法照 features/account/components/account-tabs.tsx：
 * Tabs 原样、URL 是唯一真源、每个 TabsTrigger 就是一个 Link。
 *
 * why 页签而不是旧页的左侧 sidebar-nav：模板的多子页区（/account）用的就是这套
 * 页签 + 子路由，Settings 跟它保持一个形态。通用页是模板自带的，排第一。
 */

import { useEffect, useRef } from "react"
import { Link, useMatchRoute } from "@tanstack/react-router"

import { ee } from "@/ee-registry"
import { useLanguage } from "@/context/language-provider"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { LockMark } from "@/features/shared/edition-badge"

// feature：付费页签，未授权照样显示、点进去是锁定页，页签上加锁标
// eePage：页面在 app/ee/，社区版构建里没有就不显示这个页签（路由壳回 404）
const SETTINGS_TABS = [
  { value: "general", labelKey: "settings.general", to: "/settings" },
  { value: "ai", labelKey: "settings.ai", to: "/settings/ai" },
  // 运行模式与脱敏社区版也有；下半的自动处置设置是企业版（automation_rules），在页内自己上锁
  { value: "ai-soc", labelKey: "socActions.settings.tab", to: "/settings/ai-soc" },
  {
    value: "announcements",
    labelKey: "announcement.title",
    to: "/settings/announcements",
  },
  { value: "sso", labelKey: "settings.sso", to: "/settings/sso", feature: "sso", eePage: "settings.sso" },
  {
    value: "tenants",
    labelKey: "settings.tenants",
    to: "/settings/tenants",
    feature: "multi_tenant",
    eePage: "settings.tenants",
  },
  {
    value: "license",
    labelKey: "settings.license.title",
    to: "/settings/license",
  },
  { value: "update", labelKey: "settings.update.title", to: "/settings/update" },
] as const

export function SettingsTabs() {
  const { t } = useLanguage()
  const matchRoute = useMatchRoute()

  // 通用页是 /settings 本身，fuzzy 会把所有子页都算成它，所以只有它用精确匹配
  const activeTab = SETTINGS_TABS.find((tab) =>
    matchRoute({ to: tab.to, fuzzy: tab.value !== "general" })
  )?.value

  // 窄屏下当前页签可能在可视区外（许可证、在线更新排在最后），进页时滚到看得见
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>("[data-active]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [activeTab])

  return (
    // 8 个页签在手机宽度放不下：横向滚动收在页签条里，不撑宽整页。
    // 滚动条藏起来：条只有 32px 高，露出来会压住文字；触屏可滑，方向键切页签时浏览器会把焦点滚进来
    <Tabs value={activeTab} className="min-w-0 max-w-full">
      <TabsList
        ref={listRef}
        aria-label={t("settings.title")}
        className="max-w-full justify-start overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {SETTINGS_TABS.filter((tab) => !("eePage" in tab) || tab.eePage in ee.pages).map((tab) => (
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
