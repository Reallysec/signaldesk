// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `profile-3`.
 * Source: https://reui.io/r/base-nova/profile-3.json (components/data.tsx)
 * Preview: https://reui.io/preview/base/profile-3
 *
 * Every type and every option array is the block's. Changes, all of them seed:
 *
 *   1. The identity is Pulse's own signed-in operator, read from
 *      `app-shell/data.tsx` rather than copied — `USER` already carries the
 *      name, email and avatar the sidebar shows, and a profile page that
 *      disagrees with the avatar menu two clicks away is the first thing a
 *      buyer notices. Only the fields the shell does not carry are seeded here.
 *   2. `ROLE_OPTIONS` are help-desk roles taken from the Team page's own
 *      `MemberRole` vocabulary, not the block's product/growth/customer ops.
 *   3. `TIMEZONE_GROUPS` keeps the block's three groups and its exact entries.
 *
 * customize: replace with the buyer's own identity provider fields.
 */


import type { useLanguage } from "@/context/language-provider"

// ── Types ──

/** 模块级常量拿不到 t，选项表改成接收 t 的函数，渲染处调用 */
export type TFn = ReturnType<typeof useLanguage>["t"]

export type SelectOption = {
  value: string
  label: string
  description?: string
}

// ── Data ──

/** Nick Bold's own record. Name, email and avatar come from the shell. */
/** 模板字段的缺省值，只在 /me 的 preferences.profile 里没存过时用 */
export const PROFILE_IDENTITY = {
  language: "zh",
  timeFormat: "24-hour",
  startWeek: "monday",
  timezone: "(GMT+8) Shanghai",
} as const

/** The Team page's roles, so one person has one role across the product. */
export const ROLE_OPTIONS: SelectOption[] = [
  {
    value: "owner",
    label: "Owner",
    description: "Holds the workspace, its billing and its recovery path.",
  },
  {
    value: "admin",
    label: "Admin",
    description: "Runs the desk: seats, queues, SLAs and integrations.",
  },
  {
    value: "member",
    label: "Member",
    description: "Works the queues they are assigned to.",
  },
  {
    value: "billing",
    label: "Billing",
    description: "Sees invoices and refunds, not the ticket queues.",
  },
]

// 产品只有中英两种界面语言，值与 language-provider 的 Language 一致
export const getLanguageOptions = (t: TFn): SelectOption[] => [
  { value: "zh", label: t("config.langChinese") },
  { value: "en", label: t("config.langEnglish") },
]

export const getStartWeekOptions = (t: TFn): SelectOption[] => [
  {
    value: "monday",
    label: t("account.profile.weekMonday"),
  },
  {
    value: "sunday",
    label: t("account.profile.weekSunday"),
  },
  {
    value: "saturday",
    label: t("account.profile.weekSaturday"),
  },
]

export const getTimeFormatOptions = (t: TFn): SelectOption[] => [
  {
    value: "24-hour",
    label: t("account.profile.timeFormat24"),
  },
  {
    value: "12-hour",
    label: t("account.profile.timeFormat12"),
  },
]

/** 时区条目是存到后端的值，不翻译；只有分组标题走 labelKey */
export const TIMEZONE_GROUPS = [
  {
    value: "Americas",
    labelKey: "account.profile.tzGroupAmericas",
    items: [
      "(GMT-8) Los Angeles",
      "(GMT-7) Denver",
      "(GMT-6) Chicago",
      "(GMT-5) New York",
      "(GMT-5) Toronto",
    ],
  },
  {
    value: "Europe",
    labelKey: "account.profile.tzGroupEurope",
    items: [
      "(GMT+0) London",
      "(GMT+1) Berlin",
      "(GMT+1) Paris",
      "(GMT+1) Amsterdam",
      "(GMT+2) Athens",
    ],
  },
  {
    value: "Asia Pacific",
    labelKey: "account.profile.tzGroupAsiaPacific",
    items: [
      "(GMT+4) Dubai",
      "(GMT+5) Tashkent",
      "(GMT+8) Shanghai",
      "(GMT+8) Singapore",
      "(GMT+9) Tokyo",
      "(GMT+11) Sydney",
    ],
  },
] as const
