// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Source: https://reui.io/r/base-nova/app-shell-7.json - file `components/app-shell.tsx`
// Edits:
//   1. Takes `children` and renders it where the block's four dashed
//      placeholder divs were. A block used as a route layout has to accept
//      children; the block's own content slot wrapper
//      (`flex flex-1 flex-col gap-4 p-4`) is kept exactly as shipped.
//   2. Mounts the one app-wide upgrade dialog (features/shared/upgrade-dialog).
//   Nothing else is changed. Nav labels, logo, news copy, system stats and
//   every className are the block's own and await the developer's direction.
import { type CSSProperties, type ReactNode } from "react"

import { cn } from "@/lib/utils"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { UpgradeHost } from "@/features/shared/upgrade-dialog"

import { AppHeader } from "./app-header"
import { AppSidebar } from "./app-sidebar"

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <SidebarProvider
      className={cn(
        "flex flex-col",
        "[--sidebar:var(--color-background)]",
        "[--sidebar-accent:color-mix(in_oklab,var(--color-primary)_5%,transparent)]",
        "[--sidebar-accent-foreground:var(--color-primary)]"
      )}
      style={
        {
          "--sidebar-width": "260px",
          "--sidebar-width-icon": "62px",
          "--header-height": "50px",
        } as CSSProperties
      }
    >
      {/* Header */}
      <AppHeader />
      <div className="flex min-w-0 flex-1">
        <AppSidebar />
        {/* `min-w-0` passed in rather than edited into `components/ui/sidebar.tsx`,
            which is CLI-owned and would lose it on the next `shadcn add`. */}
        <SidebarInset className="min-w-0">
          {/* `min-w-0` added to the block's wrapper. Every page until now
              was narrower than the column, so nothing showed it; the Tickets
              board is a six-column horizontal scroller and it stretched this
              wrapper — and `SidebarInset` above it — to 1385px inside a
              1140px column, measured. The page then ran off the right edge
              and took its primary button with it. A flex item defaults to
              `min-width: auto`, which is what let the content win; `min-w-0`
              hands the width back to the column so the board scrolls
              instead. */}
          {/* The page header lines up with the sidebar's SEARCH INPUT, which is the
              first thing in the sidebar a reader's eye lands on — a design decision.
              That input sits 16px below the app header: `SidebarHeader` carries
              `py-2` and the wrapper around SearchForm adds `pt-2`. So this slot
              keeps 16px on top, and `gap-4` gives the header the same 16px
              underneath it before the first card. A `py-2` version was tried
              and was 8px too tight. */}
          <div className="flex min-w-0 flex-1 flex-col gap-4 p-4">
            {children}
          </div>
        </SidebarInset>
      </div>
      <UpgradeHost />
    </SidebarProvider>
  )
}
