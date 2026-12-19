// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 全站唯一的 API 出口。
 *
 * 旧前端在入口 monkey-patch 了 window.fetch 来补 CSRF 头（src/lib/csrf-fetch.ts），
 * 那是因为当时代码里散着十几处裸 fetch，逐个补头是打地鼠。新基座从一开始就只留这
 * 一个出口，补头在函数里做，既不用碰 window，SSR 下也天然安全。
 *
 * 这里同时解决 SSR 的两个硬问题：请求地址与 Cookie。
 */
import { createIsomorphicFn } from "@tanstack/react-start"
import {
  getRequest,
  getRequestHeader,
  setResponseHeader,
} from "@tanstack/react-start/server"
import { currentLanguage, translate } from "@/context/language-provider"

/**
 * 浏览器里用相对路径，同源直接打到 Vite dev server 的 /api 代理或生产同进程路由。
 * 服务端渲染跑在 Node 里，'/api/auth/me' 不是合法 URL，必须给绝对地址；开发期
 * Hono 另起一个端口，所以留成环境变量，跟 vite.config.ts 的 API_PROXY_TARGET 同源。
 */
const apiBase = createIsomorphicFn()
  .client(() => "")
  .server(() => {
    // vite/client 的 process.env 类型只声明了 NODE_ENV，这两个变量是运行时由
    // 部署环境给的，取一次宽类型比给每个变量补声明省事
    const env = process.env as Record<string, string | undefined>
    return (
      env.API_INTERNAL_URL || env.API_PROXY_TARGET || "http://localhost:3000"
    )
  })

/**
 * 会话是 httpOnly Cookie，浏览器请求会自动带上，服务端渲染不会：SSR 的那次 fetch
 * 是 Node 发出的新请求，跟用户浏览器没有关系。不把进来的 Cookie 原样转发，SSR 阶段
 * 拉 /api/auth/me 必然 401，页面先渲染成未登录再被客户端纠正，用户看到一次闪烁。
 */
/**
 * SSR 期间刷新过会话的请求，记下刷新后的 Cookie 串：同一次页面请求里 /_app 的
 * loader 与子路由 loader 会各自 apiFetch，不记的话每个 loader 都拿着进来的旧
 * Cookie 再 401 一次、再刷新一次。以 Request 对象为键，请求结束自然回收。
 */
const refreshedCookieByRequest = new WeakMap<Request, string>()

const forwardedCookie = createIsomorphicFn()
  .client((): string | undefined => undefined)
  .server((): string | undefined => {
    const req = getRequest()
    return refreshedCookieByRequest.get(req) ?? getRequestHeader("cookie")
  })

const isBrowser = typeof document !== "undefined"

let refreshing = false
let refreshPromise: Promise<boolean> | null = null

async function refreshSession(): Promise<boolean> {
  try {
    const res = await fetch("/api/auth/refresh", {
      method: "POST",
      credentials: "include",
      headers: { "X-Requested-With": "XMLHttpRequest" },
    })
    return res.ok
  } catch {
    return false
  }
}

/** 把 Set-Cookie 里的 name=value 覆盖进原 Cookie 串，得到重试时该带的 Cookie */
function mergeCookie(cookie: string, setCookies: string[]): string {
  const jar = new Map<string, string>()
  for (const pair of cookie.split(";")) {
    const [name, ...rest] = pair.trim().split("=")
    if (name) jar.set(name, rest.join("="))
  }
  for (const sc of setCookies) {
    const [name, ...rest] = sc.split(";")[0].trim().split("=")
    if (name) jar.set(name, rest.join("="))
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join("; ")
}

/**
 * 服务端渲染那趟 401 的刷新。浏览器不在场，Cookie 罐子得自己管：拿进来的
 * refresh_token 打 /api/auth/refresh，Set-Cookie 一边合进本次请求后续 fetch 的
 * Cookie，一边用 setResponseHeader 透传给浏览器，这样整页加载也能续期，用户闲置
 * 15 分钟后 F5 不再被踢回登录页。
 */
const refreshSessionOnServer = createIsomorphicFn()
  .client(async (): Promise<boolean> => false)
  .server(async (): Promise<boolean> => {
    const req = getRequest()
    const cookie = forwardedCookie()
    if (!cookie || !/(^|;\s*)refresh_token=/.test(cookie)) return false
    try {
      const res = await fetch(apiBase() + "/api/auth/refresh", {
        method: "POST",
        headers: { "X-Requested-With": "XMLHttpRequest", cookie },
      })
      if (!res.ok) return false
      const setCookies = res.headers.getSetCookie()
      if (setCookies.length === 0) return false
      refreshedCookieByRequest.set(req, mergeCookie(cookie, setCookies))
      setResponseHeader("set-cookie", setCookies)
      return true
    } catch {
      return false
    }
  })

function buildInit(init: RequestInit | undefined): RequestInit {
  const headers = new Headers(init?.headers)
  // 后端 CSRF 中间件要求状态变更请求带 application/json 或 X-Requested-With
  // （server/middleware/csrf.ts），无 body 的 POST 和 DELETE 两个头都没有会被静默 403
  if (!headers.has("X-Requested-With")) {
    headers.set("X-Requested-With", "XMLHttpRequest")
  }
  const cookie = forwardedCookie()
  if (cookie && !headers.has("cookie")) headers.set("cookie", cookie)

  return { credentials: "include", ...init, headers }
}

/**
 * 带自动刷新的 API 请求。401 时打一次 /api/auth/refresh 再重试，仅一次。
 *
 * 并发的 401 只触发一次刷新，且必须先把 promise 抓进局部变量再 await：旧实现在
 * finally 里把 refreshPromise 置回 null，后到的请求读到 null，`await null` 得到
 * null 被判成刷新失败，于是刷新明明成功了它还是把 401 抛回去，用户被无谓踢下线。
 */
export async function apiFetch(
  path: string,
  init?: RequestInit
): Promise<Response> {
  const res = await fetchWithRefresh(path, init)
  if (res.status === 402) void announceUpgrade(res, init?.method)
  return withFieldErrors(res)
}

/** 付费门禁的 402：广播给全站唯一的升级弹窗（features/shared/upgrade-dialog.tsx） */
export const UPGRADE_EVENT = "signaldesk:upgrade-needed"

export interface UpgradeDetail {
  /** 后端错误码：feature_not_licensed */
  code?: string
  /** server/services/license.ts FEATURES 的键 */
  feature?: string
}

/**
 * 只有写操作弹框：付费页的 loader 读列表也会拿到 402（已吞成 forbidden 交给锁定页），
 * 打开页面就弹窗等于每次导航都挨一巴掌。读 clone，原响应留给调用方照常处理。
 */
async function announceUpgrade(res: Response, method = "GET"): Promise<void> {
  if (!isBrowser || method.toUpperCase() === "GET") return
  const body = await res.clone().json().catch(() => null)
  const detail: UpgradeDetail = {
    code: body?.error?.code,
    feature: body?.error?.feature,
  }
  window.dispatchEvent(new CustomEvent<UpgradeDetail>(UPGRADE_EVENT, { detail }))
}

/**
 * Zod 校验失败的响应 message 固定是「请求参数验证失败」，字段级原因在 error.details
 * 里（后端仅非生产环境返回）。写请求的帮手散在 20 多个 features/*\/api.ts 里各自
 * 抛 error.message，逐个改是打地鼠；在这个唯一出口把 details 拼进 message，所有表单
 * 的 toast 就都能看到是哪个字段错了。生产下没有 details，至少提示去检查字段格式。
 */
async function withFieldErrors(res: Response): Promise<Response> {
  if (res.status !== 400) return res
  const text = await res.text()
  const init = { status: res.status, statusText: res.statusText, headers: res.headers }
  let parsed: any
  try {
    parsed = JSON.parse(text)
  } catch {
    return new Response(text, init)
  }
  if (parsed?.error?.code !== "VALIDATION_ERROR") return new Response(text, init)

  const details = parsed.error.details as { field: string; message: string }[] | undefined
  parsed.error.message = details?.length
    ? details.map((d) => (d.field ? `${d.field}: ${d.message}` : d.message)).join("\n")
    : translate(currentLanguage(), "common.checkFormFields")
  return new Response(JSON.stringify(parsed), init)
}

async function fetchWithRefresh(
  path: string,
  init?: RequestInit
): Promise<Response> {
  const url = apiBase() + path
  const res = await fetch(url, buildInit(init))

  if (res.status !== 401) return res

  if (!isBrowser) {
    // 同一次 SSR 请求里并发的 401 各自刷新一次即可：refresh 只是轮转签发，旧
    // refresh_token 不作废，多刷几次无害，不值得再搭一套按请求去重的 promise
    if (!(await refreshSessionOnServer())) return res
    return fetch(url, buildInit(init))
  }

  if (!refreshing) {
    refreshing = true
    refreshPromise = refreshSession().finally(() => {
      refreshing = false
    })
  }
  const pending = refreshPromise
  const refreshed = pending ? await pending : false
  // 不清空 refreshPromise：refreshing 落回 false 后，下一次 401 会新建一个覆盖它，
  // 留着旧值无害，清空反而制造上面那种竞态。

  if (!refreshed) return res
  return fetch(url, buildInit(init))
}

/** 解析 JSON 响应体，后端统一包了一层 { data }，失败时给出可读的错误 */
export async function apiJson<T>(
  path: string,
  init?: RequestInit
): Promise<{ ok: boolean; status: number; data: T | null; raw: any }> {
  const res = await apiFetch(path, init)
  const text = await res.text()
  if (!text) return { ok: res.ok, status: res.status, data: null, raw: null }

  let parsed: any
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, status: res.status, data: null, raw: null }
  }
  return {
    ok: res.ok,
    status: res.status,
    data: (parsed?.data ?? null) as T | null,
    raw: parsed,
  }
}
