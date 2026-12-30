// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

/**
 * 真库集成：告警状态与工单生命周期的联动（评审 #1 / #10 / #11 / #12）。
 *
 *  - #1  工单结案连带处置名下的活跃告警；之后同指纹再次触发建新单、与前序工单关联；
 *        重开工单把连带处置的告警翻回活跃（已有新活跃告警的跳过）
 *  - #11 同一行重投撞 alertId 唯一键 → 幂等 200（要真库才知道 Prisma 给的 meta.target 形态）
 *  - #12 告警 RESOLVED → NEW 撞部分唯一索引 → 409，并清掉 resolvedAt
 *
 * 需要可达的 Postgres（TEST_DATABASE_URL 或 DATABASE_URL），否则整组跳过。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

let authTenantId = ''
let authUserId = ''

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
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', authTenantId)
    c.set('user', { userId: authUserId, name: 'Analyst', role: 'OPS_ADMIN', tenantId: authTenantId })
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let app: any
let changeTicketStatus: any
let tenantId = ''

const post = (body: unknown) =>
  app.request('/webhook/other', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const req = (path: string, method: string, body?: unknown) =>
  app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })

let seq = 0
/** 通用格式的一次上报；fp 相同即同指纹，alertId 每次不同（除非显式给） */
const fire = (fp: string, over: Record<string, unknown> = {}) => ({
  alertId: `ALT-${Date.now()}-${++seq}`,
  title: `lifecycle ${fp}`,
  severity: 'high',
  fingerprint: `${tenantId}-${fp}`,
  ...over,
})

async function loadTicket(id: string) {
  return prisma.ticket.findFirst({ where: { id, tenantId } })
}

async function setStatus(ticketId: string, status: string) {
  const t = await loadTicket(ticketId)
  // 人工关单必须带结案码；非终态目标会忽略它
  return changeTicketStatus(tenantId, { userId: authUserId, name: 'Analyst' }, t, status, {
    closure: { code: 'TRUE_POSITIVE' },
  })
}

/** NEW → IN_PROGRESS → RESOLVED */
async function resolve(ticketId: string) {
  expect((await setStatus(ticketId, 'IN_PROGRESS')).ok).toBe(true)
  expect((await setStatus(ticketId, 'RESOLVED')).ok).toBe(true)
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ changeTicketStatus } = await import('../../server/services/ticket-lifecycle'))
  const { alertRoutes } = await import('../../server/routes/alerts')
  const { errorHandler } = await import('../../server/middleware/error-handler')
  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/', alertRoutes)
  app.onError(errorHandler)

  tenantId = (await prisma.tenant.create({ data: { name: 'alert-lc ' + Date.now() }, select: { id: true } })).id
  authTenantId = tenantId
  const n = `alc-${Date.now()}`
  authUserId = (await prisma.user.create({
    data: { tenantId, username: n, email: `${n}@alc.test`, password: 'x', name: 'Analyst', role: 'OPS_ADMIN' },
    select: { id: true },
  })).id
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  await prisma.alert.deleteMany({ where: { tenantId } })
  await prisma.ticketRelation.deleteMany({ where: { sourceTicket: { tenantId } } })
  await prisma.ticketTimeline.deleteMany({ where: { ticket: { tenantId } } })
  await prisma.ticketSurvey.deleteMany({ where: { tenantId } }).catch(() => {})
  await prisma.ticket.deleteMany({ where: { tenantId } }).catch(() => {})
  await prisma.user.deleteMany({ where: { tenantId } }).catch(() => {})
  await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('#1 工单结案连带处置告警，复发建新单', () => {
  it('结案：活跃告警 → RESOLVED（系统标记），误报 / 分析员已处置的与 SIEM 回写字段不动', async () => {
    const first = await (await post(fire('cascade'))).json()
    const ticketId = first.data.ticketId
    const active = first.data.alertId

    // 同一张单再挂两条：分析员标的误报、分析员已处置（带 SIEM 回写痕迹）
    const mk = (tag: string, status: string, extra: any = {}) =>
      prisma.alert.create({
        data: {
          tenantId, alertId: `ALC-${tag}-${Date.now()}`, externalAlertId: `ALC-${tag}-${Date.now()}`,
          title: tag, fingerprint: `${tenantId}-${tag}`, severity: 'LOW', sourcePlatform: 'OTHER',
          status, alertTime: new Date(), ticketId, resolvedBy: status === 'NEW' ? null : authUserId, ...extra,
        },
      })
    const fp = await mk('fp', 'FALSE_POSITIVE', { resolvedAt: new Date('2026-01-01') })
    const done = await mk('done', 'CLOSED', { resolvedAt: new Date('2026-01-02') })
    await prisma.alert.update({ where: { id: active }, data: { closedInSiem: true, siemCloseError: 'keep-me' } })

    await resolve(ticketId)

    const a = await prisma.alert.findUnique({ where: { id: active } })
    expect(a.status).toBe('RESOLVED')
    expect(a.resolvedBy).toBe('system:ticket-closed')
    expect(a.resolvedAt).toBeInstanceOf(Date)
    expect(a.closedInSiem).toBe(true)
    expect(a.siemCloseError).toBe('keep-me')
    expect((await prisma.alert.findUnique({ where: { id: fp.id } })).status).toBe('FALSE_POSITIVE')
    const d = await prisma.alert.findUnique({ where: { id: done.id } })
    expect(d.status).toBe('CLOSED')
    expect(d.resolvedBy).toBe(authUserId)
  })

  it('结案后同指纹再次触发：新告警 + 新工单 + 双向 RELATES_TO + 两边时间线', async () => {
    const first = await (await post(fire('recur'))).json()
    await resolve(first.data.ticketId)
    expect((await setStatus(first.data.ticketId, 'CLOSED')).ok).toBe(true)
    const oldTicket = await loadTicket(first.data.ticketId)

    const res = await post(fire('recur'))
    expect(res.status).toBe(201)
    const second = (await res.json()).data
    expect(second.ticketId).not.toBe(first.data.ticketId)
    expect(second.alertId).not.toBe(first.data.alertId)
    expect(second.previousTicketNumber).toBe(oldTicket.ticketNumber)

    const rels = await prisma.ticketRelation.findMany({
      where: { OR: [{ sourceTicketId: second.ticketId }, { targetTicketId: second.ticketId }] },
    })
    expect(rels.map((r: any) => [r.sourceTicketId, r.targetTicketId, r.relationType]).sort()).toEqual(
      [
        [second.ticketId, first.data.ticketId, 'RELATES_TO'],
        [first.data.ticketId, second.ticketId, 'RELATES_TO'],
      ].sort()
    )
    const tl = await prisma.ticketTimeline.findMany({ where: { ticketId: second.ticketId } })
    expect(tl.map((t: any) => t.description)).toContain(`同一告警再次触发，前序工单 ${oldTicket.ticketNumber}`)
    const oldTl = await prisma.ticketTimeline.findMany({ where: { ticketId: first.data.ticketId } })
    expect(oldTl.some((t: any) => t.description.includes(second.ticketNumber))).toBe(true)

    // 再触发一次：并进新告警（去重），不再建单
    const third = (await (await post(fire('recur'))).json()).data
    expect(third).toMatchObject({ deduplicated: true, id: second.alertId, ticketId: second.ticketId })
  })

  it.each([
    ['不带执行信息', () => ({})],
    ['带执行时间', (n: number) => ({ ctx: { execution_time: `2026-12-30T10:0${n}:00Z` } })],
  ])('ELK Watcher（%s）：处置后同一 watch 再次触发，建新告警与新工单', async (name, extra) => {
    const send = async (n: number) => {
      const res = await app.request('/webhook/elk', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ watch_id: `${tenantId}-${name}`, severity: 'high', ...extra(n) }),
      })
      return { status: res.status, data: (await res.json()).data }
    }
    const first = await send(1)
    expect(first.status).toBe(201)
    // 未处置时再次触发：并进同一条
    expect((await send(2)).data).toMatchObject({ deduplicated: true, id: first.data.alertId })

    await resolve(first.data.ticketId)
    const again = await send(3)
    expect(again.status).toBe(201)
    expect(again.data.ticketId).not.toBe(first.data.ticketId)

    // 同一次执行在处置后重投：能认出来的回 duplicate，不再建单
    if (name === '带执行时间') {
      await resolve(again.data.ticketId)
      expect(await send(3)).toMatchObject({ status: 200, data: { duplicate: true, id: again.data.alertId } })
    }
  })

  describe('ELK Watcher 命中多台主机', () => {
    const elk = async (watch: string, hosts: string[], over: Record<string, unknown> = {}) => {
      const res = await app.request('/webhook/elk', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          watch_id: `${tenantId}-${watch}`,
          sd_class: 'ops',
          severity: 'high',
          metadata: { name: watch },
          ctx: { payload: { hits: { hits: hosts.map((name) => ({ _source: { host: { name } } })) } } },
          ...over,
        }),
      })
      return (await res.json()).data
    }
    const recover = (watch: string, hosts: string[]) => elk(watch, hosts, { status: 'resolved' })
    const statusOf = async (id: string) => (await prisma.alert.findUnique({ where: { id } })).status

    it('各主机各建告警；带主机的恢复只恢复那台，不带主机的恢复整条规则，且不误伤名字相近的规则', async () => {
      const a = await elk('multi_w', ['mh-a'])
      const b = await elk('multi_w', ['mh-b'])
      const c = await elk('multi_w', ['mh-c'])
      // 前缀相同、以及 LIKE 里 _ 会当通配符的两种相近名字
      const near = await elk('multi_w-2', ['mh-d'])
      const wild = await elk('multiXw', ['mh-e'])
      expect(new Set([a, b, c, near, wild].map((x) => x.ticketId)).size).toBe(5)

      expect(await recover('multi_w', ['mh-a'])).toMatchObject({ recovered: true, alertId: a.alertId })
      expect(await statusOf(a.alertId)).toBe('RESOLVED')
      expect(await statusOf(b.alertId)).toBe('NEW')

      expect(await recover('multi_w', [])).toMatchObject({ recovery: true, recovered: true })
      expect(await statusOf(b.alertId)).toBe('RESOLVED')
      expect(await statusOf(c.alertId)).toBe('RESOLVED')
      expect(await statusOf(near.alertId)).toBe('NEW')
      expect(await statusOf(wild.alertId)).toBe('NEW')
      expect(await recover('multi_w', [])).toEqual({ recovery: true, recovered: false })
    })

    it('恢复报文覆盖了全部主机时，规则级告警也恢复', async () => {
      const a = await elk('cover', ['cv-a', 'cv-b'])
      expect(await recover('cover', ['cv-b', 'cv-a'])).toMatchObject({ recovered: true, alertId: a.alertId })
    })

    it('恢复报文里有认不出的字段（可能是主机）时，不关其他主机的告警', async () => {
      const a = await elk('odd', ['od-a'])
      for (const over of [
        { ctx: undefined, host: 'od-z' },
        { ctx: { hostname: 'od-z' } },
        { ctx: { payload: { hits: { hits: [{ _source: { agent: { name: 'od-z' } } }] } } } },
      ]) {
        expect(await elk('odd', [], { status: 'resolved', ...over })).toEqual({ recovery: true, recovered: false })
      }
      expect(await statusOf(a.alertId)).toBe('NEW')
      // 最简报文：只有规则号与状态，确定不带主机
      expect(await elk('odd', [], { status: 'resolved', ctx: undefined })).toMatchObject({ recovered: true })
    })

    it('一份报文多台主机：再次触发新增的主机写进工单时间线，没有新增就不写', async () => {
      const first = await elk('batch', ['bt-a', 'bt-b'])
      const added = async () =>
        (await prisma.ticketTimeline.findMany({ where: { ticketId: first.ticketId, action: 'ALERT_ENTITIES_ADDED' } }))
          .map((t: any) => t.description)
      expect(await elk('batch', ['bt-b', 'bt-a'])).toMatchObject({ deduplicated: true, id: first.alertId })
      expect(await added()).toEqual([])
      await elk('batch', ['bt-a', 'bt-b', 'bt-c'])
      expect(await added()).toEqual([expect.stringMatching(/bt-c/)])
      expect((await added())[0]).not.toContain('bt-a')

      // 恢复没覆盖全部主机时，还有别的主机没恢复，整条告警不能关
      expect(await recover('batch', ['bt-a'])).toEqual({ recovery: true, recovered: false })
      expect(await recover('batch', ['bt-a', 'bt-b'])).toEqual({ recovery: true, recovered: false })
      expect(await statusOf(first.alertId)).toBe('NEW')
      expect(await recover('batch', [])).toMatchObject({ recovered: true, alertId: first.alertId })
    })
  })

  it('重开工单：连带处置的告警翻回 NEW 并清掉 resolvedAt，之后同指纹并回这张单', async () => {
    const first = (await (await post(fire('reopen'))).json()).data
    await resolve(first.ticketId)
    expect((await setStatus(first.ticketId, 'REOPENED')).ok).toBe(true)

    const a = await prisma.alert.findUnique({ where: { id: first.alertId } })
    expect(a.status).toBe('NEW')
    expect(a.resolvedAt).toBeNull()
    expect(a.resolvedBy).toBeNull()

    const again = (await (await post(fire('reopen'))).json()).data
    expect(again).toMatchObject({ deduplicated: true, id: first.alertId, ticketId: first.ticketId })
  })

  it('重开工单：同指纹已因复发另建活跃告警时，旧告警保持已处置（不撞唯一索引、重开照常成功）', async () => {
    const first = (await (await post(fire('reopen2'))).json()).data
    await resolve(first.ticketId)
    const second = (await (await post(fire('reopen2'))).json()).data
    expect(second.ticketId).not.toBe(first.ticketId)

    expect((await setStatus(first.ticketId, 'REOPENED')).ok).toBe(true)
    expect((await prisma.alert.findUnique({ where: { id: first.alertId } })).status).toBe('RESOLVED')
    expect((await prisma.alert.findUnique({ where: { id: second.alertId } })).status).toBe('NEW')
  })

  it('存量数据：活跃告警挂着已结案工单（修复前结的案）→ 下次触发补处置并建新单', async () => {
    const first = (await (await post(fire('legacy'))).json()).data
    // 模拟修复前的结案：只改工单，不动告警
    await prisma.ticket.update({ where: { id: first.ticketId }, data: { status: 'CLOSED' } })
    const res = await post(fire('legacy'))
    expect(res.status).toBe(201)
    const second = (await res.json()).data
    expect(second.ticketId).not.toBe(first.ticketId)
    const old = await prisma.alert.findUnique({ where: { id: first.alertId } })
    expect(old.status).toBe('RESOLVED')
    expect(old.occurrenceCount).toBe(1)
  })
})

describe.skipIf(!hasDb)('#10 孤儿告警自愈', () => {
  it('活跃告警 ticketId 为空（上次建单失败）→ 下次触发补建工单', async () => {
    const orphan = await prisma.alert.create({
      data: {
        tenantId, alertId: `ALC-orphan-${Date.now()}`, externalAlertId: `ALC-orphan-${Date.now()}`,
        title: 'orphan', fingerprint: `${tenantId}-orphan`, severity: 'HIGH', sourcePlatform: 'OTHER',
        status: 'NEW', alertTime: new Date(),
      },
    })
    const res = await post(fire('orphan'))
    expect(res.status).toBe(201)
    const body = (await res.json()).data
    expect(body.alertId).toBe(orphan.id)
    const a = await prisma.alert.findUnique({ where: { id: orphan.id } })
    expect(a.ticketId).toBe(body.ticketId)
    expect(a.occurrenceCount).toBe(2)
  })
})

describe.skipIf(!hasDb)('#11 同一行重投', () => {
  it('原告警已处置后重投同一 alertId：幂等 200，不建单、不 500', async () => {
    const body = fire('resend', { alertId: `ALT-resend-${Date.now()}` })
    const first = (await (await post(body)).json()).data
    await resolve(first.ticketId)
    const tickets = await prisma.ticket.count({ where: { tenantId } })

    const res = await post(body)
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ id: first.alertId, duplicate: true, ticketId: first.ticketId })
    expect(await prisma.ticket.count({ where: { tenantId } })).toBe(tickets)
  })
})

describe.skipIf(!hasDb)('#12 告警重新打开', () => {
  it('RESOLVED → NEW：清掉 resolvedAt / resolvedBy', async () => {
    const first = (await (await post(fire('patch-ok'))).json()).data
    expect((await req(`/${first.alertId}`, 'PATCH', { status: 'RESOLVED' })).status).toBe(200)
    const res = await req(`/${first.alertId}`, 'PATCH', { status: 'NEW' })
    expect(res.status).toBe(200)
    const a = (await res.json()).data
    expect(a.status).toBe('NEW')
    expect(a.resolvedAt).toBeNull()
    expect(a.resolvedBy).toBeNull()
  })

  it('同指纹已有活跃告警：单条 409（不再 500），批量跳过', async () => {
    const first = (await (await post(fire('patch-409'))).json()).data
    expect((await req(`/${first.alertId}`, 'PATCH', { status: 'RESOLVED' })).status).toBe(200)
    await post(fire('patch-409')) // 复发，新建活跃告警
    const res = await req(`/${first.alertId}`, 'PATCH', { status: 'NEW' })
    expect(res.status).toBe(409)

    const bulk = (await (await req('/bulk', 'POST', { ids: [first.alertId], status: 'NEW' })).json()).data
    expect(bulk).toMatchObject({ updated: 0, skipped: 1 })
    expect((await prisma.alert.findUnique({ where: { id: first.alertId } })).status).toBe('RESOLVED')
  })
})
