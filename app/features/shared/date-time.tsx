// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 全站唯一的时间格式化出口。
 *
 * why 不用 `date.toLocaleString()` 裸调：SSR 那一趟跑在 Node 里，locale 是
 * 容器的（通常 en-US），浏览器是用户的（比如 en-GB），同一个时间两边字符串不同，
 * React 水合直接报 mismatch，整棵表格树在客户端重渲染一遍。时区同理，生产里
 * SSR 容器和用户不在一个时区。
 *
 * 所以两个变量都钉死：locale 跟界面语言绑定（zh -> zh-CN，en -> en-US），时区用
 * 后端排班与 SLA 已经在用的那个 DEFAULT_TIMEZONE（server/lib/locale.ts），前端跟
 * 它一致反而更对：SLA 说 18:00 到期，界面就该显示 18:00。服务端和客户端算出来
 * 的字符串逐字相同，水合就不会错位。
 *
 * 后端字段一律当不可信输入：null、空串、非法日期都可能进来，NaN 会被渲染成
 * "Invalid Date" 铺满整列，这里统一回 `none`。
 */

import { createContext, useContext } from "react"

import { useLanguage, type Language } from "@/context/language-provider"

/** 与 server/services/tenant-settings.ts 的 DATE_FORMATS 一致 */
export type DateFormat = "auto" | "ymd" | "dmy" | "mdy"

/**
 * 时间戳怎么排年月日（设置 → 通用 → 日期显示格式）。auto = 跟界面语言，即此前的行为。
 * 由 /_app 布局从 /me 的 tenantSettings 提供；登录页等布局外的地方拿到 auto。
 */
export const DateFormatContext = createContext<DateFormat>("auto")

export interface DateLocale {
  language: Language
  dateFormat: DateFormat
}

/** 传给 formatDate / formatDateTime 的第二参：语言 + 租户日期格式 */
export function useDateLocale(): DateLocale {
  const { language } = useLanguage()
  const dateFormat = useContext(DateFormatContext)
  return { language, dateFormat }
}

type LocaleArg = Language | DateLocale

function split(arg: LocaleArg): DateLocale {
  return typeof arg === "string" ? { language: arg, dateFormat: "auto" } : arg
}

/**
 * 非 auto 时不能靠 toLocaleString 的 locale 决定顺序，自己拼：
 * 取显示时区下的各部分，按设置排年月日，分隔符统一用 /。
 */
function parts(date: Date): { y: string; m: string; d: string; hm: string } {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone: DISPLAY_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date)
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? ""
  // en-US 的 hour 在 hour12:false 下可能给 "24"，归零
  const hour = get("hour") === "24" ? "00" : get("hour")
  return { y: get("year"), m: get("month"), d: get("day"), hm: `${hour}:${get("minute")}` }
}

function orderDate(fmt: Exclude<DateFormat, "auto">, { y, m, d }: { y: string; m: string; d: string }): string {
  if (fmt === "ymd") return `${y}/${m}/${d}`
  if (fmt === "dmy") return `${d}/${m}/${y}`
  return `${m}/${d}/${y}`
}

function isTimezone(tz: string | undefined): tz is string {
  if (!tz) return false
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/**
 * 实例时区，与 server/lib/locale.ts 的 serverTimezone() 同一个来源（DEFAULT_TIMEZONE）。
 *
 * why 不在构建时定：镜像是同一份，时区是每个部署自己的。服务端直接读环境变量，
 * 由 __root.tsx 写到 <html data-timezone>；浏览器从那里读，两边一致，水合不会错位。
 * 填错的时区名回落默认值，不让整个界面因为 RangeError 打不开。
 */
export function resolveDisplayTimezone(): string {
  const configured =
    typeof document === "undefined"
      ? (process.env as Record<string, string | undefined>).DEFAULT_TIMEZONE?.trim()
      : document.documentElement.dataset.timezone
  return isTimezone(configured) ? configured : "Asia/Shanghai"
}

export const DISPLAY_TIMEZONE: string = resolveDisplayTimezone()

const LOCALE: Record<Language, string> = { zh: "zh-CN", en: "en-US" }

function parse(value: string | number | Date | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** 2026-09-11 18:52 那一档：年月日时分 */
export function formatDateTime(
  value: string | number | Date | null | undefined,
  locale: LocaleArg,
  none = "-"
): string {
  const date = parse(value)
  if (!date) return none
  const { language, dateFormat } = split(locale)
  if (dateFormat !== "auto") {
    const p = parts(date)
    return `${orderDate(dateFormat, p)} ${p.hm}`
  }
  return date.toLocaleString(LOCALE[language], {
    timeZone: DISPLAY_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
}

/** 只有日期 */
export function formatDate(
  value: string | number | Date | null | undefined,
  locale: LocaleArg,
  none = "-"
): string {
  const date = parse(value)
  if (!date) return none
  const { language, dateFormat } = split(locale)
  if (dateFormat !== "auto") return orderDate(dateFormat, parts(date))
  return date.toLocaleDateString(LOCALE[language], {
    timeZone: DISPLAY_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
}

/** 图表横轴那种「9/11」短日期 */
export function formatShortDate(
  value: string | number | Date | null | undefined,
  language: Language,
  none = "-"
): string {
  const date = parse(value)
  if (!date) return none
  return date.toLocaleDateString(LOCALE[language], {
    timeZone: DISPLAY_TIMEZONE,
    month: "numeric",
    day: "numeric",
  })
}

/**
 * ISO <-> `<input type="datetime-local">` / `<input type="date">` 值。输入框显示的是
 * 「显示时区」的墙钟时间（DISPLAY_TIMEZONE），不是浏览器本地时区：否则西半球浏览器
 * 选的「9 月 30 日到期」在列表里显示成 10 月 1 日，回填再保存又往后漂一天。
 */
export function toLocalInput(iso: string | null | undefined): string {
  const date = parse(iso)
  if (!date) return ""
  // sv-SE 的格式恰好是 "YYYY-MM-DD HH:mm"，换个 T 就是 datetime-local 的值
  return date
    .toLocaleString("sv-SE", {
      timeZone: DISPLAY_TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
    .replace(" ", "T")
}

/** `<input type="date">` 的值：显示时区下的那一天 */
export function toDateInput(iso: string | null | undefined): string {
  return toLocalInput(iso).slice(0, 10)
}

/**
 * 把显示时区的墙钟时间还原成 ISO：先当 UTC 解析，再减去该时区在那一刻的偏移。
 * 接受 "YYYY-MM-DD"、"YYYY-MM-DDTHH:mm" 或带秒的完整值。
 */
export function fromLocalInput(value: string): string {
  const full =
    value.length === 10 ? `${value}T00:00:00` : value.length === 16 ? `${value}:00` : value
  const asUtc = new Date(`${full}Z`)
  const inZone = new Date(asUtc.toLocaleString("en-US", { timeZone: DISPLAY_TIMEZONE })).getTime()
  const inUtc = new Date(asUtc.toLocaleString("en-US", { timeZone: "UTC" })).getTime()
  return new Date(asUtc.getTime() - (inZone - inUtc)).toISOString()
}

/** 表格单元格用：列工厂不是组件拿不到 language，包一层让它自己读 */
export function DateTimeText({
  value,
  none = "-",
  className,
}: {
  value: string | number | Date | null | undefined
  none?: string
  className?: string
}) {
  const dateLocale = useDateLocale()
  return <span className={className}>{formatDateTime(value, dateLocale, none)}</span>
}
