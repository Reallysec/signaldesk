// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `solution-users-1`.
 * Source: https://reui.io/r/base-nova/solution-users-1.json (components/bulk-action-bar.tsx)
 * Preview: https://reui.io/preview/base/solution-users-1
 *
 * Relocated from staging into this feature folder. One edit beyond that: the
 * block's `onValueChange={(value) => onRoleChange(value as MemberRole)}` cast
 * is gone — see the inline comment on the Select below.
 *
 * Control size, fixed 2026-08-18: every control here was `size="sm"`, which is
 * 28px under base-nova. This template's tier is 32px — measured against the
 * Invite people button on this same page.
 *
 * 动作对着后端改：改角色、停用走 PATCH /api/users/:id；模板的「重发邀请」没有
 * 后端（没有邀请邮件），换成旧页有的「批量删除」（DELETE /api/users/:id 逐个打）。
 */

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import type { UserRole } from "../api"
import { ROLE_LABEL_KEY, ROLE_ORDER } from "./data"
import { PencilIcon, PauseCircleIcon, Trash2Icon } from "lucide-react"

interface BulkActionBarProps {
  selectedCount: number
  roleValue: UserRole
  onRoleChange: (value: UserRole) => void
  onChangeRole: () => void
  onDeactivate: () => void
  onDelete: () => void
  onClear: () => void
  pending: boolean
}

export function BulkActionBar({
  selectedCount,
  roleValue,
  onRoleChange,
  onChangeRole,
  onDeactivate,
  onDelete,
  onClear,
  pending,
}: BulkActionBarProps) {
  const { t } = useLanguage()
  const roleOptions = ROLE_ORDER.map((value) => ({
    value,
    label: t(ROLE_LABEL_KEY[value]),
  }))

  return (
    <div className="flex flex-col gap-3 bg-muted/25 px-(--frame-panel-header-px) py-(--frame-panel-header-py) lg:flex-row lg:items-center lg:justify-between">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium">
          {t("team.selectedCount", String(selectedCount))}
        </span>
        <span className="text-xs text-muted-foreground">
          {t("team.bulkHint")}
        </span>
      </div>

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={roleValue}
          onValueChange={(value) => {
            if (!value) return
            onRoleChange(value)
          }}
          items={roleOptions}
        >
          <SelectTrigger size="default" className="w-[164px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectGroup>
              {roleOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>

        <Button
          type="button"
          size="default"
          variant="outline"
          onClick={onChangeRole}
          disabled={pending}
        >
          <PencilIcon data-icon="inline-start" aria-hidden="true" />
          {t("team.changeRole")}
        </Button>

        <Button
          type="button"
          size="default"
          variant="outline"
          onClick={onDelete}
          disabled={pending}
        >
          <Trash2Icon data-icon="inline-start" aria-hidden="true" />
          {t("users.bulkDeleteBtn")}
        </Button>

        <Button type="button" size="default" onClick={onDeactivate} disabled={pending}>
          <PauseCircleIcon data-icon="inline-start" aria-hidden="true" />
          {t("users.bulkDeactivate")}
        </Button>

        <Button type="button" size="default" variant="ghost" onClick={onClear}>
          {t("team.clearSelection")}
        </Button>
      </div>
    </div>
  )
}
