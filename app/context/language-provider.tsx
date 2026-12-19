// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createContext, useContext, useEffect, useState } from "react"
import { createIsomorphicFn } from "@tanstack/react-start"
import { getRequestHeader } from "@tanstack/react-start/server"
import { z } from "zod"

import { getCookie, setCookie } from "@/lib/cookies"
import en from "@/locales/en"
import zh from "@/locales/zh"

export type Language = "zh" | "en"

const DEFAULT_LANGUAGE: Language = "zh"
const LANGUAGE_COOKIE_NAME = "app-language"
const LANGUAGE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365

/**
 * 首次访问时按浏览器语言挑一次。
 *
 * why：此前无条件用 zh，海外客户打开产品第一眼是中文界面 —— 而字典里英文一条
 * 不缺，只是没人去点那个开关。非中文一律给英文：目前只有两种语言，"不是中文
 * 就用英文"比维护一张语言表准确得多。
 */
export function pickLanguage(
  saved: string | undefined,
  browserTags: readonly string[],
): Language {
  if (saved === "en" || saved === "zh") return saved
  if (browserTags.some((t) => t.toLowerCase().startsWith("zh"))) return "zh"
  return browserTags.length > 0 ? "en" : DEFAULT_LANGUAGE
}

/**
 * 语言只在路由 loader 里解析一次，两端各读各的来源，结果必须一致。
 *
 * why 不在 useState 初始化器里现算：服务端没有 document / navigator，会一路走到
 * 默认的 zh，客户端水合时却读到 cookie 里的 en，React 报 hydration mismatch，
 * 整棵树重渲。放进 loader 后服务端从请求头取 cookie，客户端从 document.cookie
 * 取，同一个 cookie 同一个值，水合不会错位。
 */
export const resolveLanguage = createIsomorphicFn()
  .server((): Language => {
    const saved = getRequestHeader("cookie")?.match(
      new RegExp(`(?:^|;\\s*)${LANGUAGE_COOKIE_NAME}=([^;]*)`),
    )?.[1]
    // Accept-Language 是服务端唯一能看到的浏览器语言偏好，形如 "zh-CN,zh;q=0.9"
    const tags = (getRequestHeader("accept-language") ?? "")
      .split(",")
      .map((part) => part.split(";")[0].trim())
      .filter(Boolean)
    return pickLanguage(saved, tags)
  })
  .client((): Language => {
    const nav = typeof navigator === "undefined" ? undefined : navigator
    const tags = nav?.languages?.length
      ? nav.languages
      : nav?.language
        ? [nav.language]
        : []
    return pickLanguage(getCookie(LANGUAGE_COOKIE_NAME), tags)
  })

const dictionaries: Record<Language, Record<string, string>> = { zh, en }

/**
 * 翻译的纯函数实现，导出只为可测。
 *
 * 调用形态：
 *   t('nav.tickets')                  —— 查字典
 *   t('nav.tickets', '工单')           —— 第二参是 key 万一缺失时的兜底文案
 *   t('dashboard.totalTickets', '42') —— 数字开头的实参是占位符 {0} 的值，不是兜底
 */
export function translate(
  language: Language,
  keyOrZh: string,
  args: string[] = [],
): string {
  const dict = dictionaries[language]

  if (dict[keyOrZh] !== undefined) {
    let result = dict[keyOrZh]
    args.forEach((arg, i) => {
      result = result.replace(`{${i}}`, arg)
    })
    return result
  }

  // 单个非数字参数 = 兜底文案（数字开头的当占位符实参，不是兜底）
  if (args.length === 1 && !args[0].match(/^\d/)) return args[0]

  return keyOrZh
}

/**
 * 读当前语言，给 React 之外的模块用（如 fetch 包装里抛出的错误文案）。
 *
 * why 不用 useLanguage()：那些函数不是组件也不是 hook，拿不到 context，但它们
 * 抛出的错误会原样进 toast —— 写死中文就是英文界面弹中文。cookie 是语言的持久化
 * 真源，从它读出来配 translate() 即可。
 */
export function currentLanguage(): Language {
  const saved = getCookie(LANGUAGE_COOKIE_NAME)
  return saved === "en" || saved === "zh" ? saved : DEFAULT_LANGUAGE
}

/**
 * 把 zod 的内置报错切到当前语言。
 *
 * why 需要它：schema 里没显式给 message 的校验走 zod 自己的默认文案，默认是英文，
 * 中文界面上会弹 "Too small: expected string to have >=1 characters"。全局配一次，
 * 以后新写的裸校验自动就是对的语言。
 */
export function applyZodLocale(lang: Language) {
  z.config(lang === "zh" ? z.locales.zhCN() : z.locales.en())
}

/** <html lang> 的取值，与 __root.tsx 服务端首屏的写法一致 */
function htmlLang(lang: Language): string {
  return lang === "zh" ? "zh-CN" : "en"
}

type LanguageContextType = {
  language: Language
  setLanguage: (lang: Language) => void
  t: (keyOrZh: string, ...args: string[]) => string
}

const LanguageContext = createContext<LanguageContextType | null>(null)

export function LanguageProvider({
  initialLanguage,
  children,
}: {
  initialLanguage: Language
  children: React.ReactNode
}) {
  const [language, setLanguage] = useState<Language>(initialLanguage)

  // why 放在 effect 而不是渲染里：cookie 与 zod 全局配置都是副作用，服务端渲染
  // 时既写不了 document.cookie 也不该改进程级的 zod 单例。首次挂载顺带把 cookie
  // 补上 —— 后端的错误文案本地化读的就是这个 cookie，不写会出现「英文界面 +
  // 中文报错」。
  //
  // <html lang> 也在这里跟：服务端首屏按 loader 的语言写对了，但左下角菜单切语言
  // 只改这份 state，不重跑根 loader，不写的话界面换成英文、lang 还停在 zh-CN，
  // 读屏会用中文语音读英文，浏览器也会弹翻译提示。
  useEffect(() => {
    applyZodLocale(language)
    setCookie(LANGUAGE_COOKIE_NAME, language, LANGUAGE_COOKIE_MAX_AGE)
    document.documentElement.lang = htmlLang(language)
  }, [language])

  const t = (keyOrZh: string, ...args: string[]) =>
    translate(language, keyOrZh, args)

  return (
    <LanguageContext value={{ language, setLanguage, t }}>
      {children}
    </LanguageContext>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useLanguage() {
  const context = useContext(LanguageContext)
  if (!context) {
    throw new Error("useLanguage must be used within a LanguageProvider")
  }
  return context
}
