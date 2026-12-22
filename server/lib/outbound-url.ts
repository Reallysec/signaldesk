// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import { lookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { connect, type LookupFunction, type Socket } from 'node:net'
import { HTTPException } from 'hono/http-exception'

/**
 * 管理员可配置的出站地址（AI baseUrl、通知渠道 webhookUrl）校验。
 *
 * why：服务端会拿库里的明文凭据往这些地址发请求。不校验的话，SOC_MANAGER 把 baseUrl
 * 指到自己的机器就能收到 apiKey（对他是掩码的），指到内网地址就成了 SSRF 跳板。
 * 只放行 https 的公网主机名；开发期把 OUTBOUND_ALLOW_INSECURE=1 打开可以用
 * http://localhost 接本地 mock（生产环境不要开，env.ts 不做强制，靠部署文件约束）。
 *
 * 三层：outboundUrlError 按字面主机名同步判（写入时秒回 400）；resolvedHostError 做
 * DNS 解析后再判，写入时与每次真正出站前各查一次；建连接时用 publicLookup / serviceLookup
 * 对**实际要连的地址**再判一次 —— 前两层查完到建连接之间域名改解析（rebinding）也挡得住。
 * 字面 IP 不查 DNS，由前两层判。
 *
 * SMTP / IMAP 主机单独一条 mailHostError：内网中继在客户机房是常态，默认只挡环回与链路本地
 * （云元数据），OUTBOUND_ALLOW_PRIVATE_SMTP=1 连这两类也放。
 */

const ALLOW_INSECURE = process.env.OUTBOUND_ALLOW_INSECURE === '1'
const ALLOW_PRIVATE_SMTP = process.env.OUTBOUND_ALLOW_PRIVATE_SMTP === '1'

function isPrivateIpv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  return (
    a === 0 || // 0.0.0.0/8
    a === 10 || // 10/8
    a === 127 || // 环回
    (a === 169 && b === 254) || // link-local / 云元数据
    (a === 172 && b >= 16 && b <= 31) || // 172.16/12
    (a === 192 && b === 168) || // 192.168/16
    (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64/10
    a >= 224 // 组播 / 保留
  )
}

/**
 * 统一成 WHATWG 的写法再判。DNS 返回的映射地址是点分形式（::ffff:127.0.0.1），
 * 也可能没压缩（0:0:0:0:0:0:0:1），逐种写正则总会漏。解析不了的返回 null，调用方按不允许处理
 */
function canonicalIpv6(addr: string): string | null {
  try {
    const bare = addr.replace(/^\[|\]$/g, '').replace(/%.*$/, '') // 去掉网卡后缀 fe80::1%eth0
    return new URL(`http://[${bare}]`).hostname.slice(1, -1)
  } catch {
    return null
  }
}

function isPrivateIpv6(host: string): boolean {
  const h = canonicalIpv6(host)
  if (h === null) return true
  if (h === '::' || h === '::1') return true
  if (h.startsWith('fc') || h.startsWith('fd')) return true // fc00::/7 ULA
  if (/^fe[89ab]/.test(h)) return true // fe80::/10 link-local
  // IPv4 映射 / NAT64：WHATWG URL 会把 [::ffff:127.0.0.1] 归一成 [::ffff:7f00:1]，
  // 所以只认点分形式挡不住，两段十六进制要拆回 IPv4 再判
  const mapped = /^(?:::ffff|64:ff9b:):([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h)
  if (mapped) {
    const hi = parseInt(mapped[1], 16)
    const lo = parseInt(mapped[2], 16)
    return isPrivateIpv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
  }
  return false
}

function isLocalHostname(host: string): boolean {
  const h = host.toLowerCase()
  return h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || !h.includes('.')
}

/** 返回错误文案；null 表示放行 */
export function outboundUrlError(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return '地址格式不合法'
  }
  const host = url.hostname
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]'

  if (url.protocol !== 'https:') {
    if (ALLOW_INSECURE && url.protocol === 'http:' && loopback) return null
    return '出站地址只允许 https'
  }
  const blocked = host.startsWith('[')
    ? isPrivateIpv6(host)
    : isPrivateIpv4(host) || isLocalHostname(host)
  if (blocked) {
    return '出站地址不能指向内网、环回或链路本地主机'
  }
  return null
}

/** 任一 IP 字面量（v4 / v6，带不带方括号）是否私网 */
function isPrivateAddress(addr: string): boolean {
  return addr.includes(':') ? isPrivateIpv6(addr) : isPrivateIpv4(addr)
}

function isIpLiteral(host: string): boolean {
  return host.startsWith('[') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)
}

/**
 * DNS 解析后判私网。返回错误文案；null 表示放行。
 * 解析不到也拦：一个此刻解析不出来的出站地址，保存下去只会在真正调用时失败，
 * 与其那时报一个更难懂的错，不如现在就说。开发放行（OUTBOUND_ALLOW_INSECURE=1）跳过。
 */
export async function resolvedHostError(host: string): Promise<string | null> {
  if (ALLOW_INSECURE) return null
  if (isIpLiteral(host)) return isPrivateAddress(host) ? '出站地址不能指向内网、环回或链路本地主机' : null
  let addrs: Array<{ address: string }>
  try {
    addrs = await lookup(host, { all: true })
  } catch {
    return '出站主机名无法解析'
  }
  return addrs.some((a) => isPrivateAddress(a.address))
    ? '出站地址解析到内网、环回或链路本地地址'
    : null
}

/** 给 net / http 的 lookup 选项用：解析结果里有不允许的地址就报错，连接建不起来 */
function guardedLookup(blocked: (addr: string) => boolean): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (err, result) => {
      if (err) return callback(err, '')
      const addrs = result as LookupAddress[]
      if (!ALLOW_INSECURE && addrs.some((a) => blocked(a.address))) {
        return callback(new Error('出站地址解析到不允许的地址'), '')
      }
      if (options.all) return callback(null, addrs)
      callback(null, addrs[0].address, addrs[0].family)
    })
  }
}

/** 只许连公网地址（AI、Webhook、未开内网访问的连接器） */
export const publicLookup = guardedLookup(isPrivateAddress)
/** 允许内网，环回与链路本地照挡（开了内网访问的连接器、SMTP） */
export const serviceLookup = guardedLookup(loopbackOrLinkLocal)
/** SMTP / IMAP 建连接用，与 mailHostError 同一口径 */
export const mailLookup: { lookup?: LookupFunction } = ALLOW_PRIVATE_SMTP ? {} : { lookup: serviceLookup }

/** 响应体上限：对端是管理员配的地址，别让它用一个无穷响应撑爆内存 */
const MAX_RESPONSE_BYTES = 20 * 1024 * 1024

/**
 * 往管理员配置的公网地址 POST。用法与 fetch 一致，差别：建连接时校验实际地址；不跟随重定向
 * （3xx 原样返回，跟着走就能绕进内网）。
 *
 * why 不用全局 fetch：它不收 lookup，要引 undici 的 Agent（不是直接依赖）。
 * 错误形状与 fetch 一致：超时抛 signal.reason（TimeoutError），连不上抛 TypeError（ai.ts 按它判断要不要重试）。
 */
export function outboundPost(
  url: string,
  init: { headers: Record<string, string>; body: string; signal: AbortSignal }
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const fail = (err: unknown) =>
      reject(init.signal.aborted ? init.signal.reason : new TypeError('fetch failed', { cause: err }))
    const target = new URL(url)
    const req = (target.protocol === 'http:' ? http : https).request(
      target,
      {
        method: 'POST',
        // fetch 会自动带这两个，http.request 不带；有的网关见不到 User-Agent 直接 403
        headers: { 'User-Agent': 'SignalDesk', Accept: '*/*', ...init.headers, 'Content-Length': String(Buffer.byteLength(init.body)) },
        signal: init.signal,
        lookup: publicLookup,
        // 不进全局连接池：池里同名主机的连接可能是按更宽的规则建的
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > MAX_RESPONSE_BYTES) res.destroy(new Error('响应过大'))
          else chunks.push(chunk)
        })
        res.on('error', fail)
        res.on('end', () => {
          const status = res.statusCode ?? 502
          const noBody = status === 204 || status === 205 || status === 304
          resolve(new Response(noBody ? null : Buffer.concat(chunks), { status }))
        })
      }
    )
    req.on('error', fail)
    req.end(init.body)
  })
}

/** 字面校验 + DNS 解析校验，任一不过就是错误文案 */
export async function outboundUrlErrorResolved(raw: string): Promise<string | null> {
  const literal = outboundUrlError(raw)
  if (literal) return literal
  return resolvedHostError(new URL(raw).hostname)
}

export async function assertOutboundUrl(raw: string, field = 'url'): Promise<void> {
  const err = await outboundUrlErrorResolved(raw)
  if (err) throw new HTTPException(400, { message: `${field}: ${err}` })
}

/** 环回 / 链路本地（含云元数据 169.254.169.254）/ 0.0.0.0：内网放行时也永远不放的几类 */
function loopbackOrLinkLocal(addr: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\./.exec(addr)
  if (m) return m[1] === '127' || (m[1] === '169' && m[2] === '254') || m[1] === '0' || Number(m[1]) >= 224
  const v6 = canonicalIpv6(addr)
  if (v6 === null) return true
  if (v6 === '::1' || v6 === '::' || /^fe[89ab]/.test(v6)) return true
  // IPv4 映射：[::ffff:7f00:1] 拆回 127.0.0.1 再判（同 isPrivateIpv6）
  const mapped = /^(?:::ffff|64:ff9b:):([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v6)
  if (mapped) {
    const hi = parseInt(mapped[1], 16)
    const lo = parseInt(mapped[2], 16)
    return loopbackOrLinkLocal(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
  }
  return false
}

/**
 * 经内网 / VPN 访问的服务（目前是 Splunk 连接器的「内网访问」开关）。
 *
 * why 单独一条而不是放宽 outboundUrlError：客户的 SIEM 常常只在专线 / VPN 内可达，
 * 但这个放宽只该作用于管理员显式打开开关的那一个连接器。仍要求 https；10/8、172.16/12、
 * 192.168/16、100.64/10 放行，环回与链路本地（云元数据）照挡 —— 否则「内网」开关就成了
 * 读本机 Redis / 元数据服务的 SSRF 跳板。解析后再判，同 resolvedHostError。
 */
export async function privateServiceUrlError(raw: string): Promise<string | null> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return '地址格式不合法'
  }
  if (url.protocol !== 'https:') return '出站地址只允许 https'
  if (ALLOW_INSECURE) return null
  const host = url.hostname
  const blocked = '地址不能指向环回或链路本地主机'
  if (isIpLiteral(host)) return loopbackOrLinkLocal(host) ? blocked : null
  if (host.toLowerCase() === 'localhost' || host.toLowerCase().endsWith('.localhost')) return blocked
  let addrs: Array<{ address: string }>
  try {
    addrs = await lookup(host, { all: true })
  } catch {
    return '出站主机名无法解析'
  }
  return addrs.some((a) => loopbackOrLinkLocal(a.address)) ? '地址解析到环回或链路本地地址' : null
}

export async function assertPrivateServiceUrl(raw: string, field = 'url'): Promise<void> {
  const err = await privateServiceUrlError(raw)
  if (err) throw new HTTPException(400, { message: `${field}: ${err}` })
}

/** nodemailer 的 getSocket：自己建 TCP 连接，连的就是校验过的地址。TLS 仍由 nodemailer 按主机名做 */
export function smtpGetSocket(
  options: { host?: string; port?: number | string; connectionTimeout?: number },
  callback: (err: Error | null, socket?: { connection: Socket }) => void
): void {
  const socket = connect({
    host: options.host ?? '',
    port: Number(options.port),
    ...mailLookup,
  })
  const timeoutMs = options.connectionTimeout ?? 10_000
  const timer = setTimeout(() => socket.destroy(new Error('Connection timeout')), timeoutMs)
  const onError = (err: Error) => {
    clearTimeout(timer)
    callback(err)
  }
  socket.once('error', onError)
  socket.once('connect', () => {
    clearTimeout(timer)
    socket.off('error', onError)
    callback(null, { connection: socket })
  })
}

/**
 * SMTP / IMAP 主机：只挡环回与链路本地（云元数据 169.254.169.254 就在这一段），
 * 10/8、172.16/12、192.168/16 的内网中继放行。解析后再判，同 resolvedHostError。
 */
export async function mailHostError(host: string, kind: 'SMTP' | 'IMAP' = 'SMTP'): Promise<string | null> {
  if (ALLOW_INSECURE || ALLOW_PRIVATE_SMTP) return null
  const h = host.trim()
  if (!h) return `${kind} 主机不能为空`
  if (isIpLiteral(h)) return loopbackOrLinkLocal(h) ? `${kind} 主机不能是环回或链路本地地址` : null
  if (h.toLowerCase() === 'localhost') return `${kind} 主机不能是环回或链路本地地址`
  let addrs: Array<{ address: string }>
  try {
    addrs = await lookup(h, { all: true })
  } catch {
    return `${kind} 主机名无法解析`
  }
  return addrs.some((a) => loopbackOrLinkLocal(a.address)) ? `${kind} 主机解析到环回或链路本地地址` : null
}

export async function assertMailHost(host: string, kind: 'SMTP' | 'IMAP', field: string): Promise<void> {
  const err = await mailHostError(host, kind)
  if (err) throw new HTTPException(400, { message: `${field}: ${err}` })
}
