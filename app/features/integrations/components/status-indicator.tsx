// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `settings-8` (status-indicator.tsx).
 * Preview: https://reui.io/preview/base/settings-8
 *
 * Label goes through i18n, Badge at the template's default size.
 */

import { Badge } from "@/components/reui/badge"

import { useLanguage } from "@/context/language-provider"
import { STATUS_CONFIG, type EndpointStatus } from "./endpoint-data"

// ── Status Indicator ──

export function StatusIndicator({ status }: { status: EndpointStatus }) {
  const { t } = useLanguage()
  const config = STATUS_CONFIG[status]

  return (
    <Badge variant={config.variant} size="default">
      {t(config.labelKey, config.fallback)}
    </Badge>
  )
}
