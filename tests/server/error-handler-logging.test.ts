// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * errorHandler 的日志级别：401 / 403 是预期内的认证失败（未登录打开登录页时 SSR 拉 /api/auth/me 等），
 * 只记 debug、不带堆栈；其它 4xx、5xx、未知异常照旧按 error 记。响应体不受影响。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const log = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), fatal: vi.fn() }))
vi.mock('../../server/lib/logger', () => ({ logger: log }))

const { Hono } = await import('hono')
const { HTTPException } = await import('hono/http-exception')
const { errorHandler } = await import('../../server/middleware/error-handler')

function appThrowing(err: () => Error, path = '/x') {
  const app = new Hono()
  app.get(path, () => {
    throw err()
  })
  app.onError(errorHandler)
  return app
}

beforeEach(() => {
  for (const f of Object.values(log)) f.mockClear()
})

describe('errorHandler 日志级别', () => {
  it.each([401, 403])('HTTPException %i：debug，不记 error，响应体照旧', async (status) => {
    const res = await appThrowing(() => new HTTPException(status as 401, { message: '会话已失效，请重新登录' })).request('/x')
    expect(res.status).toBe(status)
    expect(await res.json()).toEqual({ success: false, error: { code: `HTTP_${status}`, message: '会话已失效，请重新登录' } })
    expect(log.error).not.toHaveBeenCalled()
    expect(log.debug).toHaveBeenCalledTimes(1)
    // 不带 err（堆栈）
    expect(log.debug.mock.calls[0][0]).toEqual({ method: 'GET', path: '/x', status })
  })

  it.each(['/api/open/tickets', '/api/alerts/webhook/splunk'])('机器入口 %s 的 403：warn，不带堆栈', async (path) => {
    const res = await appThrowing(() => new HTTPException(403, { message: '该 API Key 缺少 tickets:sync 作用域' }), path).request(path)
    expect(res.status).toBe(403)
    expect(log.error).not.toHaveBeenCalled()
    expect(log.debug).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn.mock.calls[0][0]).toEqual({ method: 'GET', path, status: 403 })
  })

  it('机器入口的 403 带上 apiKeyId（新体系的 Key 才有）', async () => {
    const app = new Hono()
    app.get('/api/open/tickets', (c) => {
      c.set('apiKeyId' as never, 'key-123' as never)
      throw new HTTPException(403, { message: '该 API Key 缺少 tickets:sync 作用域' })
    })
    app.onError(errorHandler)
    await app.request('/api/open/tickets')
    expect(log.warn.mock.calls[0][0]).toEqual({ method: 'GET', path: '/api/open/tickets', status: 403, apiKeyId: 'key-123' })
  })

  it('机器入口的 401 仍是 debug；别处的 403 仍是 debug', async () => {
    await appThrowing(() => new HTTPException(401, { message: 'API Key 无效或已停用' }), '/api/open/tickets').request('/api/open/tickets')
    await appThrowing(() => new HTTPException(403, { message: '权限不足' }), '/api/users').request('/api/users')
    // 前缀要带斜杠：/api/openx 不算
    await appThrowing(() => new HTTPException(403, { message: '权限不足' }), '/api/openx').request('/api/openx')
    expect(log.warn).not.toHaveBeenCalled()
    expect(log.debug).toHaveBeenCalledTimes(3)
  })

  it.each([400, 404, 409, 429, 500, 503])('HTTPException %i：照旧 error', async (status) => {
    const res = await appThrowing(() => new HTTPException(status as 400, { message: 'x' })).request('/x')
    expect(res.status).toBe(status)
    expect(log.error).toHaveBeenCalledTimes(1)
    expect(log.debug).not.toHaveBeenCalled()
  })

  it('未知异常（500）：照旧 error，带 err', async () => {
    const res = await appThrowing(() => new Error('boom')).request('/x')
    expect(res.status).toBe(500)
    expect(log.error).toHaveBeenCalledTimes(1)
    expect(log.error.mock.calls[0][0].err).toBeInstanceOf(Error)
  })

  it('真实链路：未登录调 /api/auth/me 得 401，不记 error', async () => {
    const { authRoutes } = await import('../../server/routes/auth')
    const app = new Hono().route('/api/auth', authRoutes)
    app.onError(errorHandler)
    const res = await app.request('/api/auth/me')
    expect(res.status).toBe(401)
    expect(log.error).not.toHaveBeenCalled()
  })
})
