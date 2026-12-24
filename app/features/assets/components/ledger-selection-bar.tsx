// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 批量选择条。
 *
 *   1. 只有「删除」一个动作：后端只有单条 DELETE /api/assets/:id，批量删除在
 *      网格里逐条打。
 *   2. 按钮用 `default`（全站控件 32px）。
 *   3. 文案走 useLanguage()。
 */
import { Trash2Icon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { useLanguage } from "@/context/language-provider"

export function LedgerSelectionBar({
  selectedCount,
  onDelete,
  onClear,
  pending,
}: {
  selectedCount: number
  onDelete: () => void
  onClear: () => void
  pending: boolean
}) {
  const { t } = useLanguage()
  return (
    <div className="bg-muted/25 flex flex-col gap-3 px-(--frame-panel-px) py-3 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium">
          {/* 数字放在文案外：t() 的兜底与占位符实参不能同时给 */}
          {t("asset.selected")}: {selectedCount}
        </span>
        <span className="text-muted-foreground text-xs">
          {t("asset.selectedHint")}
        </span>
      </div>

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="default" variant="destructive" onClick={onDelete} disabled={pending}>
          <Trash2Icon data-icon="inline-start" aria-hidden="true" />
          {t("common.delete")}
        </Button>
        <Button type="button" size="default" variant="ghost" onClick={onClear} disabled={pending}>
          {t("common.clear")}
        </Button>
      </div>
    </div>
  )
}
