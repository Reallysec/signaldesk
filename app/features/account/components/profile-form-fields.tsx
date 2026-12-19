// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `profile-3`.
 * Source: https://reui.io/r/base-nova/profile-3.json (components/profile-form-fields.tsx)
 * Preview: https://reui.io/preview/base/profile-3
 *
 * Verbatim. Mechanical changes only:
 *   1. `"use client"` stripped — `components.json` has `rsc: false`.
 *   2. `IconPlaceholder` resolved to its `lucide` prop.
 *   3. 每个控件多一个可选的 `onValueChange`，让 profile-settings 在保存时拿得到
 *      选中的值；控件本身仍是非受控，Reset 靠父级换 key 重挂。Select 多一个
 *      `disabled`（角色只读展示）。
 */

import { useState } from "react"
import { PhoneInput } from "@/components/reui/phone-input"

import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
} from "@/components/ui/combobox"
import { Field } from "@/components/ui/field"
import { useLanguage } from "@/context/language-provider"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import { TIMEZONE_GROUPS, type SelectOption } from "./data"

export function CompactSelectField({
  id,
  options,
  defaultValue,
  disabled,
  onValueChange,
}: {
  id: string
  options: SelectOption[]
  defaultValue: SelectOption
  disabled?: boolean
  onValueChange?: (value: string) => void
}) {
  return (
    <Field className="w-full">
      <Select
        defaultValue={defaultValue}
        items={options}
        disabled={disabled}
        onValueChange={(item: SelectOption | null) => {
          if (item) onValueChange?.(item.value)
        }}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue>
            {(item: SelectOption | null) => item?.label ?? null}
          </SelectValue>
        </SelectTrigger>

        <SelectContent className="w-(--anchor-width)">
          <SelectGroup>
            {options.map((option) => (
              <SelectItem key={option.value} value={option}>
                {option.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  )
}

export function TimezoneComboboxField({
  id,
  defaultValue,
  placeholder,
  onValueChange,
}: {
  id: string
  defaultValue: string
  placeholder?: string
  onValueChange?: (value: string) => void
}) {
  const { t } = useLanguage()
  return (
    <Field className="w-full">
      <Combobox
        items={TIMEZONE_GROUPS}
        defaultValue={defaultValue}
        onValueChange={(value: string | null) => onValueChange?.(value ?? "")}
      >
        <ComboboxInput
          id={id}
          placeholder={
            placeholder ?? t("account.profile.timezonePlaceholder")
          }
          className="w-full"
        />
        <ComboboxContent className="w-(--anchor-width) min-w-(--anchor-width)">
          <ComboboxEmpty>
            {t("account.profile.timezoneEmpty")}
          </ComboboxEmpty>
          <ComboboxList>
            {(group) => (
              <ComboboxGroup key={group.value} items={group.items}>
                <ComboboxLabel>{t(group.labelKey)}</ComboboxLabel>
                <ComboboxCollection>
                  {(item) => (
                    <ComboboxItem key={item} value={item}>
                      {item}
                    </ComboboxItem>
                  )}
                </ComboboxCollection>
              </ComboboxGroup>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </Field>
  )
}

export function ProfilePhoneField({
  id,
  defaultValue,
  defaultCountry = "US",
  onValueChange,
}: {
  id: string
  defaultValue: string
  defaultCountry?: "US" | "DE" | "GB" | "AE" | "UZ" | "CN"
  onValueChange?: (value: string) => void
}) {
  const [value, setValue] = useState(defaultValue)
  const { t } = useLanguage()

  return (
    <PhoneInput
      id={id}
      className="w-full"
      defaultCountry={defaultCountry}
      value={value}
      onChange={(nextValue) => {
        setValue(nextValue || "")
        onValueChange?.(nextValue || "")
      }}
      placeholder={t("account.profile.phonePlaceholder")}
    />
  )
}
