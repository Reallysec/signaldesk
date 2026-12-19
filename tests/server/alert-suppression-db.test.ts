// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

/**
 * 真库集成：建单阈值与恢复事件在并发与真实 SQL 下的行为（审查 H1 / H2 / H3 / M2）。
 *
 *  - H2 计数阈值 SQL 原子追加：30 条同指纹并发上报不丢次数，恰好建 1 张单
 *  - H2 原子追加的 SQL 在真库上跑得通，时间读回不漂（UTC 墙钟）
 *  - H1 计数阈值开着，单次 CRITICAL 立刻建单
 *  - H3 恢复事件换了接入凭据不生效；安全告警默认不接受恢复
 *
 * 需要可达的 Postgres（TEST_DATABASE_URL 或 DATABASE_URL），否则整组跳过。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

let authTenantId = ''
let apiKeyId: string | null = 'key-a'

vi.mock('../../server/lib/queue', () => {
  const fake = { add: vi.fn(async () => ({ id: 'job' })) }
  return { slaAttachQueue: fake, slaCheckQueue: fake, notificationQueue: fake, aiTriageQueue: fake, automationQueue: fake }
})
vi.mock('../../server/lib/event-bus', () => ({ eventBus: { emit: vi.fn(), on: vi.fn() } }))
vi.mock('../../server/services/notification', () => ({ triggerNotification: vi.fn() }))
vi.mock('../../server/services/automation-events', () => ({ enqueueAutomation: vi.fn(), buildTicketFacts: vi.fn(() => ({})) }))
vi.mock('../../server/services/audit', () => ({ writeAuditLog: vi.fn() }))
vi.mock('../../server/services/assignment', () => ({ autoAssignTicket: vi.fn(async () => {}) }))
vi.mock('../../server/services/soc', () => ({
  socAfterTicketCreated: vi.fn(async () => {}),
  socAfterAlertLinked: vi.fn(async () => {}),
  socAfterTicketStatusChanged: vi.fn(async () => {}),
}))
vi.mock('../../server/middleware/api-key', () => ({
  apiKeyAuth: () => async (c: any, next: any) => {
    c.set('tenantId', authTenantId)
    if (apiKeyId) c.set('apiKeyId', apiKeyId)
    await next()
  },
  requireScope: () => async (_c: any, next: any) => next(),
}))
vi.mock('../../server/middleware/rate-limit', () => ({
  rateLimiter: () => async (_c: any, next: any) => next(),
  getClientIp: () => '127.0.0.1',
}))

let prisma: any
let app: any
let tenantId = ''
let seq = 0

const post = (body: unknown, provider = 'zabbix') =>
  app.request(`/webhook/${provider}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const fire = (fp: string, over: Record<string, unknown> = {}) => ({
  alertId: `DB-${Date.now()}-${++seq}`,
  title: `db ${fp}`,
  ruleName: `rule ${fp}`,
  host: 'pay-api-01',
  severity: 'medium',
  fingerprint: `${tenantId}-${fp}`,
  ...over,
})

async function setPolicy(alertPolicy: unknown) {
  await prisma.tenant.update({ where: { id: tenantId }, data: { settings: { alertPolicy } } })
  const { clearSuppressionCacheLocal } = await import('../../server/services/alert-suppression')
  clearSuppressionCacheLocal(tenantId)
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  const { alertRoutes } = await import('../../server/routes/alerts')
  const { errorHandler } = await import('../../server/middleware/error-handler')
  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/', alertRoutes)
  app.onError(errorHandler)
  tenantId = (await prisma.tenant.create({ data: { name: 'alert-supp ' + Date.now() }, select: { id: true } })).id
  authTenantId = tenantId
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  await prisma.alert.deleteMany({ where: { tenantId } })
  await prisma.ticketRelation.deleteMany({ where: { sourceTicket: { tenantId } } })
  await prisma.ticketTimeline.deleteMany({ where: { ticket: { tenantId } } })
  await prisma.ticket.deleteMany({ where: { tenantId } }).catch(() => {})
  await prisma.notification.deleteMany({ where: { tenantId } }).catch(() => {})
  await prisma.maintenanceWindow.deleteMany({ where: { tenantId } }).catch(() => {})
  await prisma.user.deleteMany({ where: { tenantId } }).catch(() => {})
  await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('H2 计数阈值原子计数', () => {
  it('30 条同指纹并发上报：次数不丢，恰好 1 张单', async () => {
    await setPolicy({ countThreshold: { enabled: true, count: 5, windowMinutes: 10 } })
    const results = await Promise.all(Array.from({ length: 30 }, () => post(fire('storm'))))
    // 并发撞部分唯一索引的极少数请求按约定回 500 让来源重试；其余都成功
    const ok = results.filter((r: Response) => r.status < 300).length
    expect(ok).toBeGreaterThanOrEqual(25)

    const alerts = await prisma.alert.findMany({ where: { tenantId, fingerprint: `${tenantId}-storm` } })
    expect(alerts).toHaveLength(1)
    expect(alerts[0].ticketId).not.toBeNull()
    expect(alerts[0].suppressReason).toBeNull()
    const tickets = await prisma.ticket.count({ where: { tenantId, alertFingerprint: `${tenantId}-storm` } })
    expect(tickets).toBe(1)
  })

  it('提交顺序与 now 先后相反（排队等锁/连接池）：攒够次数的那次仍判放行', async () => {
    // 确定性复现并发风暴里的乱序：后取 now 的请求先提交原子追加。
    // 修复前每次都只数到 ≤ 自己 now 的记录（0~1 条），5 次全判压制，风暴一张单都不建
    await setPolicy({ countThreshold: { enabled: true, count: 5, windowMinutes: 10 } })
    const first: any = await (await post(fire('reorder'))).json()
    expect(first.data).toMatchObject({ suppressed: true, suppressReason: 'COUNT_THRESHOLD' })
    const row = await prisma.alert.findFirst({ where: { tenantId, fingerprint: `${tenantId}-reorder` } })
    const { appendOccurrenceAtomic, loadSuppressionContext, decideOrAllow } = await import('../../server/services/alert-suppression')
    const base = Date.now()
    const facts = { provider: 'zabbix', sourcePlatform: 'ZABBIX', severity: 'MEDIUM', fingerprint: row.fingerprint, ruleName: '',
      hostnames: [], sourceIps: [], destIps: [], tags: [], mitreTactics: [], mitreTechniques: [] }
    const decisions = []
    for (const offset of [4000, 3000, 2000, 1000]) {
      const now = new Date(base + offset - 4000)
      const recent = await appendOccurrenceAtomic(tenantId, row.id, now, 5)
      expect(recent).toHaveLength(Math.min(5, decisions.length + 2))
      decisions.push(decideOrAllow(await loadSuppressionContext(tenantId, now), facts, recent, now))
    }
    // 第 5 次（含首次入库那条）提交时库里已有 5 条窗口内的记录 → 放行
    expect(decisions.slice(0, 3).every((d) => d?.reason === 'COUNT_THRESHOLD')).toBe(true)
    expect(decisions[3]).toBeNull()
  })

  it('原子追加只留最近 count 条，时间读回不漂', async () => {
    await setPolicy({ countThreshold: { enabled: true, count: 3, windowMinutes: 10 } })
    const before = Date.now()
    const first: any = await (await post(fire('seq'))).json()
    expect(first.data).toMatchObject({ suppressed: true, suppressReason: 'COUNT_THRESHOLD' })
    const second: any = await (await post(fire('seq'))).json()
    expect(second.data).toMatchObject({ suppressed: true, suppressReason: 'COUNT_THRESHOLD' })
    const row = await prisma.alert.findFirst({ where: { tenantId, fingerprint: `${tenantId}-seq` } })
    expect(row.recentOccurrences).toHaveLength(2)
    for (const d of row.recentOccurrences) {
      expect(d.getTime()).toBeGreaterThanOrEqual(before - 1000)
      expect(d.getTime()).toBeLessThanOrEqual(Date.now() + 1000)
    }
    const third = await post(fire('seq'))
    expect(third.status).toBe(201)
    const after = await prisma.alert.findFirst({ where: { tenantId, fingerprint: `${tenantId}-seq` } })
    expect(after.ticketId).not.toBeNull()
  })
})

describe.skipIf(!hasDb)('H1 / H3', () => {
  it('计数阈值开着，单次 CRITICAL 立刻建单', async () => {
    await setPolicy({ countThreshold: { enabled: true, count: 5, windowMinutes: 10 } })
    const res: any = await (await post(fire('crit', { severity: 'critical' }))).json()
    expect(res.data.ticketId).toBeTruthy()
  })

  it('恢复事件换了接入凭据不生效；同凭据生效', async () => {
    await setPolicy({})
    apiKeyId = 'key-a'
    await post(fire('rec'))
    apiKeyId = 'key-b'
    const forged: any = await (await post(fire('rec', { status: 'resolved' }))).json()
    expect(forged.data).toEqual({ recovery: true, recovered: false })
    expect(forged.data.fingerprint).toBeUndefined()
    apiKeyId = 'key-a'
    const ok: any = await (await post(fire('rec', { status: 'resolved' }))).json()
    expect(ok.data).toMatchObject({ recovered: true })
    const row = await prisma.alert.findFirst({ where: { tenantId, fingerprint: `${tenantId}-rec` } })
    expect(row).toMatchObject({ status: 'RESOLVED', resolvedBy: 'system:recovered', ingestKeyId: 'key-a' })
  })

  it('别的来源发的同指纹恢复事件不生效', async () => {
    await post(fire('src'))
    const other: any = await (await post(fire('src', { status: 'resolved' }), 'cloudwatch')).json()
    expect(other.data).toMatchObject({ recovered: false })
  })

  it('安全告警（带 MITRE）默认不接受恢复事件', async () => {
    await post(fire('sec', { mitreTactics: ['TA0006'] }))
    const res: any = await (await post(fire('sec', { status: 'resolved' }))).json()
    expect(res.data).toEqual({ recovery: true, recovered: false })
  })
})

describe.skipIf(!hasDb)('H 窗口期内严重度升级，结束摘要必须包含', () => {
  it('MEDIUM 被窗口压 → 同指纹升到 CRITICAL 仍被压 → 窗口结束后的摘要里有它', async () => {
    await setPolicy({})
    const mgr = `sup-mgr-${Date.now()}`
    await prisma.user.create({ data: { tenantId, username: mgr, email: `${mgr}@sup.test`, password: 'x', name: 'Mgr', role: 'SOC_MANAGER' } })
    const win = await prisma.maintenanceWindow.create({
      data: {
        tenantId, name: '升级用例窗口', matcher: { hosts: ['pay-api-up'] }, timezone: 'UTC',
        startsAt: new Date(Date.now() - 3_600_000), endsAt: new Date(Date.now() + 3_600_000),
      },
    })
    const { clearSuppressionCacheLocal } = await import('../../server/services/alert-suppression')
    clearSuppressionCacheLocal(tenantId)

    const first: any = await (await post(fire('up', { host: 'pay-api-up', severity: 'medium' }))).json()
    expect(first.data).toMatchObject({ suppressed: true, suppressReason: 'MAINTENANCE' })
    const second: any = await (await post(fire('up', { host: 'pay-api-up', severity: 'critical' }))).json()
    expect(second.data).toMatchObject({ suppressed: true, suppressReason: 'MAINTENANCE' })
    const row = await prisma.alert.findFirst({ where: { tenantId, fingerprint: `${tenantId}-up` } })
    expect(row.severity).toBe('CRITICAL')
    // 降级的上报不把严重度拉回去
    await post(fire('up', { host: 'pay-api-up', severity: 'low' }))
    expect((await prisma.alert.findFirst({ where: { id: row.id } })).severity).toBe('CRITICAL')

    // 窗口结束（结束时刻要晚于上面几次压制：摘要只报 (游标, 结束] 之间被压的）
    await prisma.maintenanceWindow.update({ where: { id: win.id }, data: { endsAt: new Date() } })
    const { sweepSuppressionSummaries } = await import('../../server/services/alert-suppression-summary')
    const res = await sweepSuppressionSummaries(new Date(Date.now() + 1000))
    expect(res.sent).toBeGreaterThanOrEqual(1)
    const notes = await prisma.notification.findMany({ where: { tenantId, title: { contains: '升级用例窗口' } } })
    expect(notes.length).toBe(1)
    expect(notes[0].message).toContain('[CRITICAL]')
    await prisma.notification.deleteMany({ where: { tenantId } })
    await prisma.maintenanceWindow.deleteMany({ where: { tenantId } })
    await prisma.user.deleteMany({ where: { tenantId } })
  })
})

describe.skipIf(!hasDb)('超深超宽报文真实写库', () => {
  it('1 万层嵌套 + 20 万元素数组带 NUL：201，rawPayload 截到上限写进 Postgres，建单不爆栈', async () => {
    await setPolicy({})
    // 手工拼报文：测试侧 JSON.stringify 递归 1 万层在 Node 20 默认栈上会先爆
    const DEPTH = 10_000
    const deep = '{"d":'.repeat(DEPTH) + '"leaf\\u0000"' + '}'.repeat(DEPTH)
    const wide = '[' + Array.from({ length: 200_000 }, (_, i) => (i % 1000 === 0 ? '"v\\u0000"' : '"v"')).join(',') + ']'
    const head = JSON.stringify(fire('deep', { title: 'deep one' })).slice(0, -1)
    const res = await app.request('/webhook/zabbix', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: `${head},"extra":{"wide":${wide},"deep":${deep}}}`,
    })
    expect(res.status).toBe(201)
    const alert = await prisma.alert.findFirst({ where: { tenantId, fingerprint: `${tenantId}-deep` } })
    expect(alert.tags).toContain('payload:truncated')
    expect(alert.ticketId).not.toBeNull()
    const raw = JSON.stringify(alert.rawPayload)
    expect(raw).toContain('已截断')
    expect(raw).not.toContain('\\u0000')
    expect(alert.rawPayload.extra.wide).toHaveLength(200_000)
  })
})
