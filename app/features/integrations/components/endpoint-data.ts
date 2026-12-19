// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `settings-8` (data.tsx).
 * Preview: https://reui.io/preview/base/settings-8
 *
 * The block's demo seed (five fake endpoints) and its "minutes ago" parsers
 * are gone; what stays is the shape: endpoint status, alert tone, the status
 * and alert badge configs. Webhook and SMTP pages share these; each maps its
 * own backend record onto them.
 */

import type { BadgeProps } from "@/components/reui/badge"

// ── Types ──

/** active = enabled and healthy, failing = enabled but last delivery failed, disabled = switched off */
export type EndpointStatus = "active" | "failing" | "disabled"

export type EndpointAlertTone = "success" | "warning" | "critical"

export interface EndpointAlert {
  id: string
  tone: EndpointAlertTone
  badgeLabel: string
  detail: string
}

/** One row-menu entry; the row renders them in order, `destructive` ones after a separator */
export interface EndpointAction {
  id: string
  label: string
  icon: React.ReactNode
  onClick: () => void
  disabled?: boolean
  destructive?: boolean
}

// ── Config ──

/** 状态徽章：规矩是状态用 *-outline */
export const STATUS_CONFIG: Record<
  EndpointStatus,
  { labelKey: string; fallback: string; variant: BadgeProps["variant"] }
> = {
  active: { labelKey: "common.enabled", fallback: "启用", variant: "success-outline" },
  failing: { labelKey: "integrations.statusFailing", fallback: "最近失败", variant: "warning-outline" },
  disabled: { labelKey: "common.disabled", fallback: "停用", variant: "outline" },
}

export const ALERT_CONFIG: Record<
  EndpointAlertTone,
  {
    toneClassName: string
    badgeVariant: BadgeProps["variant"]
  }
> = {
  success: {
    toneClassName: "text-green-600",
    badgeVariant: "success-light",
  },
  warning: {
    toneClassName: "text-warning",
    badgeVariant: "warning-light",
  },
  critical: {
    toneClassName: "text-destructive",
    badgeVariant: "destructive-light",
  },
}
