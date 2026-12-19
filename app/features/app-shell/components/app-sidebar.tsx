// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Source: https://reui.io/r/base-nova/app-shell-7.json - file `components/app-sidebar.tsx`
// Edits:
//   1. Relocated from src/components/blocks/app-shell-7/components/ to
//      src/features/app-shell/components/. The whole directory moved together,
//      so every relative import is the block's own and unchanged.
//   Nothing else is changed: no className, no structure, no seed data. The
//   block's demo content stands until the developer directs otherwise.
//   2. SignalDesk: `NEWS_ARTICLES` is replaced by GET /api/announcements
//      (features/app-shell/api.ts), mapped onto the block's NewsArticle shape:
//      title, summary = first line of the body cut at 80 characters, level for
//      the icon tile, and `to` = /settings/announcements for roles that manage
//      them. Fetched on the client; with no announcement the block is not
//      mounted at all.
import { useMemo } from "react"
import { getRouteApi } from "@tanstack/react-router"

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  useSidebar,
} from "@/components/ui/sidebar"

import { isManager } from "@/lib/roles"
import { useVisibleAnnouncements } from "../api"
import type { NewsArticle } from "./data"
import { NavMain } from "./nav-main"
import { NavUser } from "./nav-user"
import { SearchForm } from "./search-form"
import { SidebarNews } from "./sidebar-news"
import { SidebarRailToggle } from "./sidebar-rail-toggle"

const SUMMARY_MAX = 80

const appRoute = getRouteApi("/_app")

// ── App Sidebar ──

export function AppSidebar() {
  const { isMobile } = useSidebar()
  const { user } = appRoute.useLoaderData()
  const { data: announcements } = useVisibleAnnouncements()
  const articles = useMemo<NewsArticle[]>(() => {
    // 管理角色点卡片去公告管理页；其他人只看，卡片不跳转
    const to = isManager(user?.role) ? "/settings/announcements" : undefined
    return (announcements ?? []).map((item) => {
      const firstLine = item.content.split(/\r?\n/, 1)[0].trim()
      return {
        id: item.id,
        title: item.title,
        summary:
          firstLine.length > SUMMARY_MAX
            ? `${firstLine.slice(0, SUMMARY_MAX)}…`
            : firstLine,
        level: item.level,
        to,
      }
    })
  }, [announcements, user?.role])

  return (
    <Sidebar
      collapsible="icon"
      className="top-(--header-height) h-[calc(100svh-var(--header-height))]!"
    >
      {/* Header */}
      <SidebarHeader className="flex flex-row items-center px-4 in-data-[state=collapsed]:flex-col in-data-[state=collapsed]:items-start in-data-[state=collapsed]:justify-center">
        <div className="w-full flex-1 pt-2">
          <SearchForm />
        </div>
      </SidebarHeader>

      {/* Sidebar */}
      <SidebarContent className="gap-2 px-2">
        <NavMain />

        <div className="mt-auto">
          {/* 没有公告就不挂：SidebarNews 的「都看完了」初值在挂载时定，空着挂上去
              会让后来才到的公告没有那句收尾 */}
          {articles.length > 0 ? <SidebarNews articles={articles} /> : null}
        </div>
      </SidebarContent>

      {/* Footer */}
      {/* customize: mt-2 keeps a fixed gap above the footer so the news card never butts against it when the viewport shrinks and the content scrolls */}
      {/* `pb-4` so the sidebar's vertical padding is symmetric. Measured: the
          search input sits 16px below the sidebar's top edge (SidebarHeader's
          own `py-2` plus the `pt-2` on the wrapper around SearchForm), while
          the account card sat only 8px above the bottom — the footer primitive
          ships `p-2`. Design decision. */}
      <SidebarFooter className="mt-2 gap-2 px-4 pb-4">
        {/* 2026-11-16 用户要求去掉卡片下面的「技术支持 RST」厂商署名 */}
        <NavUser />
      </SidebarFooter>

      {!isMobile && <SidebarRailToggle />}
    </Sidebar>
  )
}
