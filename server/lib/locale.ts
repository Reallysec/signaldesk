// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { Context } from 'hono'

/**
 * 请求语言判定 —— 后端错误文案本地化的入口。
 *
 * why 后端要管这个：面向客户的错误文案有 100 多条散在路由里（`工单不存在`、
 * `权限不足`…），它们经 HTTPException → errorHandler → 前端 toast 原样显示。
 * 界面字典（src/locales）翻得再全，一操作失败照样蹦中文。海外客户看到的就是
 * 一个「英文外壳 + 中文报错」的产品。
 *
 * why 用 cookie 而不是搞一套错误码协议：前端的语言开关本来就写在
 * `app-language` cookie 里（src/context/language-provider.tsx），浏览器每个
 * 请求都会带上。后端读它就够了 —— 不用改 186 处抛错点，也不用让前端逐个
 * 调用点去查表。翻译集中在 lib/messages.ts 一处。
 *
 * 顺序：cookie（用户显式选的）→ Accept-Language（浏览器/客户端偏好）→ 默认。
 * 默认保持 zh：没有任何语言信号的调用方（API Key 集成、webhook）行为不变。
 */
export type Lang = 'zh' | 'en'

const COOKIE_NAME = 'app-language'

/** 只认这两个值；其余一律当没设置。 */
function normalize(v: string | undefined | null): Lang | null {
  if (!v) return null
  const lower = v.toLowerCase()
  if (lower === 'en' || lower.startsWith('en-')) return 'en'
  if (lower === 'zh' || lower.startsWith('zh-')) return 'zh'
  return null
}

/** 从 Cookie 头里取一个值。hono 的 getCookie 要额外 import，这里就一行。 */
function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim())
  }
  return null
}

/**
 * Accept-Language 取权重最高的那个可识别标签。
 * 不做完整的 RFC 4647 匹配 —— 只有两种语言，按 q 排序取第一个能认出来的就够了。
 */
function fromAcceptLanguage(header: string | undefined): Lang | null {
  if (!header) return null
  const parsed = header
    .split(',')
    .map((part) => {
      const [tag, ...params] = part.trim().split(';')
      const q = params.find((p) => p.trim().startsWith('q='))
      const weight = q ? parseFloat(q.split('=')[1]) : 1
      return { tag: tag.trim(), q: Number.isFinite(weight) ? weight : 0 }
    })
    .sort((a, b) => b.q - a.q)
  for (const { tag } of parsed) {
    const lang = normalize(tag)
    if (lang) return lang
  }
  return null
}

/**
 * 没有请求上下文时的语言（后台 worker、定时任务、AI 提示词的默认值）。
 *
 * `DEFAULT_LOCALE=en` 让整个实例默认说英文 —— 海外部署要的就是这一个开关。
 * 默认 zh：不设时行为与此前完全一致。
 */
export function serverLang(): Lang {
  return normalize(process.env.DEFAULT_LOCALE) ?? 'zh'
}

/**
 * 按实例语言二选一。写进数据库给人看的文案（工单时间线等）用它：落库后所有人看到同一份，
 * 不能跟着某个请求的界面语言走。
 */
export function tr(zh: string, en: string): string {
  return serverLang() === 'zh' ? zh : en
}

/**
 * 实例默认时区。用于没有租户上下文的展示场景（邮件里的截止时间）。
 *
 * 此前邮件模板写死 `Asia/Shanghai` —— 海外客户收到的 SLA 截止时间差 8 小时，
 * 而那封邮件的全部价值就是这个时间点。
 *
 * 有租户上下文的地方（SLA 业务日历、工作时间、报表调度）仍走各自配置里的
 * timezone 字段，不受这里影响。
 */
export function serverTimezone(): string {
  return process.env.DEFAULT_TIMEZONE?.trim() || 'Asia/Shanghai'
}

export function resolveLang(c: Context): Lang {
  return (
    normalize(readCookie(c.req.header('cookie'), COOKIE_NAME)) ??
    fromAcceptLanguage(c.req.header('accept-language')) ??
    serverLang()
  )
}

/** 单测用：不经 Context 直接判定。 */
export const _internals = { normalize, readCookie, fromAcceptLanguage }
