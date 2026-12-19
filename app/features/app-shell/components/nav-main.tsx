// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Source: https://reui.io/r/base-nova/app-shell-7.json - file `components/nav-main.tsx`
// Edits:
//   1. Relocated from src/components/blocks/app-shell-7/components/ to
//      src/features/app-shell/components/. The whole directory moved together,
//      so every relative import is the block's own and unchanged.
//   2. The three hardcoded `render={<a href="#" />}` slots now render
//      TanStack Router `Link to={...}`, and the active row is derived from the
//      URL through `useMatchRoute()` instead of the seeded `isActive` flag.
//      Requested by the developer: the seven nav links have to navigate. This
//      is a markup edit to a ported ReUI file, recorded here because the
//      fidelity rule otherwise forbids it. Nothing visual changed: the same
//      components, the same classNames, the same structure. Only the element
//      inside `render` and the source of `isActive` differ.
//   3. Labels go through `t(item.labelKey)` (falling back to `label` for the
//      contacts demo row). Every `item.label` / `child.label` read below is
//      replaced by the `navLabel` helper; the group heading "Platform" reuses
//      the settings page's `settings.groupPlatform` key.
//   4. The Tickets badge reads `tickets.open` from /api/dashboard/stats
//      (useDashboardStats) instead of the dashboard demo figures, and is not
//      rendered until the query has data.
import { useState } from "react"

import { useLanguage } from "@/context/language-provider"

import { useDashboardStats } from "@/features/dashboard/api"

import { cn } from "@/lib/utils"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { Link, getRouteApi, useMatchRoute } from "@tanstack/react-router"

import { NAV_GROUPS, filterNav, type NavChild, type NavItem } from "./data"
import { ChevronRightIcon } from "lucide-react"

/** 有字典键就翻译，没有（contacts 演示项）就显示模板的英文 label */
function useNavLabel() {
  const { t } = useLanguage()
  return (item: { label: string; labelKey?: string }) =>
    item.labelKey ? t(item.labelKey) : item.label
}

// ── Nav Sub Items ──

function NavSubItem({ child }: { child: NavChild }) {
  const navLabel = useNavLabel()
  return (
    <SidebarMenuSubItem>
      {/* Sidebar */}
      <SidebarMenuSubButton render={<Link to={child.to} search={true} />}>
        <span>{navLabel(child)}</span>
      </SidebarMenuSubButton>
    </SidebarMenuSubItem>
  )
}

function NavSubMenu({ id, items }: { id: string; items: NavChild[] }) {
  return (
    <SidebarMenuSub id={`subnav-${id}`}>
      {items.map((child) => (
        <NavSubItem key={child.id} child={child} />
      ))}
    </SidebarMenuSub>
  )
}

// ── Collapsible Nav Item ──
// Isolated component so only this item re-renders on open/close toggle.

// Collapsed (icon) rail: the inline submenu would push the next item down, so
// the children open in a side dropdown anchored to the icon button instead.
function CollapsedNavItem({
  item,
}: {
  item: NavItem & { children: NavChild[] }
}) {
  const navLabel = useNavLabel()
  const label = navLabel(item)
  return (
    <SidebarMenuItem>
      {/* Sidebar */}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <SidebarMenuButton
              tooltip={label}
              isActive={item.isActive}
              aria-label={label}
            />
          }
        >
          {item.icon}
          <span>{label}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="right"
          align="start"
          sideOffset={8}
          className="min-w-48"
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel>{label}</DropdownMenuLabel>
            {item.children.map((child) => (
              <DropdownMenuItem
                key={child.id}
                render={<Link to={child.to} search={true} />}
              >
                {navLabel(child)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  )
}

// Expanded rail: the submenu expands inline under its parent button.
function ExpandedNavItem({
  item,
  open,
  onToggle,
}: {
  item: NavItem & { children: NavChild[] }
  open: boolean
  onToggle: () => void
}) {
  const label = useNavLabel()(item)
  return (
    <SidebarMenuItem>
      {/* Sidebar */}
      <SidebarMenuButton
        tooltip={label}
        isActive={item.isActive}
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={`subnav-${item.id}`}
      >
        {item.icon}
        <span>{label}</span>
        <ChevronRightIcon
          className={cn(
            "ml-auto size-4 shrink-0 opacity-60 transition-transform duration-200",
            open && "rotate-90"
          )}
          aria-hidden="true"
        />
      </SidebarMenuButton>

      {open && <NavSubMenu id={item.id} items={item.children} />}
    </SidebarMenuItem>
  )
}

export function CollapsibleNavItem({
  item,
}: {
  item: NavItem & { children: NavChild[] }
}) {
  const { state } = useSidebar()
  // Kept on the always-mounted parent so the expanded open state survives a
  // collapse/expand cycle instead of resetting when the branch swaps.
  const [open, setOpen] = useState(() => item.children.some((c) => c.isActive))

  return state === "collapsed" ? (
    <CollapsedNavItem item={item} />
  ) : (
    <ExpandedNavItem
      item={item}
      open={open}
      onToggle={() => setOpen((prev) => !prev)}
    />
  )
}

// ── Leaf Nav Item ──

export function LeafNavItem({ item }: { item: NavItem }) {
  // 未结案数来自 /api/dashboard/stats，与仪表盘 KPI 卡共用一份缓存；/_app loader 预取
  // 作 initialData，SSR 首帧就有角标。取不到时才不渲染，避免先出 0 再跳变
  const { shell } = appRoute.useLoaderData()
  const { data: stats } = useDashboardStats(shell.stats)
  const openTickets = stats?.tickets.open
  const label = useNavLabel()(item)
  const matchRoute = useMatchRoute()
  // `fuzzy` on every route but "/", or the index would match every path and
  // light up alongside whichever item is really open.
  const isActive = Boolean(matchRoute({ to: item.to, fuzzy: item.to !== "/" }))

  return (
    <SidebarMenuItem>
      {/* Sidebar */}
      <SidebarMenuButton
        tooltip={label}
        isActive={isActive}
        render={<Link to={item.to} search={true} />}
      >
        {item.icon}
        <span>{label}</span>
        {/* The seed carries a fixed 24. The open-ticket count is a
            product-scoped fact — the dashboard's Unresolved KPI and Queue Load
            card both move with the header's switcher — so a nav badge frozen
            at the all-products total would contradict them one click apart. */}
        {item.badge !== undefined && openTickets !== undefined && (
          <SidebarMenuBadge>{openTickets}</SidebarMenuBadge>
        )}
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}

// ── Nav Main ──

const appRoute = getRouteApi("/_app")

export function NavMain() {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  return (
    <>
      {NAV_GROUPS.map((group) => {
        const items = filterNav(group.items, user?.role)
        // 角色过滤后空的组不挂，免得留一个孤零零的组标题
        if (items.length === 0) return null
        return (
          <SidebarGroup key={group.labelKey}>
            <SidebarGroupLabel className="in-data-[state=collapsed]:hidden">
              {t(group.labelKey)}
            </SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu className="gap-0.25">
                {items.map((item) =>
                  item.children ? (
                    <CollapsibleNavItem
                      key={item.id}
                      item={item as NavItem & { children: NavChild[] }}
                    />
                  ) : (
                    <LeafNavItem key={item.id} item={item} />
                  )
                )}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )
      })}
    </>
  )
}
