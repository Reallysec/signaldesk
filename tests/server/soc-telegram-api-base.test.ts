// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * TELEGRAM_API_BASE 环境变量覆盖（大陆机房走反代、E2E 指向假 Bot API）。
 * 默认必须仍是 https://api.telegram.org；拼错的值回落默认，不把 token 拼进查询串。
 */

const { resolveTelegramApiBase, DEFAULT_TELEGRAM_API_BASE } = await import('../../server/services/soc/telegram/api')

describe('resolveTelegramApiBase', () => {
  it('不设 / 空串 → 官方地址', () => {
    expect(DEFAULT_TELEGRAM_API_BASE).toBe('https://api.telegram.org')
    expect(resolveTelegramApiBase(undefined)).toBe('https://api.telegram.org')
    expect(resolveTelegramApiBase('')).toBe('https://api.telegram.org')
    expect(resolveTelegramApiBase('   ')).toBe('https://api.telegram.org')
  })

  it('合法 http(s) 地址原样采用，去掉结尾斜杠，保留路径前缀', () => {
    expect(resolveTelegramApiBase('https://tg-proxy.example.com/')).toBe('https://tg-proxy.example.com')
    expect(resolveTelegramApiBase('https://tg-proxy.example.com/telegram//')).toBe('https://tg-proxy.example.com/telegram')
    expect(resolveTelegramApiBase('http://127.0.0.1:8081')).toBe('http://127.0.0.1:8081')
  })

  it('不是干净的 http(s) 地址 → 回落官方地址', () => {
    expect(resolveTelegramApiBase('not a url')).toBe('https://api.telegram.org')
    expect(resolveTelegramApiBase('ftp://proxy.example.com')).toBe('https://api.telegram.org')
    expect(resolveTelegramApiBase('https://proxy.example.com/?x=1')).toBe('https://api.telegram.org')
    expect(resolveTelegramApiBase('https://proxy.example.com/#frag')).toBe('https://api.telegram.org')
    expect(resolveTelegramApiBase('https://user:pw@proxy.example.com')).toBe('https://api.telegram.org')
  })
})

describe('tgCall 使用覆盖后的根地址', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  async function urlCalled(env: string | undefined): Promise<string> {
    vi.resetModules()
    if (env === undefined) vi.stubEnv('TELEGRAM_API_BASE', '')
    else vi.stubEnv('TELEGRAM_API_BASE', env)
    const api = await import('../../server/services/soc/telegram/api')
    let seen = ''
    api.tgDeps.fetch = (async (input: unknown) => {
      seen = String(input)
      return new Response(JSON.stringify({ ok: true, result: { id: 1 } }), { status: 200 })
    }) as typeof fetch
    const res = await api.tgCall('123456:TOKEN', 'getMe')
    expect(res.ok).toBe(true)
    return seen
  }

  it('默认打官方地址', async () => {
    expect(await urlCalled(undefined)).toBe('https://api.telegram.org/bot123456:TOKEN/getMe')
  })

  it('设了 TELEGRAM_API_BASE 就打它', async () => {
    expect(await urlCalled('http://127.0.0.1:8081/')).toBe('http://127.0.0.1:8081/bot123456:TOKEN/getMe')
  })
})
