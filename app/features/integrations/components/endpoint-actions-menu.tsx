// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Webhook and SMTP rows need different sets of entries, so they come in as a
 * list; the destructive ones render after the separator.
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
          // app standard: icon buttons are 32px (size="icon")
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
