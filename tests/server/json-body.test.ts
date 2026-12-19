// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from 'vitest'

/** 请求体不是合法 JSON → 400；服务端自己 JSON.parse 坏数据的 SyntaxError 仍是 500 */
vi.mock('../../server/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }))

const { Hono } = await import('hono')
const { z } = await import('zod')
const { jsonBodyErrors } = await import('../../server/middleware/json-body')
const { errorHandler } = await import('../../server/middleware/error-handler')

const sub = new Hono()
sub.post('/items', async (c) => c.json({ ok: true, body: z.object({ name: z.string() }).parse(await c.req.json()) }))
sub.post('/lenient', async (c) => c.json({ ok: true, body: await c.req.json().catch(() => ({})) }))
sub.post('/server-parse', () => {
  // 服务端解析自己的坏数据（配置、外部响应）：真正的服务端错误
  JSON.parse('{oops')
  return new Response('unreachable')
})

const app = new Hono().basePath('/api')
app.use('*', jsonBodyErrors())
app.onError(errorHandler)
app.route('/', sub)

const post = (path: string, body: string, headers: Record<string, string> = {}) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body })

describe('jsonBodyErrors', () => {
  it('坏 JSON：400 + 中文文案，英文请求给英文；挂在子路由上的处理函数同样生效', async () => {
    const res = await post('/api/items', '{"name":')
    expect(res.status).toBe(400)
    expect(((await res.json()) as any).error.message).toBe('请求体不是合法的 JSON')
    const en = await post('/api/items', 'not json', { 'accept-language': 'en' })
    expect(en.status).toBe(400)
    expect(((await en.json()) as any).error.message).toBe('Request body is not valid JSON')
  })

  it('合法 JSON 照常解析；校验失败仍走 Zod 的 400', async () => {
    const ok = await post('/api/items', '{"name":"a"}')
    expect(ok.status).toBe(200)
    expect(((await ok.json()) as any).body).toEqual({ name: 'a' })
    expect((await post('/api/items', '{"name":1}')).status).toBe(400)
  })

  it('路由自己 .catch 兜底的写法不受影响', async () => {
    const res = await post('/api/lenient', '')
    expect(res.status).toBe(200)
    expect(((await res.json()) as any).body).toEqual({})
  })

  it('服务端自己的 SyntaxError 不误判，仍是 500', async () => {
    expect((await post('/api/server-parse', '{}')).status).toBe(500)
  })
})
