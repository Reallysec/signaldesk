// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'

/**
 * API Key 体系（2-1）的回归测试。
 *
 * 分两层：
 *  1. 纯函数层（无需 DB）：作用域判定、过期/吊销/IP 白名单的边界。
 *  2. 真库集成层：直接打 openRoutes，逐条构造攻击用例——过期 key、已吊销 key、
 *     越权作用域、伪造前缀、软删 key、IP 白名单不命中，以及「旧 WebhookConfig
 *     secret 仍然能用」这条向后兼容底线。
 *
 * 集成层需要一个可达的 Postgres（TEST_DATABASE_URL 或 DATABASE_URL），否则跳过，
 * 与 alert-tenant-isolation.test.ts 的做法一致。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const {
  API_KEY_SCOPES,
  ALL_API_KEY_SCOPES,
  LEGACY_WEBHOOK_SCOPES,
  checkApiKeyUsable,
  generateApiKey,
  hashApiKey,
  hasScope,
  isValidScope,
} = await import('../../server/services/api-key')

// ============================ 1. 纯函数层 ============================

const base = { id: 'k1', status: 'ACTIVE', expiresAt: null, isDeleted: false, allowedIps: [] as string[] }
const NOW = new Date('2026-01-01T00:00:00Z')

describe('API Key 生成与哈希', () => {
  it('明文带可辨识前缀，入库的是 sha256 而不是明文', () => {
    const g = generateApiKey()
    expect(g.plaintext.startsWith('sk_sd_')).toBe(true)
    expect(g.hash).toBe(hashApiKey(g.plaintext))
    expect(g.hash).not.toContain(g.plaintext.slice(6))
    expect(g.hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('两次生成不重复（熵足够）', () => {
    const set = new Set(Array.from({ length: 50 }, () => generateApiKey().plaintext))
    expect(set.size).toBe(50)
  })

  it('keyPrefix 只暴露前缀片段，不足以还原明文', () => {
    const g = generateApiKey()
    expect(g.prefix.length).toBeLessThan(g.plaintext.length / 2)
    expect(g.plaintext.startsWith(g.prefix)).toBe(true)
  })
})

describe('checkApiKeyUsable', () => {
  it('正常 key 放行', () => {
    expect(checkApiKeyUsable(base, NOW, '1.2.3.4')).toBeNull()
  })

  it('吊销立即生效', () => {
    expect(checkApiKeyUsable({ ...base, status: 'REVOKED' }, NOW, null)).toBe('REVOKED')
  })

  it('软删的 key 不可用', () => {
    expect(checkApiKeyUsable({ ...base, isDeleted: true }, NOW, null)).toBe('DELETED')
  })

  it('过期边界：恰好到点即失效，前一毫秒仍可用', () => {
    const exp = new Date(NOW)
    expect(checkApiKeyUsable({ ...base, expiresAt: exp }, NOW, null)).toBe('EXPIRED')
    expect(
      checkApiKeyUsable({ ...base, expiresAt: new Date(NOW.getTime() + 1) }, NOW, null)
    ).toBeNull()
  })

  it('配了 IP 白名单则必须命中；取不到来源 IP 也算不命中', () => {
    const k = { ...base, allowedIps: ['10.0.0.1'] }
    expect(checkApiKeyUsable(k, NOW, '10.0.0.1')).toBeNull()
    expect(checkApiKeyUsable(k, NOW, '10.0.0.2')).toBe('IP_NOT_ALLOWED')
    expect(checkApiKeyUsable(k, NOW, null)).toBe('IP_NOT_ALLOWED')
  })
})

describe('作用域', () => {
  it('未授予即拒绝，通配符放行', () => {
    expect(hasScope(['tickets:read'], 'tickets:write')).toBe(false)
    expect(hasScope(['tickets:read'], 'tickets:read')).toBe(true)
    expect(hasScope(['*'], 'scim')).toBe(true)
    expect(hasScope([], 'tickets:read')).toBe(false)
  })

  it('旧 webhook 隐式作用域不含 scim —— 告警凭据推不了人员账号', () => {
    expect(LEGACY_WEBHOOK_SCOPES).not.toContain(API_KEY_SCOPES.SCIM)
    // 批量拉取全租户工单（GET /api/open/tickets）不能让存量告警凭据白捡
    expect(LEGACY_WEBHOOK_SCOPES).not.toContain(API_KEY_SCOPES.TICKETS_SYNC)
    expect(LEGACY_WEBHOOK_SCOPES).toContain(API_KEY_SCOPES.ALERTS_INGEST)
  })

  it('拒绝表外的作用域字符串', () => {
    expect(isValidScope('tickets:read')).toBe(true)
    expect(isValidScope('*')).toBe(true)
    expect(isValidScope('tickets:*')).toBe(false)
    expect(isValidScope('admin')).toBe(false)
    expect(ALL_API_KEY_SCOPES.length).toBeGreaterThan(2)
  })
})

// ============================ 2. 真库集成层 ============================

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let openRoutes: any
let hashWebhookSecret: any

let tenantId = ''
const createdKeyIds: string[] = []
let webhookConfigId = ''
const LEGACY_SECRET = 'legacy-webhook-secret-' + Date.now()

/** 造一个 key，返回明文 */
async function mkKey(
  overrides: Record<string, unknown> = {},
  permissions: string[] = [API_KEY_SCOPES.TICKETS_READ]
): Promise<string> {
  const g = generateApiKey()
  const row = await prisma.apiKey.create({
    data: {
      tenantId,
      name: 'test-' + Math.random().toString(36).slice(2, 8),
      key: g.hash,
      keyPrefix: g.prefix,
      permissions,
      ...overrides,
    },
    select: { id: true },
  })
  createdKeyIds.push(row.id)
  return g.plaintext
}

function call(path: string, key: string, init: RequestInit = {}) {
  return openRoutes.request(path, {
    ...init,
    headers: { authorization: `Bearer ${key}`, ...(init.headers as any) },
  })
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ openRoutes } = await import('../../server/routes/open'))
  ;({ hashWebhookSecret } = await import('../../server/middleware/api-key'))

  const t = await prisma.tenant.create({
    data: { name: 'apikey-test ' + Date.now() },
    select: { id: true },
  })
  tenantId = t.id

  const wh = await prisma.webhookConfig.create({
    data: {
      tenantId,
      name: 'legacy-siem',
      secret: LEGACY_SECRET,
      secretHash: hashWebhookSecret(LEGACY_SECRET),
      eventTypes: ['ALERT_RECEIVED'],
      status: 'ACTIVE',
    },
    select: { id: true },
  })
  webhookConfigId = wh.id
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  await prisma.apiKey.deleteMany({ where: { tenantId } })
  await prisma.webhookConfig.deleteMany({ where: { tenantId } })
  await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('API Key 中间件（真库）', () => {
  it('合法 key + 匹配作用域 → 认证通过（工单不存在返回 404，不是 401/403）', async () => {
    const key = await mkKey()
    const res = await call('/tickets/does-not-exist', key)
    expect(res.status).toBe(404)
  })

  it('缺少作用域 → 403（而不是 401：身份是真的，只是不该碰这个端点）', async () => {
    const key = await mkKey({}, [API_KEY_SCOPES.ALERTS_INGEST])
    const res = await call('/tickets/does-not-exist', key)
    expect(res.status).toBe(403)
    expect(await res.text()).toContain('tickets:read')
  })

  it('写端点要 tickets:write，只读 key 打不进去', async () => {
    const key = await mkKey({}, [API_KEY_SCOPES.TICKETS_READ])
    const res = await call('/tickets', key, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'x', description: 'y' }),
    })
    expect(res.status).toBe(403)
  })

  it('过期 key → 401，且状态被回写成 EXPIRED', async () => {
    const key = await mkKey({ expiresAt: new Date(Date.now() - 1000) })
    const res = await call('/tickets/does-not-exist', key)
    expect(res.status).toBe(401)
    // 回写是 fire-and-forget，给它一轮事件循环
    await new Promise((r) => setTimeout(r, 300))
    const row = await prisma.apiKey.findUnique({
      where: { key: hashApiKey(key) },
      select: { status: true },
    })
    expect(row.status).toBe('EXPIRED')
  })

  it('吊销立即生效：同一个 key 吊销前 404、吊销后 401', async () => {
    const key = await mkKey()
    expect((await call('/tickets/does-not-exist', key)).status).toBe(404)
    await prisma.apiKey.update({
      where: { key: hashApiKey(key) },
      data: { status: 'REVOKED' },
    })
    expect((await call('/tickets/does-not-exist', key)).status).toBe(401)
  })

  it('软删的 key 立即失效', async () => {
    const key = await mkKey({ isDeleted: true })
    expect((await call('/tickets/does-not-exist', key)).status).toBe(401)
  })

  it('伪造前缀的随机串 → 401（前缀不是凭据）', async () => {
    const forged = 'sk_sd_' + 'A'.repeat(43)
    expect((await call('/tickets/does-not-exist', forged)).status).toBe(401)
  })

  it('拿 keyPrefix 当 key 用 → 401', async () => {
    const key = await mkKey()
    expect((await call('/tickets/does-not-exist', key.slice(0, 12))).status).toBe(401)
  })

  it('IP 白名单不命中 → 401（测试环境取不到来源 IP，等同不命中）', async () => {
    const key = await mkKey({ allowedIps: ['203.0.113.7'] })
    expect((await call('/tickets/does-not-exist', key)).status).toBe(401)
  })

  it('无 Authorization → 401', async () => {
    expect((await openRoutes.request('/tickets/does-not-exist')).status).toBe(401)
  })

  it('旧 WebhookConfig.secret 仍能认证（已接入的 SIEM 不断线）', async () => {
    const res = await call('/tickets/does-not-exist', LEGACY_SECRET)
    expect(res.status).toBe(404)
    expect(webhookConfigId).toBeTruthy()
  })

  it('按 key 审计：调用后 lastUsedAt / requestCount 落库', async () => {
    const key = await mkKey()
    await call('/tickets/does-not-exist', key)
    await new Promise((r) => setTimeout(r, 300))
    const row = await prisma.apiKey.findUnique({
      where: { key: hashApiKey(key) },
      select: { lastUsedAt: true, requestCount: true },
    })
    expect(row.requestCount).toBeGreaterThan(0)
    expect(row.lastUsedAt).toBeTruthy()
  })

  it('跨租户：key 只带出自己租户的 tenantId', async () => {
    const other = await prisma.tenant.create({
      data: { name: 'apikey-other ' + Date.now() },
      select: { id: true },
    })
    const ticket = await prisma.ticket.create({
      data: {
        tenantId: other.id,
        ticketNumber: 'TKT-XT-' + Date.now(),
        title: 'cross tenant',
        description: 'x',
        priority: 'P3',
        source: 'API',
      },
      select: { id: true },
    })
    const key = await mkKey()
    // 本租户的 key 查别租户的工单 → 404（被 tenantId 过滤掉），不是 200
    expect((await call(`/tickets/${ticket.id}`, key)).status).toBe(404)
    await prisma.ticket.deleteMany({ where: { tenantId: other.id } })
    await prisma.tenant.delete({ where: { id: other.id } })
  })
})
