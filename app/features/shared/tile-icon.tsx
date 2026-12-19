// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * A mark in an outlined tile — the shape an account wears in this template.
 *
 * It existed twice, and the two copies had already drifted: the grid cell
 * (`contacts/components/columns.tsx:364`) carried `justify-center`, the filter
 * menu's option list (`contacts/components/contacts-grid.tsx:286`) did not, so
 * the same logo sat centred in one place and left-of-centre in the other.
 * Design decision: one component, used in both.
 *
 * `justify-center` is the version that ships. In a 28px tile around a 16px
 * glyph there is 12px to place; without it the flex row's default `start`
 * pushed the mark 2px off centre, the same class of defect as the sidebar's
 * bell icon on the same day.
 *
 * Not a Badge and not an Avatar: `Item variant="outline" size="xs"` is what the
 * ported block uses, and its 1px outline is what separates an invented company
 * mark from the page behind it.
 */

import { type ReactNode } from "react"

import { Item, ItemMedia } from "@/components/ui/item"
import { cn } from "@/lib/utils"

export function TileIcon({
  children,
  className,
}: {
  /** The mark itself, already sized — `size-4` for the 28px tile. */
  children: ReactNode
  className?: string
}) {
  return (
    <Item
      variant="outline"
      size="xs"
      className={cn(
        "size-7 shrink-0 justify-center p-0 text-muted-foreground",
        className
      )}
    >
      <ItemMedia variant="icon" className="size-auto">
        {children}
      </ItemMedia>
    </Item>
  )
}
