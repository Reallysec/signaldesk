// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Source: https://reui.io/r/base-nova/app-shell-7.json - file `components/data.tsx`
// Edits:
//   1. Relocated from src/components/blocks/app-shell-7/components/ to
//      src/features/app-shell/components/. The whole directory moved together,
//      so every relative import is the block's own and unchanged.
//   2. NAV_MAIN reseeded to the help desk nav on the developer's direction:
//      Dashboard, Tickets, Contacts, Team, Knowledge Base, Reports, Settings.
//      Seven flat items, no children, so the block renders every row through
//      its own LeafNavItem branch. Tickets carries a badge and `isActive`.
//      Icons swapped for the lucide equivalents; the four icons the old seed
//      used and this one does not are dropped from the import list.
//   3. NEWS_ARTICLES rewritten, and its `NewsArticle` shape with it. The
//      block seeded three of the vendor's own release notes, each one linking
//      to an external changelog and hotlinking a photo from images.unsplash.com
//      in a data field, which is the hotlink the Definition of done calls a
//      false pass because no `src="https://"` grep can see it. All three are
//      gone. The cards are now desk announcements grounded in surfaces this
//      template really ships: the ticket board's Waiting Customer column and
//      its paused SLA timer, the knowledge base's Security & Privacy category,
//      and the Reports scorecard. Shape changes, each one forced by that:
//        `href` -> `to`, an internal TanStack Router path, and optional so a
//        card with nothing to open renders no link at all.
//        `image` -> `artwork`, a local path under public/news/, which is what
//        removed the hotlink. The three files are 640x360 JPEGs and they are
//        DECORATION: abstract gradient washes that do not depict the
//        announcement they sit under. Left as they are.
//        This comment previously claimed they were hand-written SVGs each
//        drawing its own announcement - a paused SLA clock, a runbook under a
//        shield, a scorecard of bars. That was never true of the files on
//        disk. Unused since announcements dropped artwork; the files were
//        deleted on 2026-12-16.
//        `accentClassName` and `icon` went with the interim version rather
//        than sitting unused behind an opaque image.
//        `id` added, because dismissal used to key off the href and a card
//        without a link has no key.
//   Data only. No className, no structure, no component was touched, and the
//   rest of this file (workspaces, user, system stats) is still the block's
//   own demo content awaiting direction.
//   4. `labelKey` added to NavItem / NavChild and every NAV_MAIN row but
//      contacts (a template demo page, deleted in phase 5). nav-main renders
//      `t(labelKey)` so the sidebar follows the interface language; `label`
//      stays as the English fallback. USER and NEWS_ARTICLES are no longer
//      imported anywhere: nav-user reads the signed-in operator from the
//      `/_app` loader and sidebar-news reads GET /api/announcements. Both
//      constants go with this file in phase 5.
import { type ReactNode } from "react"

import type { AnnouncementLevel } from "@/features/settings/announcements/api"
import {
  LayoutDashboardIcon,
  TicketIcon,
  ShieldAlertIcon,
  UsersIcon,
  BookOpenIcon,
  ChartColumnIcon,
  PlugIcon,
  WorkflowIcon,
  ListChecksIcon,
  ClipboardCheckIcon,
  GitBranchIcon,
  ServerIcon,
  LifeBuoyIcon,
  PhoneCallIcon,
  SettingsIcon,
} from "lucide-react"

import { MANAGER_ROLES } from "@/lib/roles"

// ── Types ──

export type NavChild = {
  id: string
  label: string
  /** 字典键；有它就 t() 出来，没有（contacts 演示项）就显示 label */
  labelKey?: string
  to: string
  isActive?: boolean
}

export type NavItem = {
  id: string
  label: string
  labelKey?: string
  to: string
  icon: ReactNode
  badge?: string | number
  isActive?: boolean
  children?: NavChild[]
  /** 只有这些角色看得到；不填对内部角色全开放。报单人另走 REPORTER_NAV_IDS 白名单 */
  roles?: readonly string[]
}

// 报单人（CUSTOMER_USER）能看到的入口白名单。
// 后端对这个角色是 fail-closed 的（server/middleware/reporter-guard.ts），
// 除门户外的每个入口点进去都是 403，所以这里也正面列白名单：
// 给内部十来个入口逐个加 roles，漏一个就是一次越权入口。
const REPORTER_NAV_IDS = new Set(["portal"])

/** 按角色过滤导航。纯函数，便于回归测试钉住报单人的白名单门禁。 */
export function filterNav(items: NavItem[], role?: string | null): NavItem[] {
  return items.filter((item) =>
    role === "CUSTOMER_USER"
      ? REPORTER_NAV_IDS.has(item.id)
      : !item.roles || item.roles.includes(role ?? "")
  )
}

export type NewsArticle = {
  /** Stable identity, and the key the dismissed stack remembers. */
  id: string
  title: string
  summary: string
  /**
   * The internal route the announcement is about, as a TanStack Router path.
   * Optional: a card with nothing real to open renders no "Read more" link.
   */
  to?: string
  /**
   * Artwork for the card's media block, as a path under public/. Hand written
   * SVG, drawn on the tokens in src/styles.css so one file reads in light and
   * in dark, and decorative: the card renders it with an empty alt.
   * Optional now: an announcement has none and shows its level icon instead.
   */
  artwork?: string
  /** 公告级别，没有 artwork 时媒体位显示对应图标 */
  level?: AnnouncementLevel
}

// ── Logos ──

// Acme: indigo → violet → fuchsia diagonal sweep

// Starter: rose → orange → amber → lime horizontal sweep

// Enterprise: sky → blue → indigo vertical sweep

// ── Data ──

export interface NavGroup {
  labelKey: string
  items: NavItem[]
}

/**
 * 侧栏分四组（用户 2026-09-13 要求重排，旧前端也是这四组）：
 * 概览 = 看全局；处置 = 每天进出的工作队列；知识 = 处置时查的资料；管理 = 配置。
 * 搜索框等要扁平列表的地方用下面的 NAV_MAIN。
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    labelKey: "nav.groupOverview",
    items: [
  {
    id: "dashboard",
    label: "Dashboard",
    labelKey: "nav.dashboard",
    to: "/",
    icon: <LayoutDashboardIcon aria-hidden="true" />,
  },
  {
    id: "reports",
    roles: MANAGER_ROLES,
    label: "Reports",
    labelKey: "nav.reports",
    to: "/reports",
    icon: <ChartColumnIcon aria-hidden="true" />,
  },
    ],
  },
  {
    labelKey: "nav.groupResponse",
    items: [
  {
    id: "tickets",
    label: "Tickets",
    labelKey: "nav.tickets",
    to: "/tickets",
    // Presence-only: `LeafNavItem` renders the live, product-scoped count and
    // ignores this value. It stays so the row still opts into having a badge.
    badge: 24,
    icon: <TicketIcon aria-hidden="true" />,
  },
  {
    id: "alerts",
    label: "Alerts",
    labelKey: "nav.alerts",
    to: "/alerts",
    icon: <ShieldAlertIcon aria-hidden="true" />,
  },
  {
    // SignalDesk 的值班排班 / 呼叫 / 交接班，模板没有这一项
    id: "oncall",
    label: "On-call",
    labelKey: "nav.oncall",
    to: "/oncall",
    icon: <PhoneCallIcon aria-hidden="true" />,
  },
  {
    // SignalDesk 的审批中心，模板没有这一项
    id: "approvals",
    label: "Approvals",
    labelKey: "nav.approvals",
    to: "/approvals",
    icon: <ClipboardCheckIcon aria-hidden="true" />,
  },
  {
    // SignalDesk 的问题与变更（ITSM），模板没有这一项
    id: "itsm",
    label: "Problems & Changes",
    labelKey: "nav.itsm",
    to: "/itsm",
    icon: <GitBranchIcon aria-hidden="true" />,
  },
  {
    // SignalDesk 的服务门户（报单人视角），模板没有这一项
    id: "portal",
    label: "Service Portal",
    labelKey: "nav.portal",
    to: "/portal",
    icon: <LifeBuoyIcon aria-hidden="true" />,
  },
    ],
  },
  {
    labelKey: "nav.groupKnowledge",
    items: [
  {
    id: "knowledge-base",
    label: "Knowledge Base",
    labelKey: "nav.knowledge",
    to: "/knowledge-base",
    icon: <BookOpenIcon aria-hidden="true" />,
  },
  {
    // SignalDesk 的处置剧本库，模板没有这一项
    id: "playbooks",
    label: "Playbooks",
    labelKey: "nav.playbooks",
    to: "/playbooks",
    icon: <ListChecksIcon aria-hidden="true" />,
  },
  {
    // SignalDesk 的资产台账，模板没有这一项
    id: "assets",
    label: "Assets",
    labelKey: "nav.assets",
    to: "/assets",
    icon: <ServerIcon aria-hidden="true" />,
  },
    ],
  },
  {
    labelKey: "nav.groupAdmin",
    items: [
  {
    id: "team",
    label: "Team",
    labelKey: "nav.users",
    to: "/team",
    icon: <UsersIcon aria-hidden="true" />,
  },
  {
    // SignalDesk 的自动化页（SLA / 派工 / 自动化规则 / 周期工单），模板没有这一项
    id: "automation",
    roles: MANAGER_ROLES,
    label: "Automation",
    labelKey: "nav.automation",
    to: "/automation",
    icon: <WorkflowIcon aria-hidden="true" />,
  },
  {
    // SignalDesk 的接入页（Webhook / API Key / 邮件 / 通知模板），模板没有这一项
    id: "integrations",
    roles: MANAGER_ROLES,
    label: "Integrations",
    labelKey: "nav.integrations",
    to: "/integrations",
    icon: <PlugIcon aria-hidden="true" />,
  },
  {
    id: "settings",
    label: "Settings",
    labelKey: "nav.settings",
    to: "/settings",
    icon: <SettingsIcon aria-hidden="true" />,
  },
    ],
  },
]

export const NAV_MAIN: NavItem[] = NAV_GROUPS.flatMap((group) => group.items)
