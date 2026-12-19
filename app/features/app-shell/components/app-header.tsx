// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Source: https://reui.io/r/base-nova/app-shell-7.json - file `components/app-header.tsx`
//
// Edits:
//   1. Relocated from src/components/blocks/app-shell-7/components/ to
//      src/features/app-shell/components/. The whole directory moved together,
//      so every relative import is the block's own and unchanged.
//   2. OrgSwitcher reads GET /api/tenants (useTenants) instead of the seeded
//      WORKSPACES, the active row is the signed-in user's tenantId, picking
//      another row POSTs /api/tenants/switch, and "Create Organization" links
//      to /settings/tenants for OPS_ADMIN only. CreateEntityDialog is no
//      longer opened from here. Labels go through t(). Markup unchanged
//      except the logo slot (TileIcon initial / Building2Icon).
import { toast } from "sonner"

import { cn } from "@/lib/utils"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { Link, getRouteApi, useNavigate, useRouter } from "@tanstack/react-router"
import { useQueryClient } from "@tanstack/react-query"

import { ee } from "@/ee-registry"
import { useLanguage } from "@/context/language-provider"
import { useTicketFacets } from "@/features/tickets/api"
import { useScope } from "@/features/shared/use-scope"
import { useTenants, type Tenant } from "@/features/settings/tenants/api"
import { TileIcon } from "@/features/shared/tile-icon"
import { switchTenant } from "../api"
import { Logo } from "./logo"
import { NavbarPresence } from "./navbar-presence"
import { NotificationBell } from "./notification-bell"
import {
  Building2Icon,
  ChartColumnIcon,
  CheckIcon,
  ChevronsUpDownIcon,
  LayoutGridIcon,
  PlusIcon,
  TagIcon,
} from "lucide-react"

// ── Org Switcher ──

const appRoute = getRouteApi("/_app")

/**
 * 租户切换器。模板这里切「组织」，SignalDesk 对应租户。
 *
 * 列表由 /_app loader 预取作 initialData（非管理员只回自己所在租户；社区版或无权时
 * 402/403 吞成 forbidden，下拉里只剩当前项，不报错）。当前项按 user.tenantId 匹配，
 * 匹配不到退回 /me 下发的 tenantName。
 *
 * 选另一项 = POST /api/tenants/switch，后端重签 cookie，成功后 router.invalidate()
 * 让 loader 重新拉 /me，再回首页。「新建租户」在 /settings/tenants 那页，只有
 * OPS_ADMIN 看得到这一项。租户管理和切换接口都是企业版（app/ee/、server/ee/），
 * 社区版构建里没有「新建租户」，列表也只留当前租户一行：库里可能还有企业版时期建的
 * 其它租户，列出来点了只会撞上 404。
 */
function OrgSwitcher() {
  const { t } = useLanguage()
  const router = useRouter()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { user, shell } = appRoute.useLoaderData()
  const { data } = useTenants(shell.tenants)
  const multiTenant = "settings.tenants" in ee.pages
  const tenants = (data?.items ?? []).filter(
    (item) => multiTenant || item.id === user?.tenantId,
  )
  const activeTenant = tenants.find((item) => item.id === user?.tenantId)
  const activeName =
    activeTenant?.displayName ||
    activeTenant?.name ||
    user?.tenantName ||
    t("tenant.current")
  const tierOf = (type: Tenant["type"]) =>
    type === "INTERNAL" ? t("tenant.typeInternal") : t("tenant.typeCustomer")

  const switchTo = async (tenant: Tenant) => {
    if (tenant.id === user?.tenantId) return
    try {
      await switchTenant(tenant.id)
      // 缓存里全是甲租户的数据，useQuery 的 initialData 在 key 已存在时会被忽略，
      // 不清掉的话切过去后仪表盘 / 看板 / 下拉最长一分钟还是旧租户的
      queryClient.clear()
      await router.invalidate()
      toast.success(t("tenant.switched", tenant.displayName || tenant.name))
      await navigate({ to: "/" })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("tenant.switchFailed"))
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              // Button ships shrink-0; a breadcrumb crumb has to be able to give
              // up width, so opt back into shrinking and let the label truncate
              className="min-w-0 shrink text-foreground"
            />
          }
        >
          <Building2Icon className="size-3" />
          <span className="sr-only truncate sm:not-sr-only">
            {activeName}
          </span>
          {/* Hidden below `sm`: at 375px the dot IS the affordance and the
              chevron was 14px of decoration the product label needed. */}
          <ChevronsUpDownIcon
            className="hidden size-3.5 opacity-60 sm:inline"
            aria-hidden="true"
          />
        </DropdownMenuTrigger>

        <DropdownMenuContent align="start" sideOffset={8} className="w-56">
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t("tenant.switch")}</DropdownMenuLabel>
            <DropdownMenuGroup>
              {tenants.map((ws) => (
                <DropdownMenuItem
                  key={ws.id}
                  onClick={() => switchTo(ws)}
                  className={cn(user?.tenantId === ws.id && "bg-accent")}
                >
                  <TileIcon className="size-5 text-xs">
                    {(ws.displayName || ws.name).charAt(0).toUpperCase()}
                  </TileIcon>
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-sm">{ws.displayName || ws.name}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {tierOf(ws.type)}
                    </span>
                  </div>
                  {user?.tenantId === ws.id && (
                    <CheckIcon
                      className="ml-auto size-4 text-primary"
                      aria-hidden="true"
                    />
                  )}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
            {user?.role === "OPS_ADMIN" && multiTenant && (
              <>
                <DropdownMenuSeparator />
                {/* 新建租户在租户管理页，这里只是入口，不再弹 CreateEntityDialog */}
                <DropdownMenuItem render={<Link to="/settings/tenants" />}>
                  <PlusIcon aria-hidden="true" />
                  {t("tenant.create")}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}

// ── Scope Switcher ──

/**
 * 全站作用域切换器：当前只看哪个工单分类。
 *
 * 模板这里切的是「产品」，SignalDesk 没有产品，换成工单分类。机制照搬不动：
 *
 *   - 值在 URL 里（`?scope=`），root 路由校验，筛过的视图是一条能发给同事的链接；
 *   - 每个页面从 useScope() 读同一个值，不存在两处状态不同步。
 *
 * 分类列表来自 /api/tickets/facets，是租户自己建的数据，所以没有固定图标，
 * 图标位统一用一个中性图标占住，布局跟模板一致。
 *
 * 用 `render={<Link/>}` 而不是 onClick：切作用域是导航行为，`to="."` 是 TanStack
 * 给「渲染在很多路由上的控件」的写法。
 */
function ScopeSwitcher() {
  const { t } = useLanguage()
  const active = useScope()
  const { data: facets } = useTicketFacets()
  const categories = facets?.categories ?? []

  const allLabel = t("scope.allCategories")

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              type="button"
              className="min-w-0 shrink text-foreground"
            />
          }
        >
          {/* 窄屏只缩短「全部分类」这一条：分类名是租户自己起的，截断由 truncate 管 */}
          <span className="truncate sm:hidden">
            {active ?? t("scope.allShort")}
          </span>
          <span className="hidden truncate sm:inline">{active ?? allLabel}</span>
          <ChevronsUpDownIcon
            className="size-3.5 opacity-60"
            aria-hidden="true"
          />
        </DropdownMenuTrigger>

        {/* w-48，沿用模板收窄后的宽度 */}
        <DropdownMenuContent align="start" sideOffset={8} className="w-48">
          <DropdownMenuGroup>
            <DropdownMenuLabel>
              {t("scope.label")}
            </DropdownMenuLabel>
            <DropdownMenuGroup>
              {/* 不是第四个分类，是「没有筛选」。不带参数让默认视图的地址保持干净。
                  search 用函数式：对象式会整体替换当前 search，把 ?view=table、
                  ?assigneeId= 这些页内参数一起清掉，切个分类就被扔回默认视图。 */}
              <DropdownMenuItem
                render={<Link to="." search={(prev) => ({ ...prev, scope: undefined })} />}
                className={cn(!active && "bg-accent")}
              >
                <LayoutGridIcon aria-hidden="true" />
                {allLabel}
                {!active && (
                  <CheckIcon
                    className="ms-auto size-4 text-primary"
                    aria-hidden="true"
                  />
                )}
              </DropdownMenuItem>
              {categories.map((item) => (
                <DropdownMenuItem
                  key={item.name}
                  render={<Link to="." search={(prev) => ({ ...prev, scope: item.name })} />}
                  className={cn(active === item.name && "bg-accent")}
                >
                  <TagIcon aria-hidden="true" />
                  <span className="truncate">{item.name}</span>
                  {/* 每个分类右边标出它在工单与告警各有多少条。两边是两套词汇
                      （工单是「漏洞管理」，告警是「威胁检测」），不标的话用户选了
                      一个只在告警侧有数据的分类，看到的是「工单页空了」而不是
                      「这个分类下本来就没有工单」 */}
                  <span className="ms-auto shrink-0 text-xs tabular-nums text-muted-foreground">
                    {item.ticketCount}/{item.alertCount}
                  </span>
                  {active === item.name && (
                    <CheckIcon
                      className="size-4 shrink-0 text-primary"
                      aria-hidden="true"
                    />
                  )}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>

            <DropdownMenuSeparator />
            {/* 这个菜单把视图收窄到一个分类，页脚这项往反方向走：清掉作用域去看
                跨分类的报表。是真实目的地，所以是 Link 不是 handler。 */}
            <DropdownMenuItem
              render={<Link to="/reports" search={{ scope: undefined }} />}
            >
              <ChartColumnIcon aria-hidden="true" />
              {t("scope.compareAll")}
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}

// ── Site Header ──

export function AppHeader() {
  const { user } = appRoute.useLoaderData()
  // 报单人只有服务门户：作用域（工单分类）只作用于工单看板 / 告警 / 报表，这些他都进不去，
  // 分类列表的接口对他也是 403。切换器对他没有意义，连同前面的分隔符一起不渲染
  const showScope = user?.role !== "CUSTOMER_USER"
  return (
    <header className="sticky top-0 z-50 flex w-full items-center border-b bg-background">
      {/* `h-(--header-height)`, the block's own. It was briefly
          `calc(… - 1px)` to make the page header line up with the sidebar's
          search input to the pixel — and that REGRESSED the shell: at 51px the
          sidebar's top edge, and its `border-r`, tuck under the opaque header;
          at 50px they abut exactly, and the junction of the header's `border-b`
          and the sidebar's `border-r` renders as a dark notch on load. The 1px
          text misalignment is invisible; the notch is not. */}
      <div className="flex h-(--header-height) w-full items-center gap-2 px-4">
        {/* Mobile sidebar trigger */}
        <SidebarTrigger className="md:hidden" />

        {/* Logo — visible at every width on the owner's direction. It was
            `hidden md:flex` because the block put the sidebar's own logo in
            the same corner on desktop; on mobile the sidebar is a drawer, so
            without this the brand disappeared exactly where it is the only
            thing identifying the product. */}
        {/* `-mx-0.5` against the container's `gap-2`: the mark sat 10px from
            the sidebar trigger and 8px from the breadcrumb — measured, and
            asymmetric because of the `pl-0.5` the block shipped. Now 6px on
            both sides, which reads tighter and even. */}
        <div className="-mx-0.5 flex items-center">
          <Logo />
        </div>

        {/* min-w-0 is what lets the trail shrink instead of pushing; without
            it the flex item keeps its intrinsic width and the list wraps out
            of the fixed-height header */}
        <Breadcrumb className="min-w-0 flex-1">
          {/* flex-nowrap overrides the primitive's flex-wrap: a header trail
              lives on ONE line and degrades by truncating, never by stacking */}
          <BreadcrumbList className="flex-nowrap gap-1">
            {/* the org logo is the identity anchor: it may lose its label, but
                never its tap target, so it floors at icon + chevron */}
            {/* Visible at every width on the owner's direction. It only fits
                at 375px because the controls on the right became squares and
                the org's own chevron drops below `sm` — the dot is the tap
                target there, the chevron was decoration. */}
            <BreadcrumbItem className="min-w-0 shrink-0">
              <OrgSwitcher />
            </BreadcrumbItem>
            {showScope ? (
            <BreadcrumbSeparator className="shrink-0 text-xs opacity-60">
              /
            </BreadcrumbSeparator>
            ) : null}
            {/* The leaf, and the operational signal: which product is this
                queue for — Web App, Admin Panel or Mobile App.

                A third crumb used to sit after this one, the source block's
                Production / Staging / Development environment switcher. It is
                gone: environments are a deploy-pipeline idea, and a support
                desk never moves its live queue to Staging because there are no
                real customers there.

                With two crumbs instead of three both keep a real tap target at
                every width, so this one no longer drops out below `sm` the way
                it had to when it was the squeezed middle level. */}
            {/* `shrink`, not `shrink-0`. As the leaf it is the last crumb
                asked to give up width, but at 375px it MUST give some up: with
                `shrink-0` the 110px trigger refused to fit its 66px nav and
                slid underneath the presence avatars, so "Mobile App" rendered
                as "M" behind a face. The label truncates instead. */}
            {showScope ? (
              <BreadcrumbItem className="min-w-0 shrink">
                <ScopeSwitcher />
              </BreadcrumbItem>
            ) : null}
          </BreadcrumbList>
        </Breadcrumb>

        {/* Right side */}
        <div className="flex shrink-0 items-center gap-1">
          <NavbarPresence />
          <NotificationBell />
        </div>
      </div>
    </header>
  )
}
