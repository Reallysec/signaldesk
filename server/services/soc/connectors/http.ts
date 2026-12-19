// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 连接器用的最小 HTTP 客户端（node:https）。
 *
 * why 不用全局 fetch：Splunk 管理端口很多是自签证书，verifyTls=false 需要按请求关
 * 证书校验；全局 fetch 做这件事得引 undici 的 Agent（不是直接依赖），而 node:https
 * 的 rejectUnauthorized 是按请求的，不影响进程里其他出站请求。
 * 另外这里**不跟随重定向**：出站地址校验只对配置的那个地址做过，跟随 3xx 等于把
 * 带 token 的请求送到一个没校验过的地址。
 *
 * 超时两道（实测经 VPN 丢包时，没有超时的请求要挂约 130 秒才失败；连接建立后再断则更久，
 * 而 ES 回写队列是串行的，一条挂住全部排队）：
 *  - 空闲超时：连续 idleTimeoutMs 收不到任何字节就断（默认 30 秒）
 *  - 总时限：从发起到读完不超过 timeoutMs（默认 90 秒，覆盖 Splunk 搜索 60 秒的预算加余量）
 */
import http from 'node:http'
import https from 'node:https'
import type { LookupFunction } from 'node:net'

export interface HttpRequest {
  url: string
  method: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
  /** false = 不校验 TLS 证书（仅限客户自签的 Splunk） */
  verifyTls: boolean
  signal?: AbortSignal
  /** 建连接时校验实际地址（lib/outbound-url.ts），挡住校验之后才改的解析 */
  lookup?: LookupFunction
  /** 响应体上限，超了就截断并标记 truncated */
  maxBytes: number
  /** 总时限（毫秒），默认 90 秒 */
  timeoutMs?: number
  /** 空闲时限（毫秒）：这么久收不到任何字节就断，默认 30 秒 */
  idleTimeoutMs?: number
}

export const DEFAULT_TIMEOUT_MS = 90_000
export const DEFAULT_IDLE_TIMEOUT_MS = 30_000

export class HttpTimeoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HttpTimeoutError'
  }
}

export interface HttpResponse {
  status: number
  body: string
  truncated: boolean
}

export function httpRequest(req: HttpRequest): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    let settled = false
    const done = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      fn()
    }
    const url = new URL(req.url)
    const mod = url.protocol === 'http:' ? http : https
    const r = mod.request(
      url,
      {
        method: req.method,
        headers: {
          ...(req.headers ?? {}),
          ...(req.body !== undefined ? { 'Content-Length': String(Buffer.byteLength(req.body)) } : {}),
        },
        ...(url.protocol === 'https:' ? { rejectUnauthorized: req.verifyTls } : {}),
        signal: req.signal,
        ...(req.lookup ? { lookup: req.lookup } : {}),
      },
      (res) => {
        const chunks: Buffer[] = []
        let size = 0
        let truncated = false
        res.on('data', (chunk: Buffer) => {
          if (truncated) return
          if (size + chunk.length > req.maxBytes) {
            chunks.push(chunk.subarray(0, req.maxBytes - size))
            size = req.maxBytes
            truncated = true
            // 拿够了就断开，不再把剩下的大响应读进内存
            res.destroy()
            done(() => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), truncated }))
            return
          }
          chunks.push(chunk)
          size += chunk.length
        })
        res.on('end', () => {
          if (!truncated) done(() => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), truncated }))
        })
        res.on('error', (err) => {
          if (!truncated) done(() => reject(err))
        })
        // 超时 destroy 掉的响应不一定再发 error；没正常结束就以 close 收尾，Promise 不能悬着
        res.on('close', () => {
          done(() => reject(new HttpTimeoutError('Connection closed before the response completed')))
        })
      }
    )
    const deadline = setTimeout(() => {
      r.destroy(new HttpTimeoutError(`Request timed out after ${req.timeoutMs ?? DEFAULT_TIMEOUT_MS} ms`))
    }, req.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    // 套接字空闲：连接建不起来、或建好后对端不再发字节（VPN 中断）都会触发
    r.setTimeout(req.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS, () => {
      r.destroy(new HttpTimeoutError(`No data for ${req.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS} ms`))
    })
    r.on('error', (err) => done(() => reject(err)))
    if (req.body !== undefined) r.write(req.body)
    r.end()
  })
}
