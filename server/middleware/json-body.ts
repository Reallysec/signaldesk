// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { MiddlewareHandler } from 'hono'
import { HTTPException } from 'hono/http-exception'

/**
 * 请求体不是合法 JSON 时回 400，而不是 500。
 *
 * why 包住 c.req.json 而不是在 onError 里认 SyntaxError：路由里 `schema.parse(await c.req.json())`
 * 遇到坏 JSON 抛的是原生 SyntaxError，onError 分不清它来自请求体还是服务端自己 JSON.parse 了
 * 一份坏数据（库里的配置、外部服务的响应）—— 后者是真正的服务端错误，必须还是 500。
 * 只有经 c.req.json() 解析失败的才是「客户端发错了」。
 * 也不在入口预先校验 JSON：不少 POST 带着 JSON 的 Content-Type 却是空 body，路由根本不读它。
 */
export function jsonBodyErrors(): MiddlewareHandler {
  return async (c, next) => {
    const req = c.req
    const parse = req.json.bind(req)
    req.json = (async () => {
      try {
        return await parse()
      } catch (err) {
        if (err instanceof SyntaxError) throw new HTTPException(400, { message: '请求体不是合法的 JSON' })
        throw err
      }
    }) as typeof req.json
    return next()
  }
}
