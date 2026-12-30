// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Hono } from 'hono'

/**
 * 告警接入不走全站按 IP 限流，无效密钥的请求由 apiKeyAuth 按 IP 计失败次数拦下。
 * 两条要求同时成立：超限的无效密钥不再逐请求查库；同一 IP 上有效密钥的告警不能被连累。
 */
const h = vi.hoisted(() => ({ keys: [] as any[], webhooks: [] as any[], lookups: 0, snapshots: 0 }))

vi.mock('../../server/lib/redis', () => ({
  getRedisConnection: () => {
    throw new Error('Redis not available')
  },
}))
vi.mock('../../server/lib/prisma', () => ({
  prisma: {
    apiKey: {
      findUnique: vi.fn(async ({ where }: any) => {
        h.lookups++
        return h.keys.find((k) => k.key === where.key) ?? null
      }),
      findMany: vi.fn(async () => {
        h.snapshots++
        return h.keys.filter((k) => k.status === 'ACTIVE' && !k.isDeleted)
      }),
      update: vi.fn(async () => ({})),
    },
    webhookConfig: {
      findFirst: vi.fn(async ({ where }: any) => {
        h.lookups++
        return h.webhooks.find((w) => w.secretHash === where.secretHash) ?? null
      }),
      findMany: vi.fn(async () => h.webhooks),
      update: vi.fn(async () => ({})),
    },
  },
}))

import { apiKeyAuth, hashWebhookSecret } from '../../server/middleware/api-key'
import { API_KEY_FAILURE_MAX } from '../../server/middleware/rate-limit'
import { hashApiKey } from '../../server/services/api-key'

const app = new Hono()
app.use('*', apiKeyAuth())
app.post('/api/alerts/webhook/:provider', (c) => c.json({ ok: true }))

const send = async (ip: string, key: string) =>
  (
    await app.request(
      '/api/alerts/webhook/wazuh',
      { method: 'POST', headers: { authorization: `Bearer ${key}` } },
      { incoming: { socket: { remoteAddress: ip } } }
    )
  ).status

const apiKey = (plain: string, over = {}) => ({
  id: plain, key: hashApiKey(plain), tenantId: 't', name: plain, status: 'ACTIVE',
  permissions: ['alerts:ingest'], expiresAt: null, allowedIps: [], isDeleted: false, ...over,
})

async function exhaust(ip: string) {
  for (let i = 0; i < API_KEY_FAILURE_MAX; i++) expect(await send(ip, `bad-${i}`)).toBe(401)
}

describe('API Key 认证失败按 IP 限流', () => {
  let ip = ''
  let n = 0
  beforeEach(() => {
    // 只替换时钟；每个用例换 IP 并跳过上一个用例的快照有效期
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ++n * 3_600_000 })
    ip = `203.0.113.${n}`
    h.keys = [apiKey('good')]
    h.webhooks = [{ id: 'w', tenantId: 't', secret: 'legacy', secretHash: hashWebhookSecret('legacy') }]
    h.lookups = 0
    h.snapshots = 0
  })
  afterEach(() => vi.useRealTimers())

  it('无效密钥超限返回 429，每次换密钥也不再逐请求查库', async () => {
    await exhaust(ip)
    h.lookups = 0
    for (let i = 0; i < 50; i++) expect(await send(ip, `other-${i}`)).toBe(429)
    expect(h.lookups).toBe(0)
    expect(h.snapshots).toBe(1)
  })

  it('同一 IP 的有效密钥仍能接入，新体系与旧 Webhook 密钥都算', async () => {
    await exhaust(ip)
    expect(await send(ip, 'bad')).toBe(429)
    expect(await send(ip, 'good')).toBe(200)
    expect(await send(ip, 'legacy')).toBe(200)
  })

  it('超限期间新建的密钥，快照刷新后即可接入', async () => {
    await exhaust(ip)
    expect(await send(ip, 'bad')).toBe(429)
    h.keys.push(apiKey('new'))
    vi.setSystemTime(Date.now() + 5_000)
    expect(await send(ip, 'new')).toBe(200)
  })

  it('过期或来源 IP 不在白名单的密钥也按失败处理', async () => {
    h.keys.push(apiKey('expired', { expiresAt: new Date(0) }), apiKey('elsewhere', { allowedIps: ['10.0.0.1'] }))
    await exhaust(ip)
    expect(await send(ip, 'expired')).toBe(429)
    expect(await send(ip, 'elsewhere')).toBe(429)
  })

  it('认证成功不计数，不同 IP 互不影响，窗口过后恢复 401', async () => {
    for (let i = 0; i < API_KEY_FAILURE_MAX + 5; i++) expect(await send(ip, 'good')).toBe(200)
    expect(await send(ip, 'bad')).toBe(401)
    await exhaust(`${ip}9`)
    expect(await send(`${ip}9`, 'bad')).toBe(429)
    expect(await send(ip, 'bad')).toBe(401)
    vi.setSystemTime(Date.now() + 60_000)
    expect(await send(`${ip}9`, 'bad')).toBe(401)
  })
})
