// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `settings-8` (endpoint-actions-menu.tsx).
 * Preview: https://reui.io/preview/base/settings-8
 *
 * The block hard-codes four entries (manage / deliveries / rotate / remove).
 * Webhook and SMTP rows need different sets, so the entries come in as a
 * list; the destructive ones render after the block's separator. Named
 * control-size standards: `icon-sm` -> `icon` (AGENT_BRIEF rule 3).
 */

import { EllipsisVerticalIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

import type { EndpointAction } from "./endpoint-data"

export function EndpointActionsMenu({
  name,
  actions,
}: {
  name: string
  actions: EndpointAction[]
}) {
  const { t } = useLanguage()
  const primary = actions.filter((a) => !a.destructive)
  const destructive = actions.filter((a) => a.destructive)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          // template standard: block ships icon-sm (28px), this template's icon is 32px
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`${t("common.actions")}: ${name}`}
          >
            <EllipsisVerticalIcon aria-hidden="true" />
          </Button>
        }
      />

      {/* Content */}
      <DropdownMenuContent align="end" className="min-w-44">
        <DropdownMenuGroup>
          {primary.map((action) => (
            <DropdownMenuItem
              key={action.id}
              disabled={action.disabled}
              onClick={action.onClick}
            >
              {action.icon}
              {action.label}
            </DropdownMenuItem>
          ))}

          {destructive.length > 0 ? <DropdownMenuSeparator /> : null}

          {destructive.map((action) => (
            <DropdownMenuItem
              key={action.id}
              variant="destructive"
              disabled={action.disabled}
              onClick={action.onClick}
            >
              {action.icon}
              {action.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
