// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * 回归护栏：会话检查必须区分「未认证」和「连不上服务器」。
 *
 * 原实现是 `try { return res.ok } catch { return false }`，把网络错误、502/503
 * 和真正的 401 全部塌缩成 false，路由守卫据此把用户踢回登录页。
 * 实测把 API 进程停掉再点任意菜单，页面就跳到 /sign-in?redirect=... —— 值班分析师
 * 会在后端抖一下时被登出、丢掉筛选条件和填了一半的表单，而且提示还指错方向。
 *
 * 同时覆盖 apiFetch 的 401 刷新单飞竞态（旧名 fetchWithRetry）：原实现在 finally 里把 refreshPromise 置 null，
 * 后到的并发请求可能 `await null`，把成功的刷新误判成失败，白白把用户踢下线。
 */

// apiFetch 的 SSR 分支读 Start 的请求上下文，vitest 里没有；桩掉只留 fetch 本身。
// 没有 Start 的 vite 插件时 createIsomorphicFn 一律跑 server 实现，所以三个函数都得有：
// getRequest 给一个固定 Request 当 WeakMap 键，getRequestHeader 不带 Cookie（SSR
// 刷新分支据此直接返回 false，401 原样透传），setResponseHeader 空转。
vi.mock('@tanstack/react-start/server', () => {
  const req = new Request('http://localhost/')
  return {
    getRequest: () => req,
    getRequestHeader: () => undefined,
    setResponseHeader: () => {},
  }
})

const originalFetch = globalThis.fetch

function mockFetch(impl: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  const spy = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(impl(String(input), init))
  )
  globalThis.fetch = spy as unknown as typeof fetch
  return spy
}

const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  vi.resetModules()
})

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

describe('checkSession — 三态语义', () => {
  it('200 → authenticated', async () => {
    mockFetch(() => json(200, { data: { id: 'u1' } }))
    const { checkSession } = await import('@/lib/auth')
    expect(await checkSession()).toBe('authenticated')
  })

  it('401 → unauthenticated（服务器明确否认身份）', async () => {
    mockFetch(() => json(401))
    const { checkSession } = await import('@/lib/auth')
    expect(await checkSession()).toBe('unauthenticated')
  })

  it('403 → unauthenticated', async () => {
    mockFetch(() => json(403))
    const { checkSession } = await import('@/lib/auth')
    expect(await checkSession()).toBe('unauthenticated')
  })

  it('网络错误 → unreachable，而不是「未登录」', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.reject(new TypeError('Failed to fetch'))
    ) as unknown as typeof fetch
    const { checkSession } = await import('@/lib/auth')
    expect(await checkSession()).toBe('unreachable')
  })

  it.each([500, 502, 503, 504])('%d → unreachable（服务端故障不是未认证）', async (status) => {
    mockFetch(() => json(status))
    const { checkSession } = await import('@/lib/auth')
    expect(await checkSession()).toBe('unreachable')
  })

})

describe('apiFetch — 401 刷新的单飞与竞态', () => {
  // 刷新只在浏览器里做（SSR 那次 401 直接透传），用 document 存在与否判定，这里补一个
  beforeEach(() => {
    ;(globalThis as any).document = {}
  })
  afterEach(() => {
    delete (globalThis as any).document
  })

  it('并发 401 只触发一次刷新，且都拿到重试后的成功响应', async () => {
    let refreshCalls = 0
    let refreshed = false

    const spy = mockFetch((url, _init) => {
      if (url.includes('/api/auth/refresh')) {
        refreshCalls++
        refreshed = true
        return json(200)
      }
      return refreshed ? json(200, { ok: true }) : json(401)
    })

    const { apiFetch: fetchWithRetry } = await import('@/lib/api')
    const results = await Promise.all([
      fetchWithRetry('/api/a'),
      fetchWithRetry('/api/b'),
      fetchWithRetry('/api/c'),
    ])

    // 关键断言：三个并发请求都必须恢复成 200。
    // 旧实现里后到的请求会 `await null` → 判定刷新失败 → 原样返回 401。
    expect(results.map((r) => r.status)).toEqual([200, 200, 200])
    expect(refreshCalls).toBe(1)
    expect(spy).toHaveBeenCalled()
  })

  it('刷新本身失败时，原始 401 被如实返回', async () => {
    mockFetch((url) => (url.includes('/api/auth/refresh') ? json(401) : json(401)))
    const { apiFetch: fetchWithRetry } = await import('@/lib/api')
    const res = await fetchWithRetry('/api/a')
    expect(res.status).toBe(401)
  })

  it('非 401 响应直接返回，不触碰刷新', async () => {
    let refreshCalls = 0
    mockFetch((url) => {
      if (url.includes('/api/auth/refresh')) refreshCalls++
      return json(500)
    })
    const { apiFetch: fetchWithRetry } = await import('@/lib/api')
    const res = await fetchWithRetry('/api/a')
    expect(res.status).toBe(500)
    expect(refreshCalls).toBe(0)
  })
})
