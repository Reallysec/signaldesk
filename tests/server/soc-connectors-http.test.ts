// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, afterEach } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { httpRequest, HttpTimeoutError } from '../../server/services/soc/connectors/http'

/**
 * 连接器 HTTP 客户端的超时。
 *
 * why 守着：联调环境里 VPN 丢包时，没有超时的请求挂了约 130 秒才失败；ES 回写队列串行，
 * 一条挂住后面全部排队。这里用本地服务模拟「不回」「回一半停住」「一直慢慢回」三种情况。
 */
let server: http.Server | null = null

afterEach(async () => {
  server?.closeAllConnections()
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
  server = null
})

async function serve(handler: http.RequestListener): Promise<string> {
  server = http.createServer(handler)
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/x`
}

const base = { method: 'GET' as const, verifyTls: true, maxBytes: 1_000_000 }

describe('httpRequest 超时', () => {
  it('正常响应照常返回', async () => {
    const url = await serve((_q, res) => res.end('ok'))
    expect(await httpRequest({ ...base, url })).toEqual({ status: 200, body: 'ok', truncated: false })
  })

  it('对端一直不回：空闲超时断开', async () => {
    const url = await serve(() => {})
    const t0 = Date.now()
    await expect(httpRequest({ ...base, url, idleTimeoutMs: 200 })).rejects.toBeInstanceOf(HttpTimeoutError)
    expect(Date.now() - t0).toBeLessThan(2000)
  })

  it('回了头和一半正文后停住（连接建立后 VPN 断）：空闲超时断开，不悬着', async () => {
    const url = await serve((_q, res) => {
      res.writeHead(200)
      res.write('partial')
    })
    await expect(httpRequest({ ...base, url, idleTimeoutMs: 200 })).rejects.toBeInstanceOf(HttpTimeoutError)
  })

  it('一直慢慢回（每次都不触发空闲超时）：总时限兜底', async () => {
    const url = await serve((_q, res) => {
      res.writeHead(200)
      const iv = setInterval(() => res.write('.'), 50)
      res.on('close', () => clearInterval(iv))
    })
    const t0 = Date.now()
    await expect(httpRequest({ ...base, url, timeoutMs: 400, idleTimeoutMs: 5000 })).rejects.toBeInstanceOf(
      HttpTimeoutError
    )
    expect(Date.now() - t0).toBeLessThan(2000)
  })
})
