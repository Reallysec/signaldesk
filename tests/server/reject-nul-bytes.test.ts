// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'

/**
 * D7：查询串 / 路径 / JSON 请求体里的 NUL 一律 400（中英文案），不再让 Postgres 22021 变成 500；
 * 漏到数据库的 22021 / 22P05 由错误处理兜底成 400；告警入站路径不拦（在路由里剥掉后入库）。
 */
const warn = vi.hoisted(() => vi.fn())
const error = vi.hoisted(() => vi.fn())
vi.mock('../../server/lib/logger', () => ({ logger: { warn, error, info: vi.fn(), debug: vi.fn() } }))

const { Hono } = await import('hono')
const { Prisma } = await import('@prisma/client')
const { rejectNulBytes } = await import('../../server/middleware/reject-nul-bytes')
const { errorHandler } = await import('../../server/middleware/error-handler')
const { containsNul, stripNul, isNulByteDbError } = await import('../../server/lib/nul-bytes')

const NUL = String.fromCharCode(0)

const seen: any[] = []
const app = new Hono().basePath('/api')
app.use('*', rejectNulBytes({ skip: (p) => p.startsWith('/api/alerts/webhook/') }))
app.onError(errorHandler)
app.get('/tickets', (c) => c.json({ ok: true, search: c.req.query('search') ?? null }))
app.get('/assets/:id', (c) => c.json({ ok: true, id: c.req.param('id') }))
app.post('/tickets', async (c) => {
  const body = await c.req.json()
  seen.push(body)
  return c.json({ ok: true })
})
app.post('/alerts/webhook/:provider', async (c) => c.json({ ok: true, raw: await c.req.text() }))
app.get('/db-fallback', () => {
  // 与真实 Prisma 抛出的形状一致（见下方真库用例）
  throw new Prisma.PrismaClientUnknownRequestError(
    'Invalid `prisma.ticket.findMany()` invocation: Error occurred during query execution: ConnectorError(ConnectorError { user_facing_error: None, kind: QueryError(PostgresError { code: "22021", message: "invalid byte sequence for encoding \\"UTF8\\": 0x00" }) })',
    { clientVersion: 'test' }
  )
})
app.get('/boom', () => {
  throw new Error('别的错误')
})

const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers })
const postJson = (path: string, body: string) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body })

beforeEach(() => {
  seen.length = 0
  warn.mockClear()
  error.mockClear()
})

describe('入口拦截', () => {
  it('查询串 search=%00：400，中文文案；英文请求给英文', async () => {
    const res = await get('/api/tickets?search=%00')
    expect(res.status).toBe(400)
    expect(((await res.json()) as any).error.message).toBe('请求包含非法的空字符（NUL）')
    const en = await get('/api/tickets?search=a%00b', { 'accept-language': 'en-US' })
    expect(en.status).toBe(400)
    expect(((await en.json()) as any).error.message).toBe('The request contains an invalid NUL character')
  })

  it('重复键里只有一个带 NUL、键名带 NUL：同样 400', async () => {
    expect((await get('/api/tickets?status=NEW&status=%00')).status).toBe(400)
    expect((await get('/api/tickets?se%00arch=x')).status).toBe(400)
  })

  it('路径参数带 NUL：400', async () => {
    expect((await get('/api/assets/a%00b')).status).toBe(400)
  })

  it('JSON 请求体任意深度的字符串值 / 对象键带 NUL：400，路由不执行', async () => {
    expect((await postJson('/api/tickets', JSON.stringify({ a: { b: [1, { c: `x${NUL}` }] } }))).status).toBe(400)
    expect((await postJson('/api/tickets', JSON.stringify({ [`k${NUL}`]: 1 }))).status).toBe(400)
    expect(seen).toHaveLength(0)
  })

  it('正常请求放行，路由照常 c.req.json()（中间件读过 body 不影响路由）；转义的反斜杠不是 NUL', async () => {
    expect((await get('/api/tickets?search=%25000')).status).toBe(200)
    expect((await postJson('/api/tickets', JSON.stringify({ title: 'ok', note: '\\u0000 是字面量' }))).status).toBe(200)
    expect(seen).toEqual([{ title: 'ok', note: '\\u0000 是字面量' }])
  })

  it('不合法的 JSON 不在这里报，交给路由自己的错误处理', async () => {
    const res = await postJson('/api/tickets', '{"a":"\\u0000"')
    expect(res.status).not.toBe(200)
    expect(seen).toHaveLength(0)
  })

  it('告警入站路径不拦，原文原样交给路由（路由里剥 NUL 后入库）', async () => {
    const body = JSON.stringify({ title: `a${NUL}b` })
    const res = await postJson('/api/alerts/webhook/zabbix', body)
    expect(res.status).toBe(200)
    expect(((await res.json()) as any).raw).toBe(body)
  })

  it('只记一行 warn，不走 error（不打堆栈）', async () => {
    await get('/api/tickets?search=%00')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(error).not.toHaveBeenCalled()
  })
})

describe('错误处理兜底', () => {
  it('Prisma 的 22021 映射成 400 + warn，文案中性（分不清来自请求还是外部数据）；其它未知错误仍是 500', async () => {
    const res = await get('/api/db-fallback')
    expect(res.status).toBe(400)
    expect(((await res.json()) as any).error.message).toBe('请求或数据包含非法的空字符（NUL）')
    expect(error).not.toHaveBeenCalled()
    expect((await get('/api/boom')).status).toBe(500)
  })
})

describe('nul-bytes 工具', () => {
  it('containsNul / stripNul：任意深度、对象键，不含时返回原引用', () => {
    const clean = { a: ['x', { b: 1 }] }
    expect(containsNul(clean)).toBe(false)
    expect(stripNul(clean)).toBe(clean)
    const dirty = { [`k${NUL}`]: [`v${NUL}1`, { n: 2, s: `${NUL}` }] }
    expect(containsNul(dirty)).toBe(true)
    expect(stripNul(dirty)).toEqual({ k: ['v1', { n: 2, s: '' }] })
    // 很深的嵌套也不爆栈
    let deep: any = `x${NUL}`
    for (let i = 0; i < 20_000; i++) deep = [deep]
    expect(containsNul(deep)).toBe(true)
  })

  it('20 万元素的数组、1 万层嵌套里带 NUL：检测与剥除都不爆栈，键值都剥，类实例保留', () => {
    const wide = Array.from({ length: 200_000 }, (_, i) => (i === 199_999 ? `last${NUL}` : 'x'))
    expect(containsNul(wide)).toBe(true)
    const wideOut = stripNul(wide)
    expect(wideOut).toHaveLength(200_000)
    expect(wideOut[199_999]).toBe('last')

    const when = new Date('2026-10-01T00:00:00Z')
    let deep: any = { [`k${NUL}`]: `v${NUL}`, when }
    for (let i = 0; i < 10_000; i++) deep = { [`n${NUL}`]: deep }
    expect(containsNul(deep)).toBe(true)
    let cur: any = stripNul(deep)
    for (let i = 0; i < 10_000; i++) cur = cur.n
    expect(cur).toEqual({ k: 'v', when })
    expect(cur.when).toBe(when)
  })

  it('报文里的 "__proto__" 键：剥 NUL 后仍是自有属性，不改原型', () => {
    const parsed = JSON.parse('{"__proto__":{"polluted":"x\\u0000"},"a":"b\\u0000"}')
    const out: any = stripNul(parsed)
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect(Object.prototype.hasOwnProperty.call(out, '__proto__')).toBe(true)
    expect(Object.getOwnPropertyDescriptor(out, '__proto__')!.value).toEqual({ polluted: 'x' })
    expect(out.polluted).toBeUndefined()
    expect(out.a).toBe('b')
    expect(({} as any).polluted).toBeUndefined()
  })

  it('isNulByteDbError：认 P2010 meta.code 与未知错误消息里的 22021 / 22P05，不认别的', () => {
    const known = new Prisma.PrismaClientKnownRequestError('Raw query failed. Code: `22021`', {
      code: 'P2010',
      clientVersion: 'x',
      meta: { code: '22021' },
    })
    expect(isNulByteDbError(known)).toBe(true)
    expect(isNulByteDbError(new Prisma.PrismaClientUnknownRequestError('PostgresError { code: "22P05" }', { clientVersion: 'x' }))).toBe(true)
    expect(isNulByteDbError(new Prisma.PrismaClientUnknownRequestError('PostgresError { code: "23505" }', { clientVersion: 'x' }))).toBe(false)
    expect(isNulByteDbError(new Error('code: "22021"'))).toBe(false)
  })
})

// ============================ 真库：确认兜底认得出真实的 Prisma 错误 ============================

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

describe.skipIf(!hasDb)('真库', () => {
  let prisma: any
  afterAll(async () => {
    await prisma?.$disconnect()
  })

  it('带 NUL 的查询与写入（text / jsonb）抛出的错误都被识别', async () => {
    process.env.DATABASE_URL = DB_URL
    ;({ prisma } = await import('../../server/lib/prisma'))
    const errs: unknown[] = []
    for (const run of [
      () => prisma.ticket.findMany({ where: { title: { contains: `a${NUL}b`, mode: 'insensitive' } }, take: 1 }),
      () => prisma.tenant.create({ data: { name: `x${NUL}y` } }),
      () => prisma.tenant.create({ data: { name: 'nul-json', settings: { k: `v${NUL}` } } }),
    ]) {
      try {
        await run()
        errs.push(null)
      } catch (e) {
        errs.push(e)
      }
    }
    expect(errs.map((e) => isNulByteDbError(e))).toEqual([true, true, true])
  })
})
