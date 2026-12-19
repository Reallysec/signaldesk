// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `profile-3`.
 * Source: https://reui.io/r/base-nova/profile-3.json (components/field-label-with-hint.tsx)
 * Preview: https://reui.io/preview/base/profile-3
 *
 * Verbatim. Mechanical changes only:
 *   1. `"use client"` stripped — `components.json` has `rsc: false`.
 *   2. `IconPlaceholder` resolved to its `lucide` prop.
 */

import { type ReactNode } from "react"

import { FieldLabel } from "@/components/ui/field"
import { useLanguage } from "@/context/language-provider"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { InfoIcon } from "lucide-react"

export function FieldLabelWithHint({
  htmlFor,
  label,
  hint,
  addon,
}: {
  htmlFor: string
  label: string
  hint?: string
  addon?: ReactNode
}) {
  const { t } = useLanguage()
  return (
    <div className="flex items-center gap-1.5">
      <FieldLabel htmlFor={htmlFor}>{label}</FieldLabel>
      {hint ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className="inline-flex rounded-sm p-0.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                aria-label={t("account.infoAria", label)}
              />
            }
          >
            <InfoIcon aria-hidden="true" className="size-4" />
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-xs p-3">
            <p className="text-sm leading-5">{hint}</p>
          </TooltipContent>
        </Tooltip>
      ) : null}
      {addon}
    </div>
  )
}
