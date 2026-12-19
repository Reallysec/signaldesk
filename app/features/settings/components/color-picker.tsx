// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 品牌色（设置 → 通用）。模板 settings-3 的 ColorPicker 改成受控：
 * 值是 #rrggbb 或空串（空 = 默认，邮件页眉用内置深灰、门户用主题色）。
 * 这个颜色只作用门户与邮件页眉，不改坐席后台的 --primary。
 */

import { cn } from "@/lib/utils"
import { FieldLegend, FieldSet } from "@/components/ui/field"
import { useLanguage } from "@/context/language-provider"
import { getAccentColors } from "./data"
import { CheckIcon, XIcon } from "lucide-react"

export function ColorPicker({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}) {
  const { t } = useLanguage()
  const colors = getAccentColors(t)
  const swatch = (selected: boolean) =>
    cn(
      "flex size-7 items-center justify-center rounded-full transition-shadow",
      selected && "ring-2 ring-ring ring-offset-2 ring-offset-background"
    )

  return (
    <FieldSet className="gap-0">
      <FieldLegend className="sr-only">{t("settings.general.accentColorLegend")}</FieldLegend>
      <div className="flex items-center gap-3">
        {/* 默认：不设品牌色 */}
        <button
          type="button"
          aria-label={t("settings.general.colorDefault")}
          title={t("settings.general.colorDefault")}
          onClick={() => onChange("")}
          className={cn(swatch(value === ""), "border border-border bg-muted text-muted-foreground")}
        >
          {value === "" ? <CheckIcon className="size-3" aria-hidden="true" /> : <XIcon className="size-3" aria-hidden="true" />}
        </button>
        {colors.map((color) => (
          <button
            key={color.value}
            type="button"
            aria-label={color.name}
            title={color.name}
            onClick={() => onChange(color.value)}
            className={swatch(value === color.value)}
            style={{ backgroundColor: color.value }}
          >
            {value === color.value ? <CheckIcon className="size-3 text-white" aria-hidden="true" /> : null}
          </button>
        ))}
      </div>
    </FieldSet>
  )
}
