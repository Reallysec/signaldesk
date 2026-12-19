// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi } from 'vitest'

/**
 * 审计 2026-09-13 AI 侧 #18 / 安全侧 #19 的回归：
 *  - AI apiKey 与 SMTP 口令以 secret-box 密文落库，读取方在发出去的那一处解密，
 *    加密上线前的明文行照旧可用
 *  - 出站地址守卫拦内网 / 环回 / 链路本地，包括 WHATWG URL 归一化后的
 *    十进制 / 八进制 / 十六进制 IPv4 与 [::ffff:7f00:1] 这类映射地址
 *  - DNS 解析后再判：域名解析到内网也拦，解析不到也拦；SMTP 主机
 *    只挡环回 / 链路本地，内网中继放行
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'
delete process.env.OUTBOUND_ALLOW_INSECURE
delete process.env.OUTBOUND_ALLOW_PRIVATE_SMTP

// 假 DNS：按主机名给地址，没登记的主机名解析失败
const DNS: Record<string, string[]> = {
  'api.public.example': ['203.0.113.10'],
  'rebind.example': ['203.0.113.10', '10.0.0.5'],
  'meta.example': ['169.254.169.254'],
  'relay.corp': ['192.168.10.25'],
  'loop.corp': ['127.0.0.1'],
}
vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async (host: string) => {
    const addrs = DNS[host]
    if (!addrs) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' })
    return addrs.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
  }),
}))

const { encryptSecret, isEncrypted } = await import('../../server/lib/secret-box')
const { resolveAiEndpoint } = await import('../../server/services/ai')
const { outboundUrlError, outboundUrlErrorResolved, smtpHostError } = await import('../../server/lib/outbound-url')

const base = {
  provider: 'DOUBAO',
  modelParams: { model: 'ep-x', maxTokens: 10, temperature: 0, topP: 1 },
  endpoint: {},
}

describe('AI apiKey 密文落库', () => {
  it('密文 key 解密后进 Authorization 头', () => {
    const stored = encryptSecret('sk-real-key')
    expect(isEncrypted(stored)).toBe(true)
    const { headers } = resolveAiEndpoint({ ...base, auth: { apiKey: stored } })
    expect(headers.Authorization).toBe('Bearer sk-real-key')
  })

  it('历史明文 key 原样可用', () => {
    const { headers } = resolveAiEndpoint({ ...base, auth: { apiKey: 'sk-legacy' } })
    expect(headers.Authorization).toBe('Bearer sk-legacy')
  })

  it('Azure 走 api-key 头，同样解密', () => {
    const { headers } = resolveAiEndpoint({
      ...base,
      provider: 'AZURE_OPENAI',
      endpoint: { baseUrl: 'https://soc.openai.azure.com' },
      auth: { apiKey: encryptSecret('az-key') },
    })
    expect(headers['api-key']).toBe('az-key')
  })
})

describe('出站地址守卫', () => {
  const blocked = [
    'http://127.0.0.1:3100',
    'https://127.0.0.1',
    'https://localhost',
    'https://10.0.0.5',
    'https://172.16.1.1',
    'https://192.168.1.1',
    'https://169.254.169.254',
    'https://100.64.0.1',
    'https://2130706433', // 十进制 127.0.0.1
    'https://0x7f000001', // 十六进制
    'https://0177.0.0.1', // 八进制
    'https://127.1',
    'https://[::1]',
    'https://[0:0:0:0:0:0:0:1]',
    'https://[::ffff:127.0.0.1]',
    'https://[::ffff:7f00:1]',
    'https://[::ffff:a00:1]', // 10.0.0.1
    'https://[64:ff9b::7f00:1]', // NAT64
    'https://[fe80::1]',
    'https://[fd00::1]',
    'https://intranet',
    'https://db.internal',
    'ftp://example.com',
    'not a url',
  ]
  for (const u of blocked) {
    it(`拒绝 ${u}`, () => {
      expect(outboundUrlError(u)).not.toBeNull()
    })
  }

  it('放行公网 https', () => {
    expect(outboundUrlError('https://ark.cn-beijing.volces.com/api/v3')).toBeNull()
    expect(outboundUrlError('https://[2606:4700::1111]')).toBeNull()
  })

  it('DNS 解析后判：解析到内网的域名拦，解析不到也拦，公网放行，字面 IP 不查 DNS', async () => {
    expect(await outboundUrlErrorResolved('https://api.public.example/v1')).toBeNull()
    expect(await outboundUrlErrorResolved('https://rebind.example/v1')).toMatch(/解析到内网/)
    expect(await outboundUrlErrorResolved('https://meta.example/')).toMatch(/解析到内网/)
    expect(await outboundUrlErrorResolved('https://nope.example/')).toMatch(/无法解析/)
    expect(await outboundUrlErrorResolved('https://203.0.113.10/')).toBeNull()
    expect(await outboundUrlErrorResolved('https://10.0.0.5/')).toMatch(/内网/)
  })

  it('SMTP 主机只挡环回 / 链路本地，内网中继放行', async () => {
    expect(await smtpHostError('relay.corp')).toBeNull()
    expect(await smtpHostError('192.168.10.25')).toBeNull()
    expect(await smtpHostError('loop.corp')).toMatch(/环回/)
    expect(await smtpHostError('localhost')).toMatch(/环回/)
    expect(await smtpHostError('169.254.169.254')).toMatch(/环回/)
    expect(await smtpHostError('nope.example')).toMatch(/无法解析/)
    expect(await smtpHostError('')).toMatch(/不能为空/)
  })

  it('resolveAiEndpoint 对上线前写入的内网 baseUrl 再拦一次', () => {
    expect(() =>
      resolveAiEndpoint({ ...base, endpoint: { baseUrl: 'https://10.0.0.5/v1' }, auth: { apiKey: 'k' } })
    ).toThrow(/不允许/)
  })
})
