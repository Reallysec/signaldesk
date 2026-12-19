// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Source: https://reui.io/r/base-nova/app-shell-7.json - file `components/nav-user.tsx`
// Edits:
//   1. Relocated from src/components/blocks/app-shell-7/components/ to
//      src/features/app-shell/components/. The whole directory moved together,
//      so every relative import is the block's own and unchanged.
//   Nothing else is changed: no className, no structure, no seed data. The
//   block's demo content stands until the developer directs otherwise.
//   2. Real operator. `USER` (data.tsx, the block's Nick Bold) is replaced by
//      the signed-in user from the `/_app` loader: name, email, avatar and
//      initials (initialsOf, the same rule the ticket board uses, so a Chinese
//      name shows its last two characters). Availability reads
//      preferences.availability and writes it back through PATCH /api/auth/me;
//      a manager also flips their own User.availableForAssignment through
//      PATCH /api/users/:id, which the router reads. Billing is Security
//      (/account/security), billing is not built. Sign out calls the auth
//      store's logout. Menu text, theme names and availability names go
//      through t(). No className or structure changed.
import { useState, useSyncExternalStore } from "react"
import { Link, getRouteApi, useNavigate, useRouter } from "@tanstack/react-router"
import { useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { useTheme } from "next-themes"

import { cn } from "@/lib/utils"
import { useLanguage } from "@/context/language-provider"
import { accountKeys } from "@/features/account/api"
import { useUpdateUser } from "@/features/team/api"
import { initialsOf } from "@/features/tickets/board-model"
import { isManager } from "@/lib/roles"
import { useAuthStore } from "@/stores/auth-store"
import { availabilityOf, saveAvailability } from "../api"
import { Avatar, AvatarBadge, AvatarFallback } from "@/components/ui/avatar"
import { AvatarImage } from "@/features/shared/avatar-image"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"
import {
  AVAILABILITY,
  AVAILABILITY_ORDER,
  type AvailabilityId,
} from "./availability"
import {
  SunIcon,
  MoonIcon,
  MonitorIcon,
  ChevronDownIcon,
  UserIcon,
  SettingsIcon,
  ShieldCheckIcon,
  PaletteIcon,
  LanguagesIcon,
  LogOutIcon,
  ActivityIcon,
} from "lucide-react"

// ── Theme Toggle ──

const THEMES = [
  {
    value: "light",
    labelKey: "config.themeLight",
    icon: <SunIcon className="size-3.5" aria-hidden="true" />,
  },
  {
    value: "dark",
    labelKey: "config.themeDark",
    icon: <MoonIcon className="size-3.5" aria-hidden="true" />,
  },
  {
    value: "system",
    labelKey: "config.themeSystem",
    icon: <MonitorIcon className="size-3.5" aria-hidden="true" />,
  },
]

// ── Availability Toggle ──

/**
 * The same control as `ThemeSegmentedToggle` below — same radiogroup, same pill
 * track, same `icon-xs` ghost buttons, same active treatment. Mirrored rather
 * than invented, because a second segmented control on one menu that looked
 * even slightly different would read as a bug.
 *
 * The value is lifted to `NavUser`: the pill, the dot and the ring on the
 * trigger all read it, so it cannot be local to this control.
 */
function AvailabilitySegmentedToggle({
  value,
  onChange,
}: {
  value: AvailabilityId
  onChange: (next: AvailabilityId) => void
}) {
  const { t } = useLanguage()
  return (
    <div
      role="radiogroup"
      aria-label={t("availability.title")}
      className="inline-flex items-center gap-0.5 rounded-full bg-muted/60 p-0.5"
    >
      {AVAILABILITY_ORDER.map(({ id, labelKey, hintKey, icon }) => {
        const isActive = value === id
        return (
          <Button
            key={id}
            type="button"
            role="radio"
            aria-checked={isActive}
            aria-label={`${t(labelKey)} — ${t(hintKey)}`}
            variant="ghost"
            size="icon-xs"
            onClick={() => onChange(id)}
            className={cn(
              "rounded-full",
              isActive
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            {icon}
          </Button>
        )
      })}
    </div>
  )
}

function ThemeSegmentedToggle() {
  const { t } = useLanguage()
  const { theme, setTheme } = useTheme()
  // 服务端快照 false、客户端 true，水合后自动切到真实主题；免得在 effect 里 setState
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false
  )

  const currentTheme = mounted ? (theme ?? "system") : "system"

  return (
    <div
      role="radiogroup"
      aria-label={t("config.theme")}
      className="inline-flex items-center gap-0.5 rounded-full bg-muted/60 p-0.5"
    >
      {THEMES.map(({ value, labelKey, icon }) => {
        const isActive = currentTheme === value
        return (
          <Button
            key={value}
            type="button"
            role="radio"
            aria-checked={isActive}
            aria-label={t(labelKey)}
            variant="ghost"
            size="icon-xs"
            onClick={() => setTheme(value)}
            className={cn(
              "rounded-full",
              isActive
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            {icon}
          </Button>
        )
      })}
    </div>
  )
}

// ── Language Toggle ──

/**
 * 与主题切换同一个胶囊控件，只是两个文字段（中 / EN）。产品只有中英两种界面语言，
 * 切换即时生效并写 cookie（language-provider 的 effect），后端错误文案也随之切换。
 */
function LanguageSegmentedToggle() {
  const { t, language, setLanguage } = useLanguage()
  const options: Array<{ value: "zh" | "en"; label: string; aria: string }> = [
    { value: "zh", label: "中", aria: t("config.langChinese") },
    { value: "en", label: "EN", aria: t("config.langEnglish") },
  ]
  return (
    <div
      role="radiogroup"
      aria-label={t("config.language")}
      className="inline-flex items-center gap-0.5 rounded-full bg-muted/60 p-0.5"
    >
      {options.map(({ value, label, aria }) => {
        const isActive = language === value
        return (
          <Button
            key={value}
            type="button"
            role="radio"
            aria-checked={isActive}
            aria-label={aria}
            variant="ghost"
            size="icon-xs"
            onClick={() => setLanguage(value)}
            className={cn(
              "rounded-full text-[0.6875rem] font-semibold",
              isActive
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            {label}
          </Button>
        )
      })}
    </div>
  )
}

// ── Nav User ──

const appRoute = getRouteApi("/_app")

const CJK = /[㐀-鿿豈-﫿]/

/**
 * 卡片头像的缩写。中文名只取第一个字：32px 的圆里塞两个汉字太挤，
 * 「系统管理员」取后两字还会变成「理员」（2026-11-16 用户反馈）。
 * 只改这里，工单看板等处仍走 initialsOf 的两字规则。
 */
function cardInitials(name: string): string {
  const clean = name.replace(/[（(].*?[)）]/g, "").trim()
  if (CJK.test(clean)) return Array.from(clean)[0] ?? "?"
  return initialsOf(name)
}

export function NavUser() {
  const navigate = useNavigate()
  const router = useRouter()
  const queryClient = useQueryClient()
  const { t } = useLanguage()
  const { isMobile } = useSidebar()
  // 登录用户来自 /_app 的 loader，SSR 首帧就是真人；loader 拒绝未登录，这里不会是 null
  const { user } = appRoute.useLoaderData()
  const logout = useAuthStore((state) => state.auth.logout)
  const updateUser = useUpdateUser()
  const USER = {
    name: user?.name ?? "",
    email: user?.email ?? "",
    avatar: user?.avatar ?? "",
    initials: cardInitials(user?.name ?? ""),
  }
  // 档位存 preferences.availability。本地状态先变，接口在后面跟，失败再退回
  const [availabilityId, setAvailabilityId] = useState<AvailabilityId>(() =>
    availabilityOf(user)
  )
  const availability = AVAILABILITY[availabilityId]

  const changeAvailability = async (next: AvailabilityId) => {
    if (!user || next === availabilityId) return
    const prev = availabilityId
    setAvailabilityId(next)
    try {
      await saveAvailability(user, next)
      // 派工位只有管理角色能改（PATCH /api/users/:id 门禁），分析师只落偏好
      if (isManager(user.role)) {
        await updateUser.mutateAsync({
          id: user.userId,
          availableForAssignment: next === "online",
        })
      }
      await queryClient.invalidateQueries({ queryKey: accountKeys.me })
      await router.invalidate()
    } catch (error) {
      setAvailabilityId(prev)
      toast.error(error instanceof Error ? error.message : t("common.saveFailed"))
    }
  }

  return (
    <SidebarMenu>
      {/* Sidebar */}
      <SidebarMenuItem>
        <DropdownMenu>
          {/* FOOTER CARD — owner's design, specified from a mockup on
              2026-08-19 after the shipped app-shell-7 row was rejected as the
              same user row every template repeats. Every piece is a ReUI part,
              named:

                ring on the avatar   `@reui/c-avatar-13`  (ring-2 + ring-offset-2)
                online status dot    `@reui/c-avatar-18`  (`<AvatarBadge className="bg-success"/>`)
                role pill            `components/reui/badge`, variant taken from
                                     `features/team/components/columns.tsx`

              The avatar turns circular here — it is `rounded-full` straight
              from the primitive, with app-shell-7's `rounded-md` override
              dropped, because a ring and a corner-anchored status dot only read
              on a circle.

              The role pill is `info-outline`, NOT the `success-light` the
              mockup drew. Two reasons, both checked in this repo:

                1. The Team page already renders roles as badges and gives Admin
                   `info-outline` (`team/components/columns.tsx`, `roleConfig`),
                   where every role is an outline. One role has to look the same
                   in both places, or the same person reads as two things.
                2. Green is not free here. On this screen it already means
                   Within SLA, Solved, Paid — and the status dot two elements to
                   the left. A role is not a success state, and a fourth meaning
                   for the same colour is a colour that has stopped meaning
                   anything.

              The ring and the dot keep `--success`: they are one claim, that
              Nick is online, said twice.

              Radius is the primitive's default (`rounded-md`, 8px) on the
              design decision — `rounded-2xl` was tried and rejected. Every child is
              vertically centred on the card's axis via `items-center`.

              The mockup put a vertical rule between the email and the role
              pill; the owner dropped it on 2026-08-19 — the gap alone separates
              them.

              The success ring is `ring-1`, a design decision — `ring-2` read as
              a heavy outline at a 36px avatar.

              `gap-2`, not the block's `gap-2.5`: measured, the email needed 70px
              and had 67. Four gaps at 10px against 8px gives 8px back, which is
              what stops the operator's address truncating in a 260px
              sidebar. The mockup this was drawn from is a wide crop; this card
              has to hold the same five parts in 227px.

              customize: drive the dot off real presence and the pill off the
              signed-in operator's role. */}
          {/* SignalDesk: the pill was dropped on 2026-08-19 (see
              availability.tsx), so the role is not rendered here; it lives on
              /account/profile and the Team grid. */}
          {/* 扁平一行：去掉边框、底色和阴影，
              跟上面的导航项同一层，悬停 / 打开菜单时才出底色；头像 28 → 32px。 */}
          <DropdownMenuTrigger
            className="h-auto shrink-0 items-center gap-2.5 p-2 transition-colors group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-0! hover:bg-accent/50 data-[state=open]:bg-accent"
            render={
              <SidebarMenuButton
                size="lg"
                aria-label={t("nav.openUserMenu")}
              />
            }
          >
            <Avatar
              className={cn(
                "size-8 ring-1 group-data-[collapsible=icon]:size-6",
                availability.ring
              )}
            >
              {/* Both the image and the fallback, both painting immediately.

                  This avatar went through two failed fixes for the same
                  one-frame swap. Dropping the fallback left an empty ring
                  whenever the image was not ready; `delay` on the fallback
                  traded the initials for a blank hole, which measured worse.
                  Neither touched the cause: Base UI mounts its image only
                  after hydration, so nothing at all was painted before then.

                  `AvatarImage` now comes from features/shared and renders on
                  the server, so the photo is in the first frame and the
                  undelayed fallback below covers the case where it is not. */}
              <AvatarImage src={USER.avatar} alt={USER.name} />
              <AvatarFallback className="text-sm font-semibold">
                {USER.initials}
              </AvatarFallback>
              <AvatarBadge
                className={availability.dot}
                aria-label={`${USER.name} · ${t(availability.labelKey)}`}
              />
            </Avatar>

            <div className="grid min-w-0 flex-1 text-left leading-tight group-data-[collapsible=icon]:hidden">
              <span className="truncate text-sm font-semibold">
                {USER.name}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {USER.email}
              </span>
            </div>

            {/* No availability pill on the trigger. The owner removed it on
                2026-08-21; the same fact is already on the avatar as the
                `AvatarBadge` dot above, and the menu below still carries the
                full Online / Away / Busy control, so nothing became
                unreachable. The dot keeps `aria-label`, so the state is still
                announced. */}
            <ChevronDownIcon
              className="size-4 shrink-0 opacity-50 group-data-[collapsible=icon]:hidden"
              aria-hidden="true"
            />
          </DropdownMenuTrigger>

          <DropdownMenuContent
            side={isMobile ? "bottom" : "right"}
            align="end"
            sideOffset={4}
            className="w-56"
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel className="flex items-center gap-2.5 py-2">
                <Avatar className="size-8 rounded-md">
                  <AvatarImage src={USER.avatar} alt={USER.name} />
                  <AvatarFallback className="rounded-md text-xs font-semibold">
                    {USER.initials}
                  </AvatarFallback>
                </Avatar>
                <div className="flex min-w-0 flex-col">
                  <span className="text-sm font-semibold text-foreground">
                    {USER.name}
                  </span>
                  <span className="truncate text-xs font-normal text-muted-foreground">
                    {USER.email}
                  </span>
                </div>
              </DropdownMenuLabel>

              <DropdownMenuSeparator />

              {/* The block ships these three with no handler, so the whole
                  account menu did nothing. Each one is nav-shaped, so each
                  gets a real Link — TanStack's, with `to`, per this template's
                  routing.

                  Profile has its own page as of 2026-08-18 (@reui/profile-3 at
                  /account/profile). Before that it pointed at /settings, the
                  same place as Preferences — two menu items, one destination,
                  which reads as a broken menu the first time a buyer clicks
                  both. Manage Accounts is the Team directory. */}
              <DropdownMenuGroup>
                <DropdownMenuItem
                  render={<Link to="/account/profile" search={true} />}
                >
                  <UserIcon aria-hidden="true" />
                  {t("settings.profile")}
                  <DropdownMenuShortcut>⇧⌘P</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuItem
                  render={<Link to="/account/preferences" search={true} />}
                >
                  <SettingsIcon aria-hidden="true" />
                  {t("settings.notif.title")}
                </DropdownMenuItem>
                {/* Domain text: the block's third item is "Manage Accounts"
                    pointing at a roster. In a help desk "Account" already means
                    a CUSTOMER company — it is a column on the Contacts grid —
                    so that label promises customer accounts and opened the
                    staff list instead. It is also the person's own menu, and
                    the sidebar already links Team, so it was a second door to
                    one page. It is Billing now, which makes these three items
                    exactly the three tabs of the /account section.

                    SignalDesk: billing is not built (design decision), so the
                    third tab of /account is Security: password and TOTP. */}
                <DropdownMenuItem
                  render={<Link to="/account/security" search={true} />}
                >
                  <ShieldCheckIcon aria-hidden="true" />
                  {t("account.security")}
                </DropdownMenuItem>
              </DropdownMenuGroup>

              <DropdownMenuSeparator />

              <DropdownMenuGroup>
                {/* Availability sits ABOVE Theme on purpose: it is the only row
                    in this menu that changes what the product does to you — the
                    router reads it before it assigns the next ticket — while
                    Theme only changes how it looks. `onSelect` is prevented so
                    picking a state does not close the menu, exactly as the Theme
                    row already does.

                    The pill, the avatar's ring and its status dot on the trigger
                    all read the same value, so the card can never claim one
                    state while the menu shows another. */}
                <DropdownMenuItem
                  className="cursor-default focus:bg-transparent!"
                  onSelect={(e) => e.preventDefault()}
                >
                  <ActivityIcon aria-hidden="true" />
                  {t("availability.title")}
                  <div className="ml-auto">
                    <AvailabilitySegmentedToggle
                      value={availabilityId}
                      onChange={(next) => void changeAvailability(next)}
                    />
                  </div>
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="cursor-default focus:bg-transparent!"
                  onSelect={(e) => e.preventDefault()}
                >
                  <PaletteIcon aria-hidden="true" />
                  {t("config.theme")}
                  <div className="ml-auto">
                    <ThemeSegmentedToggle />
                  </div>
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="cursor-default focus:bg-transparent!"
                  onSelect={(e) => e.preventDefault()}
                >
                  <LanguagesIcon aria-hidden="true" />
                  {t("config.language")}
                  <div className="ml-auto">
                    <LanguageSegmentedToggle />
                  </div>
                </DropdownMenuItem>
              </DropdownMenuGroup>

              <DropdownMenuSeparator />

              {/* It LEAVES now. The template ships an auth screen as of
                  2026-08-18 — @reui/auth-20 at /sign-in, outside the app shell —
                  so the honest wiring is a navigation, not the toast that stood
                  here because there was nowhere to go. The toast stays as the
                  confirmation, and the sign-in page returns to `/`, so the demo
                  is a loop rather than a one-way door. */}
              <DropdownMenuItem
                onClick={async () => {
                  // 先让后端清 cookie，再走：先跳的话 /_app 的 loader 可能还拿着旧会话
                  try {
                    await logout()
                  } catch {
                    // 后端不可达也放行：cookie 清不掉，登录页会再判一次
                  }
                  // 同一标签页换账号登录，缓存不清会先看到上一个账号的数据
                  queryClient.clear()
                  toast.success(t("auth.signOutBtn"))
                  void navigate({ to: "/sign-in" })
                }}
              >
                <LogOutIcon aria-hidden="true" />
                {t("auth.signOutBtn")}
                <DropdownMenuShortcut>⇧⌘Q</DropdownMenuShortcut>
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
