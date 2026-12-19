// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * The band that opens every page.
 *
 *   ⌂ Home / Tickets                              [ ＋ New ticket ]
 *   Every open ticket by stage, from first contact to resolved.
 *
 * Three rules the owner set, on 2026-08-17:
 *
 *   1. It sits at the top of the content on EVERY route, so a buyer clicking
 *      between pages never has to hunt for where they are.
 *   2. The heading is a breadcrumb — `Home` then the page — not a bare title.
 *      Home links to the dashboard; the page itself is the current crumb and
 *      is not a link.
 *   3. The dark primary button is in the same place on every page, but its
 *      label names that page's work: New ticket, Add contact, Invite people.
 *      Each page's primary action moved UP here out of its card, so a page
 *      has exactly one primary button rather than two.
 *
 * Type is measured off the sibling template in production, not guessed: 14px
 * on every crumb, muted for the trail and `--foreground` for the page itself,
 * 6px between crumbs — the Breadcrumb primitive's own defaults. The one
 * departure is `font-medium` on the current page, on the owner's direction:
 * the sibling leaves it at 400, and at this size the page name needed the
 * half-step to read as the page's own title.
 *
 * The `<h1>` is `sr-only` and sits beside the breadcrumb rather than wrapping
 * it: `BreadcrumbPage` is a plain span with no `render` prop, and a <nav>
 * nested inside an <h1> would be wrong anyway. The routes used to carry this
 * same sr-only heading themselves; it moved here so no route repeats it.
 *
 * `-mb-1` on the header pulls the gap beneath it from the page root's `gap-5`
 * (20px) down to 16px, so the space above and below the header match, and both
 * match the sidebar search input 16px away across the divider. Design decision.
 * The `gap-5` standard still governs the gap BETWEEN cards and sections; this
 * trims only the gap between the header and the first section, which is chrome
 * rather than a section.
 */

import { useLanguage } from "@/context/language-provider"
import type { ReactNode } from "react"

import { Link } from "@tanstack/react-router"

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { HouseIcon } from "lucide-react"

import { HelpTip } from "@/features/shared/help-tip"

export function PageHeader({
  page,
  description,
  note,
  action,
  portalHome,
}: {
  /**
   * 面包屑第一项换成「服务门户」并链到门户首页。报单人（CUSTOMER_USER）用：他的侧栏只有服务门户，
   * 第一项写「仪表盘」、点过去还是 403。
   */
  portalHome?: boolean
  /**
   * The current page's name, and the page's `sr-only` `<h1>`. Omit it on the
   * dashboard: that route IS Home, and "Home / Dashboard" would name the same
   * place twice.
   */
  page?: string
  /** 这页是干什么的。只进标题旁问号的悬停提示，不再作为副标题铺在标题下面（用户 2026-09-13） */
  description?: string
  /** 状态性的一行小字（如「仅显示前 N 条」），有才渲染；说明文字不要放这里 */
  note?: string
  /** The dark primary button. Omitted only where a page has no create action. */
  action?: ReactNode
}) {
  const { t } = useLanguage()
  const homeLabel = portalHome ? t("portal.title") : t("nav.dashboard")
  return (
    // Stacked below 450px, one row from 450px up. On a narrow phone the Tickets
    // header put Filters and New ticket beside the title and squeezed the
    // description into a three-line column; under 450px the actions drop below
    // it instead. 450 is the owner's number, set on 2026-08-18 — it is not a
    // Tailwind step, so it is an arbitrary `min-[450px]:` variant rather than a
    // new breakpoint token: one band wants it, nothing else does.
    //
    // A viewport breakpoint, NOT a container query. `@lg:` was tried first and
    // silently did nothing on /tickets: that route is the one page root without
    // `@container` (the board is `<section className="flex w-full min-w-0
    // flex-col gap-4">`), so every `@` variant here matched nothing and the
    // header stayed stacked at 1280px. A `@` variant with no container ancestor
    // fails open and looks exactly like a working rule until you resize.
    <header className="-mb-1 flex flex-col items-start gap-3 min-[450px]:flex-row min-[450px]:items-center min-[450px]:justify-between min-[450px]:gap-4">
      <div className="w-full min-w-0">
        <h1 className="sr-only">{page ?? homeLabel}</h1>
        <Breadcrumb>
          <BreadcrumbList>
            <BreadcrumbItem>
              {page ? (
                <BreadcrumbLink
                  render={
                    <Link
                      to={portalHome ? "/portal" : "/"}
                      search={true}
                      className="flex items-center gap-1.5"
                    />
                  }
                >
                  <HouseIcon className="size-3.5 shrink-0" aria-hidden="true" />
                  {homeLabel}
                </BreadcrumbLink>
              ) : (
                <BreadcrumbPage className="flex items-center gap-1.5 font-medium text-foreground">
                  <HouseIcon className="size-3.5 shrink-0" aria-hidden="true" />
                  {homeLabel}
                  {description ? <HelpTip label={homeLabel} text={description} /> : null}
                </BreadcrumbPage>
              )}
            </BreadcrumbItem>
            {page ? (
              <>
                <BreadcrumbSeparator className="shrink-0 opacity-60">
                  /
                </BreadcrumbSeparator>
                <BreadcrumbItem className="min-w-0">
                  <BreadcrumbPage className="flex items-center gap-1 truncate font-medium text-foreground">
                    {page}
                    {description ? <HelpTip label={page} text={description} /> : null}
                  </BreadcrumbPage>
                </BreadcrumbItem>
              </>
            ) : null}
          </BreadcrumbList>
        </Breadcrumb>
        {/* 4px between the crumb and the line under it. Preflight strips the
            paragraph's margin, so the two sat on their line-heights alone and
            read as one block. Design decision. */}
        {note ? (
          <p className="mt-1 text-sm text-pretty text-muted-foreground">{note}</p>
        ) : null}
      </div>

      {action ? <div className="shrink-0">{action}</div> : null}
    </header>
  )
}
