// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `profile-5`.
 * Source: https://reui.io/r/base-nova/profile-5.json (components/settings-section.tsx)
 * Preview: https://reui.io/preview/base/profile-5
 *
 * Verbatim. Mechanical changes only:
 *   1. `"use client"` stripped — `components.json` has `rsc: false`.
 *   2. `IconPlaceholder` resolved to its `lucide` prop.

 * Design decision: page and section titles one step down from what
 * the block ships (text-xl -> text-lg for the page title, text-base ->
 * text-sm for a section). Each block sizes for a standalone demo page;
 * inside this app they sit under a tab bar in a fixed content column.
 */

import type { ReactNode } from "react"

import { HelpTip } from "@/features/shared/help-tip"
import { cn } from "@/lib/utils"

interface SettingsSectionProps {
  title: string
  description?: string
  children: ReactNode
  className?: string
}

export function SettingsSection({
  title,
  description,
  children,
  className,
}: SettingsSectionProps) {
  return (
    <section className={cn("flex flex-col gap-3.5", className)}>
      {/* Heading */}
      <div className="flex flex-col gap-px">
        <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
          {title}
          {description ? <HelpTip label={title} text={description} /> : null}
        </h2>
      </div>

      {children}
    </section>
  )
}
