// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

/**
 * 真库集成：攻击链自动关联（联调 GAP CHAIN-ESCALATION-SPLIT）。
 *
 * 同一实体（主机 / IP）的新告警比已有工单更紧急时仍另建单（独立 SLA / 通知），
 * 但新单要与同实体、关联时间窗内仍未结案的旧单双向 RELATES_TO，两边时间线写明原因。
 * 这里验证真库上的：租户隔离、告警重投幂等、并发风暴下不重复关联、已结案旧单不关联。
 *
 * 需要可达的 Postgres（TEST_DATABASE_URL 或 DATABASE_URL），否则整组跳过。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

let authTenantId = ''

vi.mock('../../server/lib/queue', () => {
  const fake = { add: vi.fn(async () => ({ id: 'job' })) }
  return {
    slaAttachQueue: fake, slaCheckQueue: fake, notificationQueue: fake,
    aiTriageQueue: fake, automationQueue: fake,
  }
})
vi.mock('../../server/lib/event-bus', () => ({ eventBus: { emit: vi.fn() } }))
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
let tenantA = ''
let tenantB = ''

const post = (body: unknown) =>
  app.request('/webhook/other', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

let seq = 0
const uniq = `${Date.now()}`
/** 通用格式上报：fp 区分规则（指纹），ip 是关联实体 */
const fire = (fp: string, ip: string, severity: string, over: Record<string, unknown> = {}) => ({
  alertId: `CHAIN-${uniq}-${++seq}`,
  title: `chain ${fp}`,
  severity,
  fingerprint: `${uniq}-${fp}`,
  sourceIps: [ip],
  ...over,
})

const relationsOf = (ticketId: string) =>
  prisma.ticketRelation.findMany({ where: { sourceTicketId: ticketId, relationType: 'RELATES_TO' } })
const chainTimeline = (ticketId: string) =>
  prisma.ticketTimeline.findMany({ where: { ticketId, action: 'RELATION_ADDED', metadata: { path: ['attackChain'], equals: true } } })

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
  tenantA = (await prisma.tenant.create({ data: { name: 'chain-A ' + uniq }, select: { id: true } })).id
  tenantB = (await prisma.tenant.create({ data: { name: 'chain-B ' + uniq }, select: { id: true } })).id
})

afterAll(async () => {
  if (!hasDb || !prisma) return
  const ids = [tenantA, tenantB].filter(Boolean)
  await prisma.alert.deleteMany({ where: { tenantId: { in: ids } } })
  await prisma.ticketRelation.deleteMany({ where: { sourceTicket: { tenantId: { in: ids } } } })
  await prisma.ticketTimeline.deleteMany({ where: { ticket: { tenantId: { in: ids } } } })
  await prisma.ticket.deleteMany({ where: { tenantId: { in: ids } } }).catch(() => {})
  await prisma.tenant.deleteMany({ where: { id: { in: ids } } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('攻击链自动关联（真库）', () => {
  it('爆破（P3）→ 提权（P1）另建单并与旧单双向关联；别租户同 IP 的单不被串；外传（P2）并入提权单', async () => {
    const ip = '203.0.113.10'
    // 租户 B 同一个 IP 也有一张开着的单：不能被 A 的新单关联
    authTenantId = tenantB
    const other = (await (await post(fire('b-brute', ip, 'medium'))).json()).data

    authTenantId = tenantA
    const brute = (await (await post(fire('brute', ip, 'medium'))).json()).data
    const privRes = await post(fire('priv', ip, 'critical'))
    expect(privRes.status).toBe(201)
    const priv = (await privRes.json()).data
    expect(priv.ticketId).not.toBe(brute.ticketId)
    expect(priv.chainLinkedTicketNumbers).toEqual([brute.ticketNumber])

    expect((await relationsOf(priv.ticketId)).map((r: any) => r.targetTicketId)).toEqual([brute.ticketId])
    expect((await relationsOf(brute.ticketId)).map((r: any) => r.targetTicketId)).toEqual([priv.ticketId])
    expect(await relationsOf(other.ticketId)).toHaveLength(0)

    const own = await chainTimeline(priv.ticketId)
    const old = await chainTimeline(brute.ticketId)
    expect(own.map((t: any) => t.description)).toEqual([`因同一实体 sourceIps=${ip} 的更高严重度告警自动关联 ${brute.ticketNumber}`])
    expect(old.map((t: any) => t.description)).toEqual([`因同一实体 sourceIps=${ip} 的更高严重度告警自动关联 ${priv.ticketNumber}`])

    // 外传（high → P2）不比提权单紧急：归并进最近的同实体单，不再建单、不再加关联
    const exfil = (await (await post(fire('exfil', ip, 'high'))).json()).data
    expect(exfil).toMatchObject({ correlated: true, ticketId: priv.ticketId })
    expect(await relationsOf(priv.ticketId)).toHaveLength(1)

    // 提权告警重投（同 alertId）/ 同指纹再报：都走去重，不会再写关联与时间线
    await post(fire('priv', ip, 'critical'))
    expect(await relationsOf(brute.ticketId)).toHaveLength(1)
    expect(await chainTimeline(brute.ticketId)).toHaveLength(1)
  })

  it('已结案的旧单不关联', async () => {
    const ip = '203.0.113.20'
    authTenantId = tenantA
    const low = (await (await post(fire('closed-low', ip, 'low'))).json()).data
    await prisma.ticket.update({ where: { id: low.ticketId }, data: { status: 'CLOSED' } })
    const crit = (await (await post(fire('closed-crit', ip, 'critical'))).json()).data
    expect(crit.ticketId).not.toBe(low.ticketId)
    expect(crit.chainLinkedTicketNumbers).toBeUndefined()
    expect(await relationsOf(crit.ticketId)).toHaveLength(0)
  })

  it('并发风暴：多条更紧急的告警同时到达，旧单上关联与时间线一一对应、不重复', async () => {
    const ip = '203.0.113.30'
    authTenantId = tenantA
    const low = (await (await post(fire('storm-low', ip, 'low'))).json()).data
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => post(fire(`storm-crit-${i}`, ip, 'critical')).then((r: any) => r.json()))
    )
    const newTickets = new Set(results.map((r: any) => r.data.ticketId).filter((id: string) => id !== low.ticketId))
    const rels = await relationsOf(low.ticketId)
    const tl = await chainTimeline(low.ticketId)
    // 每条关联唯一（唯一键），且都指向这批新单；旧单时间线条数与关联条数相同
    expect(new Set(rels.map((r: any) => r.targetTicketId)).size).toBe(rels.length)
    for (const r of rels) expect(newTickets.has(r.targetTicketId)).toBe(true)
    expect(tl).toHaveLength(rels.length)
    expect(rels.length).toBeGreaterThan(0)
    // 反向关联齐全
    for (const r of rels) {
      const back = await relationsOf(r.targetTicketId)
      expect(back.map((b: any) => b.targetTicketId)).toContain(low.ticketId)
    }
  })
})
