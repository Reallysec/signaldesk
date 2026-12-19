// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 看板卡片、表格、抽屉三处共用的徽章，同一条记录换个地方不换颜色。
 * 优先级直接用工单的 TicketPriorityBadge：问题的 P1..P4 就是工单那一套。
 */
import { Badge } from "@/components/reui/badge"
import { useLanguage } from "@/context/language-provider"

import type { ChangeRisk, ChangeType, ItsmKind } from "../api"
import { RISK_BADGE, statusBadgeVariant, statusKey, toKey } from "./data"

export { TicketPriorityBadge as PriorityBadge } from "@/features/tickets/components/ticket-columns"

export function ItsmStatusBadge({ kind, status }: { kind: ItsmKind; status: string }) {
  const { t } = useLanguage()
  return <Badge variant={statusBadgeVariant(kind, status)}>{t(statusKey(kind, status), status)}</Badge>
}

export function RiskBadge({ risk }: { risk: ChangeRisk }) {
  const { t } = useLanguage()
  return <Badge variant={RISK_BADGE[risk] ?? "secondary"}>{t(`itsm.risk${toKey(risk)}`, risk)}</Badge>
}

export function ChangeTypeBadge({ type }: { type: ChangeType }) {
  const { t } = useLanguage()
  return (
    <Badge variant="outline" className="bg-background">
      {t(`itsm.type${toKey(type)}`, type)}
    </Badge>
  )
}
