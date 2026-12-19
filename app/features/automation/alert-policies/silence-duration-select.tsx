// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/** 静默时长下拉（静默规则页与告警详情「静默此类」共用）。后端上限 30 天 */

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useLanguage } from "@/context/language-provider"

const SILENCE_HOURS =[1, 2, 4, 8, 24, 72, 168] as const

export function SilenceDurationSelect({
  id,
  value,
  onChange,
}: {
  id?: string
  value: number
  onChange: (hours: number) => void
}) {
  const { t } = useLanguage()
  const label = (h: number) =>
    h >= 24 && h % 24 === 0 ? t("alertPolicy.silence.days", String(h / 24)) : t("alertPolicy.silence.hours", String(h))
  return (
    <Select
      value={String(value)}
      onValueChange={(next) => {
        if (next) onChange(Number(next))
      }}
    >
      <SelectTrigger id={id} className="w-full">
        <SelectValue>{label(value)}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {SILENCE_HOURS.map((h) => (
            <SelectItem key={h} value={String(h)}>
              {label(h)}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}
