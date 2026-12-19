// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { MiddlewareHandler } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { containsNul, NUL_BYTE_MESSAGE } from '../lib/nul-bytes'

/**
 * 拒绝带 NUL 的请求：查询串（含重复键）、路径（含路径参数）、JSON 请求体任意深度的字符串。
 *
 * why 在入口统一拦：列表的 search=%00 一路传到 Prisma 才被 Postgres 以 22021 拒掉，
 * /tickets、/alerts、/audit-logs、/assets 全是 500，逐个路由加校验会漏。
 *
 * 读 body 用 c.req.text()：Hono 按 text 缓存请求体，路由里后续的 c.req.json() / c.req.text()
 * 读的是同一份缓存，不会二次消费流。只在文本里出现 NUL 的痕迹（JSON 转义 \u0000 或原始 NUL）
 * 时才解析校验，正常请求只多一次子串扫描。JSON 解析失败不在这里报，交给路由自己的错误处理。
 *
 * skip：告警入站（/api/alerts/webhook/*）不走这里 —— 外部报文里的 NUL 在路由里剥掉后继续入库，
 * 拒成 400 会让 SIEM 丢告警（见 routes/alerts.ts）。
 */
export function rejectNulBytes(opts: { skip?: (path: string) => boolean } = {}): MiddlewareHandler {
  return async (c, next) => {
    if (opts.skip?.(c.req.path)) return next()

    const url = new URL(c.req.url)
    if (pathHasNul(url.pathname) || c.req.path.includes('\u0000')) throw new HTTPException(400, { message: NUL_BYTE_MESSAGE })
    for (const [k, v] of url.searchParams) {
      if (k.includes('\u0000') || v.includes('\u0000')) throw new HTTPException(400, { message: NUL_BYTE_MESSAGE })
    }

    const method = c.req.method
    if (method !== 'GET' && method !== 'HEAD' && /\bjson\b/i.test(c.req.header('content-type') ?? '')) {
      const text = await c.req.text()
      if (text.includes('\\u0000') || text.includes('\u0000')) {
        if (text.includes('\u0000')) throw new HTTPException(400, { message: NUL_BYTE_MESSAGE })
        let parsed: unknown
        try {
          parsed = JSON.parse(text)
        } catch {
          return next()
        }
        if (containsNul(parsed)) throw new HTTPException(400, { message: NUL_BYTE_MESSAGE })
      }
    }
    return next()
  }
}

function pathHasNul(pathname: string): boolean {
  if (!/%00/.test(pathname)) return false
  // 每段单独解码：%2F 这类在整体 decodeURI 时不解，按段解才和路径参数看到的值一致
  return pathname.split('/').some((seg) => {
    try {
      return decodeURIComponent(seg).includes('\u0000')
    } catch {
      return false
    }
  })
}
