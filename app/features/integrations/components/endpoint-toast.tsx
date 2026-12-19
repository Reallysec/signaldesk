// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `settings-8` (endpoint-toast.tsx).
 * Preview: https://reui.io/preview/base/settings-8
 *
 * IconPlaceholder resolved to lucide; the Dismiss label is passed in because
 * this is not a component and cannot call useLanguage. One addition: an
 * optional `action` button next to Dismiss, used to copy a freshly rotated
 * signing secret, which the backend shows once. Otherwise verbatim.
 */

import { CheckIcon, InfoIcon } from "lucide-react"
import { toast } from "sonner"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

// ── Show Endpoint Toast ──

export function showEndpointToast({
  title,
  description,
  variant = "info",
  dismissLabel,
  action,
}: {
  title: string
  description: string
  variant?: "info" | "success"
  dismissLabel: string
  action?: { label: string; onClick: () => void }
}) {
  toast.custom((id) => (
    <div className="bg-invert text-invert-foreground flex w-[356px] items-start gap-3 rounded-md border border-transparent p-4 shadow-lg">
      <span
        className={cn(
          "flex h-5 shrink-0 items-center",
          variant === "success" ? "text-green-500" : "text-info"
        )}
      >
        {variant === "success" ? (
          <CheckIcon className="size-4" aria-hidden="true" />
        ) : (
          <InfoIcon className="size-4" aria-hidden="true" />
        )}
      </span>

      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-sm font-semibold">{title}</p>
        <p className="text-invert-foreground/70 text-sm break-all">{description}</p>

        <div className="mt-2 flex gap-2">
          {action ? (
            <Button
              size="xs"
              variant="outline"
              className="bg-background/10 border-border/10 text-invert-foreground"
              onClick={action.onClick}
            >
              {action.label}
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="outline"
            className="bg-background/10 border-border/10 text-invert-foreground"
            onClick={() => toast.dismiss(id)}
          >
            {dismissLabel}
          </Button>
        </div>
      </div>
    </div>
  ))
}
