// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible"

// Thin wrapper over the base-ui Collapsible primitive, matching the data-slot
// convention of the other ui/* wrappers (see tabs.tsx). base-ui names the open
// region a Panel; it is re-exported here as CollapsibleContent so blocks that
// expect the shadcn trio (Collapsible / CollapsibleTrigger / CollapsibleContent)
// compose unchanged. The root carries data-open, so triggers can rotate a
// chevron with the `in-data-open:` variant.

function Collapsible({ className, ...props }: CollapsiblePrimitive.Root.Props) {
  return (
    <CollapsiblePrimitive.Root
      data-slot="collapsible"
      className={className}
      {...props}
    />
  )
}

function CollapsibleTrigger({
  className,
  ...props
}: CollapsiblePrimitive.Trigger.Props) {
  return (
    <CollapsiblePrimitive.Trigger
      data-slot="collapsible-trigger"
      className={className}
      {...props}
    />
  )
}

function CollapsibleContent({
  className,
  ...props
}: CollapsiblePrimitive.Panel.Props) {
  return (
    <CollapsiblePrimitive.Panel
      data-slot="collapsible-content"
      className={className}
      {...props}
    />
  )
}

export { Collapsible, CollapsibleTrigger, CollapsibleContent }
