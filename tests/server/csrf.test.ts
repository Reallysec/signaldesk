// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { Hono } from 'hono'
import { csrfProtection } from '../../server/middleware/csrf'

describe('CSRF Protection', () => {
  const app = new Hono()
  app.use('*', csrfProtection())
  app.post('/api/test', (c) => c.json({ ok: true }))
  app.post('/api/alerts/webhook/splunk', (c) => c.json({ ok: true }))
  app.get('/api/test', (c) => c.json({ ok: true }))

  it('allows GET requests', async () => {
    const res = await app.request('/api/test')
    expect(res.status).toBe(200)
  })

  it('allows POST with application/json', async () => {
    const res = await app.request('/api/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(res.status).toBe(200)
  })

  it('allows POST with X-Requested-With', async () => {
    const res = await app.request('/api/test', {
      method: 'POST',
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    })
    expect(res.status).toBe(200)
  })

  it('blocks POST without proper headers', async () => {
    const res = await app.request('/api/test', {
      method: 'POST',
    })
    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body.error.code).toBe('CSRF_ERROR')
  })

  it('媒体类型参数里夹带 application/json 不算 JSON 请求', async () => {
    const res = await app.request('/api/test', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain; a=application/json' },
      body: '{}',
    })
    expect(res.status).toBe(403)
  })

  it('skips webhook paths', async () => {
    const res = await app.request('/api/alerts/webhook/splunk', {
      method: 'POST',
      body: '{}',
    })
    expect(res.status).toBe(200)
  })
})
