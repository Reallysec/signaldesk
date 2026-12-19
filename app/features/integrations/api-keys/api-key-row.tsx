// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `form-8`.
 * Source: https://reui.io/r/base-nova/form-8.json (components/api-key-row.tsx)
 * Preview: https://reui.io/preview/base/form-8
 *
 * Structure, class strings and control mix are the block's. What changed:
 *
 *   - `"use client"` stripped; `IconPlaceholder` replaced by the lucide icons
 *     it named; data is a GET /api/api-keys row.
 *   - Left column: name + status badge as the block; the owner / environment /
 *     stack subline became description + scope badges (the backend has none of
 *     the three).
 *   - Right column: the read-only InputGroup shows `keyPrefix` + mask. The
 *     backend never returns the plaintext (sha256 in DB), so the block's
 *     Reveal and Copy actions are gone, and Rotate has no endpoint; the slot
 *     holds Edit / Revoke / Delete instead. Revoke hides on REVOKED rows.
 *   - Meta line under the input: expires / last used / request count / IP
 *     allow-list, from the old page. Dates via formatDateTime.
 *   - InputGroupButton keeps the block's `icon-xs`: it sits inside a 32px
 *     input, the template's 32px control would not fit.
 */

import type { ReactNode } from "react"
import { BanIcon, PencilIcon, Trash2Icon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Separator } from "@/components/ui/separator"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"

import type { ApiKeyRecord } from "./api"
import { STATUS_BADGE_VARIANTS, STATUS_LABEL_KEYS } from "./data"

function RowAction({
  label,
  children,
  onClick,
  variant = "ghost",
}: {
  label: string
  children: ReactNode
  onClick: () => void
  variant?: "ghost" | "destructive"
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <InputGroupButton
            type="button"
            variant={variant}
            size="icon-xs"
            aria-label={label}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="top" className="text-xs">
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function ApiKeyRow({
  apiKey,
  onEdit,
  onRevoke,
  onDelete,
  showSeparator = false,
}: {
  apiKey: ApiKeyRecord
  onEdit: (key: ApiKeyRecord) => void
  onRevoke: (key: ApiKeyRecord) => void
  onDelete: (key: ApiKeyRecord) => void
  showSeparator?: boolean
}) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()
  const displayValue = `${apiKey.keyPrefix}••••••••••••`

  return (
    <div className="flex flex-col">
      <div className="grid gap-3 px-4 py-4 md:grid-cols-[minmax(0,1fr)_minmax(18rem,0.9fr)] md:items-center">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{apiKey.name}</span>
            <Badge variant={STATUS_BADGE_VARIANTS[apiKey.status]}>
              {t(STATUS_LABEL_KEYS[apiKey.status])}
            </Badge>
          </div>

          <div className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            {apiKey.description ? (
              <>
                <span className="min-w-0 truncate">{apiKey.description}</span>
                <span aria-hidden="true" className="size-1 rounded-full bg-gray-400" />
              </>
            ) : null}
            {apiKey.permissions.map((scope) => (
              <Badge key={scope} variant="outline" className="font-mono text-xs">
                {scope}
              </Badge>
            ))}
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-1.5 md:items-end">
          <InputGroup className="bg-background md:max-w-md">
            <InputGroupInput
              readOnly
              value={displayValue}
              aria-label={`${apiKey.name} key`}
              className="font-mono text-xs"
            />
            <InputGroupAddon align="inline-end">
              <RowAction label={t("common.edit")} onClick={() => onEdit(apiKey)}>
                <PencilIcon className="size-4" aria-hidden="true" />
              </RowAction>
              {apiKey.status !== "REVOKED" ? (
                <RowAction label={t("apiKey.revoke")} onClick={() => onRevoke(apiKey)}>
                  <BanIcon className="size-4" aria-hidden="true" />
                </RowAction>
              ) : null}
              <RowAction
                label={t("common.delete")}
                variant="destructive"
                onClick={() => onDelete(apiKey)}
              >
                <Trash2Icon className="size-4" aria-hidden="true" />
              </RowAction>
            </InputGroupAddon>
          </InputGroup>

          <div className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span>
              {t(
                "apiKey.expires",
                apiKey.expiresAt ? formatDateTime(apiKey.expiresAt, dateLocale) : t("apiKey.never")
              )}
            </span>
            <span aria-hidden="true" className="size-1 rounded-full bg-gray-400" />
            <span>
              {t(
                "apiKey.lastUsed",
                apiKey.lastUsedAt
                  ? formatDateTime(apiKey.lastUsedAt, dateLocale)
                  : t("apiKey.neverUsed")
              )}
            </span>
            <span aria-hidden="true" className="size-1 rounded-full bg-gray-400" />
            <span>{t("apiKey.requests", String(apiKey.requestCount ?? 0))}</span>
            {apiKey.allowedIps.length > 0 ? (
              <>
                <span aria-hidden="true" className="size-1 rounded-full bg-gray-400" />
                <span className="font-mono">IP: {apiKey.allowedIps.join(", ")}</span>
              </>
            ) : null}
          </div>
        </div>
      </div>
      {showSeparator ? <Separator /> : null}
    </div>
  )
}
