// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 出站连接在建立时再校验一次实际地址（DNS rebinding）：
 * 主机名在前两层校验时指向公网、真正连接时改解析到内网，也必须连不上。
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

delete process.env.OUTBOUND_ALLOW_INSECURE
delete process.env.OUTBOUND_ALLOW_PRIVATE_SMTP

const dns = vi.hoisted(() => ({ address: '127.0.0.1' }))
vi.mock('node:dns', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:dns')>()
  return {
    ...real,
    lookup: (_h: string, _o: unknown, cb: (e: null, a: unknown) => void) => cb(null, [{ address: dns.address, family: 4 }]),
  }
})

const { mailLookup, outboundPost, publicLookup, serviceLookup, smtpGetSocket } = await import('../../server/lib/outbound-url')
const { testMailboxConnection } = await import('../../server/services/inbound-mail')

let server: Server
let port = 0
let hits = 0
let headers: Record<string, unknown> = {}
beforeAll(async () => {
  server = createServer((req, res) => {
    hits++
    headers = req.headers
    if (req.url === '/redirect') return res.writeHead(302, { Location: '/' }).end()
    if (req.url === '/slow') return
    res.end('{"ok":true}')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  port = (server.address() as AddressInfo).port
})
afterAll(() => {
  server.closeAllConnections()
  server.close()
})

const init = (ms = 3000) => ({ headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(ms) })
const resolve = (fn: typeof publicLookup) =>
  new Promise((ok) => fn('host.example.com', { all: true }, (err, addrs) => ok(err ? 'blocked' : addrs)))

describe('建连接时校验实际地址', () => {
  it('主机名此刻解析到环回：请求到不了对方', async () => {
    await expect(outboundPost(`http://rebind.example.com:${port}/`, init())).rejects.toBeInstanceOf(TypeError)
    expect(hits).toBe(0)
  })

  it.each([
    ['127.0.0.1', false, false],
    ['169.254.169.254', false, false],
    ['10.0.0.5', false, true],
    ['93.184.216.34', true, true],
    ['::ffff:127.0.0.1', false, false], // DNS 返回的映射地址是点分形式
    ['::ffff:169.254.169.254', false, false],
    ['::FFFF:10.0.0.5', false, true],
    ['0:0:0:0:0:0:0:1', false, false],
    ['fe80::1%eth0', false, false],
    ['::ffff:93.184.216.34', true, true],
    ['2606:2800:220:1::1', true, true],
  ])('%s：公网规则放行 %s，内网服务规则放行 %s', async (address, pub, svc) => {
    dns.address = address
    expect((await resolve(publicLookup)) !== 'blocked').toBe(pub)
    expect((await resolve(serviceLookup)) !== 'blocked').toBe(svc)
    dns.address = '127.0.0.1'
  })

  it('IMAP 连接：环回 IP 与解析到环回的主机名都连不上，错误里看不出端口开没开', async () => {
    const creds = { port, secure: false, username: 'u', password: 'p' }
    await expect(testMailboxConnection({ ...creds, host: '127.0.0.1' }, 'INBOX')).rejects.toThrow('环回')
    await expect(testMailboxConnection({ ...creds, host: 'mail.example.com' }, 'INBOX')).rejects.toThrow()
    const { ImapFlow } = await import('imapflow')
    const client = new ImapFlow({ host: 'mail.example.com', port, secure: false, logger: false, tls: { ...mailLookup } as never })
    await expect(client.connect()).rejects.toThrow('不允许的地址')
  })

  it('SMTP 主机此刻解析到环回：不建连接', async () => {
    const err = await new Promise((r) => smtpGetSocket({ host: 'smtp.example.com', port }, (e) => r(e)))
    expect(err).toBeInstanceOf(Error)
  })
})

// 字面 IP 不走 lookup，借它直连本地服务看返回形状
describe('outboundPost 与 fetch 同形', () => {
  it('正常响应', async () => {
    const res = await outboundPost(`http://127.0.0.1:${port}/`, init())
    expect(res.ok).toBe(true)
    expect(await res.json()).toEqual({ ok: true })
  })

  it('像 fetch 一样带上 User-Agent 和 Accept，调用方传的头仍生效', async () => {
    await outboundPost(`http://127.0.0.1:${port}/`, init())
    expect(headers).toMatchObject({ 'user-agent': 'SignalDesk', accept: '*/*', 'content-type': 'application/json' })
  })

  it('不跟随重定向，3xx 原样返回', async () => {
    const before = hits
    expect((await outboundPost(`http://127.0.0.1:${port}/redirect`, init())).status).toBe(302)
    expect(hits).toBe(before + 1)
  })

  it('超时抛 TimeoutError', async () => {
    await expect(outboundPost(`http://127.0.0.1:${port}/slow`, init(100))).rejects.toMatchObject({ name: 'TimeoutError' })
  })
})
