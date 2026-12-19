// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * The one close button every sheet in this template uses.
 *
 * Why it exists. Each sheet turns the primitive's own corner button off with
 * `showCloseButton={false}` and puts its own in the header, so that the button
 * sits on the header's baseline rather than floating over the content. That is
 * the right call and it stays — but nine sheets each hand-rolled it, and by
 * 2026-08-21 they had drifted into six different buttons:
 *
 *   add-ticket          size="icon"     text-muted-foreground hover:text-foreground
 *   ticket-detail       size="icon"     shrink-0
 *   article             size="icon"     shrink-0
 *   contact-detail      size="icon-sm"  shrink-0
 *   escalation-detail   size="icon-sm"  shrink-0
 *   member-detail       size="icon-sm"  mutedIconButtonClassName
 *   add-contact         (none at all — footer Cancel only)
 *   add-exception       (none at all)
 *   invite-member       (none at all)
 *
 * Three sizes, three class strings, five different `aria-label`s, and three
 * sheets a reader could only leave by Escape, the scrim, or a footer button.
 * Design decision: one pattern, repeated.
 *
 * The size is `icon`, the 32px tier, because that is this template's control
 * standard — counted across `src/features`, 70 Buttons sit on it against 16 on
 * the 28px tier. The three `icon-sm` sheets were the drift, not the rule.
 *
 * `label` is per sheet on purpose. "Close" alone is fine for a sighted user who
 * can see which panel is open; a screen-reader user hears the button out of
 * context, so each sheet says what it closes.
 */

import { XIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { SheetClose } from "@/components/ui/sheet"
import { cn } from "@/lib/utils"

export function SheetCloseButton({
  label,
  className,
}: {
  /** What this button closes, for screen readers: "Close escalation detail". */
  label: string
  className?: string
}) {
  return (
    <SheetClose
      render={
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={label}
          className={cn(
            "shrink-0 text-muted-foreground hover:text-foreground",
            className
          )}
        >
          <XIcon aria-hidden="true" />
        </Button>
      }
    />
  )
}
