// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `settings-8` (endpoint-row.tsx).
 * Preview: https://reui.io/preview/base/settings-8
 *
 * Structure, row order and class strings are the block's. What changed:
 *
 *   - The row no longer knows the record: Webhook and SMTP pages hand in the
 *     icon, name, alerts, status, the subscribed-event badges and the
 *     description lines (URL copy, SMTP host, stats) as props.
 *   - The Switch is the real enabled flag; `busy` disables it while the PATCH
 *     is in flight.
 *   - The menu entries come as a list, see endpoint-actions-menu.tsx.
 */

import type { ReactNode } from "react"

import { Badge } from "@/components/reui/badge"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { Switch } from "@/components/ui/switch"

import type { EndpointAction, EndpointAlert, EndpointStatus } from "./endpoint-data"
import { EndpointActionsMenu } from "./endpoint-actions-menu"
import { EndpointAlertIndicator } from "./endpoint-alert-indicator"
import { StatusIndicator } from "./status-indicator"

export interface EndpointRowProps {
  icon: ReactNode
  name: string
  status: EndpointStatus
  alerts: EndpointAlert[]
  /** 订阅事件的显示名，每个一枚 outline 徽章 */
  events: string[]
  /** 第一副行，块里是可复制的 URL */
  description: ReactNode
  /** 其余副行（统计、SMTP 地址等） */
  secondary?: ReactNode
  enabled: boolean
  busy?: boolean
  onToggle: (enabled: boolean) => void
  actions: EndpointAction[]
}

// ── Endpoint Row ──

export function EndpointRow({
  icon,
  name,
  status,
  alerts,
  events,
  description,
  secondary,
  enabled,
  busy,
  onToggle,
  actions,
}: EndpointRowProps) {
  return (
    <Item variant="outline" className="border-x-0 border-t-0 last:border-b-0">
      {/* Media */}
      <ItemMedia variant="icon" className="translate-y-0! self-center!">
        <Item className="border-border flex size-10 items-center justify-center border p-0 [&_svg]:opacity-60">
          {icon}
        </Item>
      </ItemMedia>

      {/* Content */}
      <ItemContent className="min-w-0 gap-1">
        <ItemTitle className="min-w-0 gap-2">
          <span className="min-w-0 truncate">{name}</span>
          <span className="flex shrink-0 items-center gap-1">
            {alerts.map((alert) => (
              <EndpointAlertIndicator key={alert.id} alert={alert} />
            ))}
          </span>
          <StatusIndicator status={status} />
        </ItemTitle>

        <ItemDescription className="min-w-0">{description}</ItemDescription>

        {secondary}

        {events.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {events.map((event) => (
              <Badge key={event} variant="outline" size="default">
                {event}
              </Badge>
            ))}
          </div>
        ) : null}
      </ItemContent>

      {/* Actions */}
      <ItemActions className="gap-2 self-start sm:self-center">
        <Switch
          checked={enabled}
          disabled={busy}
          onCheckedChange={(checked: boolean) => onToggle(checked)}
          aria-label={name}
        />

        <EndpointActionsMenu name={name} actions={actions} />
      </ItemActions>
    </Item>
  )
}
