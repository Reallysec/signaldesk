// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Source: https://reui.io/r/base-nova/app-shell-7.json - file `components/sidebar-rail-toggle.tsx`
// Edits:
//   1. Relocated from src/components/blocks/app-shell-7/components/ to
//      src/features/app-shell/components/. The whole directory moved together,
//      so every relative import is the block's own and unchanged.
//   2. The two grip bars were `bg-foreground/40`. In LIGHT theme that is 40% of
//      a near-black, so the handle read as a short DARK mark sitting on the
//      sidebar divider — the owner reported it repeatedly as "a dark border on
//      the border". It is now `bg-border`, the divider's own colour, so the
//      handle belongs to the line instead of interrupting it; hover still
//      darkens it to `foreground/50` so it is discoverable. In dark theme the
//      original read fine, which is why it survived every check made there.
//   Nothing else is changed: no structure, no seed data.
import { cn } from "@/lib/utils"
import { useSidebar } from "@/components/ui/sidebar"

export function SidebarRailToggle() {
  const { state, toggleSidebar } = useSidebar()
  const isExpanded = state === "expanded"

  return (
    <button
      type="button"
      aria-label={isExpanded ? "Collapse sidebar" : "Expand sidebar"}
      onClick={toggleSidebar}
      style={{
        left: isExpanded ? "var(--sidebar-width)" : "var(--sidebar-width-icon)",
      }}
      className={cn(
        "group/rail fixed z-30 flex h-12 w-7 cursor-pointer items-center pl-2 outline-none",
        "top-[calc(var(--header-height)+50%)] -translate-y-1/2",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
        "focus-visible:rounded-sm",
        "transition-[left] duration-200 ease-linear"
      )}
    >
      <span className="flex flex-col items-center">
        <span
          aria-hidden="true"
          className={cn(
            "block h-2 w-0.5 rounded-t-full bg-border",
            "origin-bottom transition-all duration-100 ease-linear",
            isExpanded
              ? "group-hover/rail:rotate-40 group-hover/rail:bg-foreground/50"
              : "group-hover/rail:-rotate-40 group-hover/rail:bg-foreground/50"
          )}
        />
        <span
          aria-hidden="true"
          className={cn(
            "block h-2 w-0.5 rounded-b-full bg-border",
            "origin-top transition-all duration-100 ease-linear",
            isExpanded
              ? "group-hover/rail:-rotate-40 group-hover/rail:bg-foreground/50"
              : "group-hover/rail:rotate-40 group-hover/rail:bg-foreground/50"
          )}
        />
      </span>

      <span
        className={cn(
          "absolute left-full -ml-2 border border-border bg-foreground px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-background shadow-xs shadow-black/5",
          "rounded-md",
          "pointer-events-none -translate-x-0.5 opacity-0 transition-all duration-200 ease-out",
          "group-hover/rail:translate-x-0 group-hover/rail:opacity-100"
        )}
      >
        {isExpanded ? "Collapse" : "Expand"}
      </span>
    </button>
  )
}
