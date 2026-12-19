// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 设置 → 通用 的静态选项。模板 settings-3 的种子数据 2026-09-15 起只剩这两样：
 * 语言列表与品牌色色板。区域 / 每周起始日 / 演示默认值 / 坐席偏好都随真接口一起去掉了。
 */

import type { useLanguage } from "@/context/language-provider"

export type SelectOption = {
  value: string
  label: string
}

export type AccentColorOption = {
  name: string
  value: string
}

export type TFn = ReturnType<typeof useLanguage>["t"]

/** 邮件与门户的语言。语言名用各自母语书写，不走翻译。 */
export const LANGUAGES: SelectOption[] = [
  { value: "zh", label: "中文" },
  { value: "en", label: "English" },
]

export const getAccentColors = (t: TFn): AccentColorOption[] => [
  { name: t("settings.general.color.slate"), value: "#64748b" },
  { name: t("settings.general.color.rose"), value: "#f43f5e" },
  { name: t("settings.general.color.orange"), value: "#f97316" },
  { name: t("settings.general.color.violet"), value: "#8b5cf6" },
  { name: t("settings.general.color.emerald"), value: "#10b981" },
  { name: t("settings.general.color.sky"), value: "#0ea5e9" },
]
