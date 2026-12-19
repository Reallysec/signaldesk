// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * webhook 路由里与 ES 回写 / 认领相关的三处（Splunk 10.4 + ES 8.7 联调发现的缺陷）：
 *  - D2 同规则同主机重复触发去重进已有告警：这次触发的 notable 引用要追加进 siemRefs，
 *    而不是只靠被覆盖的 rawPayload（externalAlertId 还是第一次的 sid）
 *  - D5 告警并入已有工单（去重 / 关联归并）：要通知 SOC 钩子，让 connectors 模块认领新 notable
 *  - D7 Copilot 推来的工单：工单描述以完整报告开头
 */
const h = vi.hoisted(() => ({
  existing: null as any,
  created: [] as any[],
  updates: [] as any[],
  updateManys: [] as any[],
  raw: [] as Array<{ sql: string; values: unknown[] }>,
  tickets: [] as any[],
  parent: null as any,
  sibling: null as any,
  linked: [] as unknown[][],
  /** 按 id 查到的工单（去重时判断工单是否已结案、复发时找前序工单） */
  ticketById: {} as Record<string, any>,
  /** 同指纹、已挂工单的上一条告警（复发关联用） */
  prev: null as any,
  /** 按 alertId 查到的已有告警（重投幂等用） */
  dupById: null as any,
  /** alert.create 抛出的错误（模拟撞唯一约束 / 建单失败） */
  createError: null as any,
  ticketCreateError: null as any,
  /** 建单事务里认领告警的命中数（0 = 并发补建输了） */
  claimCount: 1,
  relations: [] as any[],
  timelines: [] as any[],
  txRolledBack: 0,
  /** 攻击链：同实体时间窗内的告警（只带 ticketId）、这些工单里未结案的、各自已有的 RELATES_TO 数 */
  chainSiblings: [] as any[],
  chainTickets: [] as any[],
  chainCounts: {} as Record<string, number>,
  chainQueries: [] as any[],
  /** appendSiemRef 里锁工单行的查询、刷新工单 updatedAt 的调用，以及三步的先后 */
  locks: [] as Array<{ sql: string; values: unknown[] }>,
  ticketTouches: [] as any[],
  order: [] as string[],
}))

vi.mock('../../server/lib/prisma', () => {
  const prisma: any = {
    alert: {
      findFirst: vi.fn(async (args: any) => {
        const w = args.where ?? {}
        if (w.OR) return h.dupById
        if (w.fingerprint && w.status) return h.existing
        if (w.fingerprint) return h.prev
        if (w.id && !w.receivedAt) return { ticketId: 'tk-winner', ticketNumber: 'TKT-W' }
        return h.sibling
      }),
      create: vi.fn(async (args: any) => {
        if (h.createError) throw h.createError
        h.created.push(args.data)
        return { id: 'al-new', ...args.data }
      }),
      update: vi.fn(async (args: any) => {
        h.updates.push(args)
        return {}
      }),
      updateMany: vi.fn(async (args: any) => {
        h.updateManys.push(args)
        return { count: args.where?.ticketId === null ? h.claimCount : 1 }
      }),
      // 同实体时间窗内的告警：归并取第一条、攻击链取全部（同一次查询）
      findMany: vi.fn(async (args: any) => {
        h.chainQueries.push(args)
        return h.chainSiblings.length ? h.chainSiblings : h.sibling ? [h.sibling] : []
      }),
    },
    ticket: {
      findFirst: vi.fn(async (args: any) => (args.where?.status ? h.parent : h.ticketById[args.where?.id] ?? null)),
      create: vi.fn(async (args: any) => {
        if (h.ticketCreateError) throw h.ticketCreateError
        h.tickets.push(args.data)
        return { id: 'tk-new', ...args.data }
      }),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(async (args: any) => {
        h.order.push('touch')
        h.ticketTouches.push(args)
        return { count: 1 }
      }),
      findMany: vi.fn(async (args: any) => {
        h.chainQueries.push(args)
        return h.chainTickets.filter((t) => args.where.id.in.includes(t.id))
      }),
    },
    ticketRelation: {
      createMany: vi.fn(async (args: any) => {
        h.relations.push(...args.data)
        return { count: args.data.length }
      }),
      groupBy: vi.fn(async (args: any) =>
        args.where.sourceTicketId.in
          .filter((id: string) => h.chainCounts[id])
          .map((id: string) => ({ sourceTicketId: id, _count: { _all: h.chainCounts[id] } }))
      ),
    },
    ticketTimeline: {
      create: vi.fn(async (args: any) => {
        h.timelines.push(args.data)
        return {}
      }),
      createMany: vi.fn(async (args: any) => {
        h.timelines.push(...args.data)
        return { count: args.data.length }
      }),
    },
    webhookConfig: { update: vi.fn(async () => ({})) },
    $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      h.order.push('raw')
      h.raw.push({ sql: strings.join('?'), values })
      return 1
    }),
    // appendSiemRef 先锁工单行（FOR NO KEY UPDATE），再追加引用、再刷新工单 updatedAt
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      h.order.push('lock')
      h.locks.push({ sql: strings.join('?'), values })
      return []
    }),
    // 交互式事务：tx 就是同一个 mock；抛错时把事务里记下的副作用撤掉，模拟回滚
    $transaction: vi.fn(async (fn: any) => {
      const snap = { tickets: h.tickets.length, relations: h.relations.length, timelines: h.timelines.length }
      try {
        return await fn(prisma)
      } catch (err) {
        h.tickets.length = snap.tickets
        h.relations.length = snap.relations
        h.timelines.length = snap.timelines
        h.txRolledBack++
        throw err
      }
    }),
  }
  return { prisma }
})
vi.mock('../../server/lib/queue', () => ({ slaAttachQueue: { add: vi.fn(async () => ({})) } }))
vi.mock('../../server/lib/ticket-number', () => ({ generateTicketNumber: vi.fn(async () => 'TKT-NEW') }))
vi.mock('../../server/lib/event-bus', () => ({ eventBus: { emit: vi.fn() } }))
vi.mock('../../server/services/notification', () => ({ triggerNotification: vi.fn() }))
vi.mock('../../server/services/automation-events', () => ({ enqueueAutomation: vi.fn(), buildTicketFacts: vi.fn(() => ({})) }))
vi.mock('../../server/services/audit', () => ({ writeAuditLog: vi.fn() }))
vi.mock('../../server/services/ticket-lifecycle', () => ({
  afterTicketCreated: vi.fn(async () => {}),
  afterAlertLinked: vi.fn((...args: unknown[]) => h.linked.push(args)),
}))
vi.mock('../../server/middleware/api-key', () => ({
  apiKeyAuth: () => async (c: any, next: any) => {
    c.set('tenantId', 't1')
    await next()
  },
  requireScope: () => async (_c: any, next: any) => next(),
}))
vi.mock('../../server/middleware/rate-limit', () => ({
  rateLimiter: () => async (_c: any, next: any) => next(),
  getClientIp: () => '127.0.0.1',
}))
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (_c: any, next: any) => next(),
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const { alertRoutes } = await import('../../server/routes/alerts')

const SID1 = 'scheduler__admin__SplunkEnterpriseSecuritySuite__RMD5abc_at_1792511820_218'
const SID2 = 'scheduler__admin__SplunkEnterpriseSecuritySuite__RMD5abc_at_1792511880_219'
const fire = (sid: string, over: Record<string, unknown> = {}) => ({
  sid,
  search_name: 'E2E Chain - Digest Excessive Failed Logins',
  result: { _time: '1792511821', host: 'chain-d1', src: '185.220.101.9', urgency: 'high', ...over },
})
const post = (body: unknown) =>
  alertRoutes.request('/webhook/splunk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

beforeEach(() => {
  h.existing = null
  h.created = []
  h.updates = []
  h.updateManys = []
  h.raw = []
  h.tickets = []
  h.parent = null
  h.sibling = null
  h.linked = []
  h.ticketById = { 'tk-1': { id: 'tk-1', ticketNumber: 'TKT-1', status: 'IN_PROGRESS' } }
  h.prev = null
  h.dupById = null
  h.createError = null
  h.ticketCreateError = null
  h.claimCount = 1
  h.relations = []
  h.timelines = []
  h.txRolledBack = 0
  h.chainSiblings = []
  h.chainTickets = []
  h.chainCounts = {}
  h.chainQueries = []
  h.locks = []
  h.ticketTouches = []
  h.order = []
})

describe('D2 新建告警记下第一条 Splunk 引用', () => {
  it('siemRefs = [这次触发的 sid + 实体快照]', async () => {
    const res = await post(fire(SID1))
    expect(res.status).toBe(201)
    expect(h.created[0].siemRefs).toEqual([
      { sid: SID1, at: new Date(1792511821000).toISOString(), row: { src: '185.220.101.9', host: 'chain-d1' } },
    ])
  })
})

describe('D2 + D5 重复触发去重进已有告警', () => {
  const existing = () => ({
    id: 'al-1',
    tenantId: 't1',
    externalAlertId: `${SID1}-0123456789ab`,
    rawPayload: fire(SID1),
    alertTime: new Date(1792511821000),
    occurrenceCount: 1,
    // 与这次上报（urgency high）同级：不触发严重度升级那条 SQL，h.raw 里只看 siemRefs 追加
    severity: 'HIGH',
    ticketId: 'tk-1',
    ticketNumber: 'TKT-1',
    siemRefs: [],
  })

  it('这次触发的 sid 原子追加进 siemRefs（带上限、带租户、同一条不重复），并通知并入钩子', async () => {
    h.existing = existing()
    const res = await post(fire(SID2, { _time: '1792511881' }))
    const body = await res.json()
    expect(body.data).toMatchObject({ deduplicated: true, ticketNumber: 'TKT-1' })

    expect(h.raw).toHaveLength(1)
    const { sql, values } = h.raw[0]
    expect(sql).toContain('UPDATE "Alert" SET "siemRefs"')
    expect(sql).toContain('"tenantId" =')
    expect(sql).toContain('@>')
    expect(values).toContain(200)
    expect(values).toContain('al-1')
    expect(values).toContain('t1')
    const add = JSON.parse(values[1] as string)
    expect(add).toEqual([{ sid: SID2, at: new Date(1792511881000).toISOString(), row: { src: '185.220.101.9', host: 'chain-d1' } }])
    // 老告警（siemRefs 空）先补上第一次触发的引用
    const seed = JSON.parse(values[0] as string)
    expect(seed.map((r: any) => r.sid)).toEqual([SID1])

    // 同一个事务里先锁工单行、再追加、再刷新工单 updatedAt（与结案 / 软删同一加锁顺序，见 appendSiemRef）
    expect(h.order).toEqual(['lock', 'raw', 'touch'])
    expect(h.locks[0].sql).toContain('FOR NO KEY UPDATE')
    expect(h.locks[0].values).toEqual(['tk-1', 't1'])
    expect(h.ticketTouches).toEqual([{ where: { id: 'tk-1', tenantId: 't1' }, data: { updatedAt: expect.any(Date) } }])

    expect(h.linked).toEqual([['t1', 'tk-1', 'al-1']])
  })

  it('非 Splunk 的重复上报：不写 siemRefs，照样通知并入钩子', async () => {
    h.existing = { ...existing(), externalAlertId: 'Z-1', rawPayload: {} }
    await alertRoutes.request('/webhook/zabbix', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'CPU', host: 'web-1', rule_name: 'cpu' }),
    })
    expect(h.raw).toHaveLength(0)
    expect(h.linked).toEqual([['t1', 'tk-1', 'al-1']])
  })
})

describe('D5 关联归并进已有工单', () => {
  it('同主机另一条规则归并：通知并入钩子（建单时的认领任务早跑完了）', async () => {
    h.sibling = { id: 'al-0', ticketId: 'tk-1' }
    h.parent = { id: 'tk-1', ticketNumber: 'TKT-1', priority: 'P2', status: 'IN_PROGRESS' }
    const res = await post(fire(SID2, { host: 'chain-m' }))
    const body = await res.json()
    expect(body.data).toMatchObject({ correlated: true, ticketId: 'tk-1' })
    expect(h.linked).toEqual([['t1', 'tk-1', 'al-new']])
  })
})

describe('攻击链：更紧急的告警另建单，并与同实体未结案的旧单自动关联', () => {
  // 同主机的旧单是 P3，这次 critical → P1，比旧单紧急，不归并、另建单
  const setup = () => {
    h.sibling = { id: 'al-0', ticketId: 'tk-1' }
    h.parent = { id: 'tk-1', ticketNumber: 'TKT-1', priority: 'P3', status: 'IN_PROGRESS' }
    h.chainSiblings = [{ ticketId: 'tk-1' }, { ticketId: 'tk-1' }]
    h.chainTickets = [{ id: 'tk-1', ticketNumber: 'TKT-1', priority: 'P3' }]
  }

  it('新单与旧单双向 RELATES_TO，两边时间线都写明同一实体', async () => {
    setup()
    const res = await post(fire(SID2, { urgency: 'critical' }))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.data).toMatchObject({ ticketId: 'tk-new', chainLinkedTicketNumbers: ['TKT-1'] })
    expect(h.relations).toEqual([
      { sourceTicketId: 'tk-new', targetTicketId: 'tk-1', relationType: 'RELATES_TO' },
      { sourceTicketId: 'tk-1', targetTicketId: 'tk-new', relationType: 'RELATES_TO' },
    ])
    const own = h.timelines.find((t) => t.ticketId === 'tk-new')
    const old = h.timelines.find((t) => t.ticketId === 'tk-1')
    expect(own.description).toBe('因同一实体 hostnames=chain-d1 的更高严重度告警自动关联 TKT-1')
    expect(old.description).toBe('因同一实体 hostnames=chain-d1 的更高严重度告警自动关联 TKT-NEW')
    expect(own.metadata).toMatchObject({ attackChain: true, relatedTicketNumbers: ['TKT-1'], correlationField: 'hostnames' })
    // 查前序告警与工单都带租户；工单只认未结案的
    const [alertQ, ticketQ] = h.chainQueries
    expect(alertQ.where).toMatchObject({ tenantId: 't1', hostnames: { has: 'chain-d1' }, ticketId: { not: null } })
    expect(alertQ.take).toBeGreaterThan(0)
    expect(ticketQ.where).toMatchObject({ tenantId: 't1', isDeleted: false, status: { notIn: ['RESOLVED', 'CLOSED'] } })
  })

  it('旧单不比新单低（同为 P1）或已被关联满上限 → 不自动关联', async () => {
    setup()
    h.chainTickets = [
      { id: 'tk-1', ticketNumber: 'TKT-1', priority: 'P1' },
      { id: 'tk-2', ticketNumber: 'TKT-2', priority: 'P4' },
    ]
    h.chainSiblings = [{ ticketId: 'tk-1' }, { ticketId: 'tk-2' }]
    h.chainCounts = { 'tk-2': 20 }
    await post(fire(SID2, { urgency: 'critical' }))
    expect(h.relations).toHaveLength(0)
    expect(h.timelines.filter((t) => t.metadata?.attackChain)).toHaveLength(0)
  })

  it('同一实体的旧单很多时最多关联 5 张，取最近的', async () => {
    setup()
    const ids = Array.from({ length: 8 }, (_, i) => `tk-${i + 1}`)
    h.chainSiblings = ids.map((ticketId) => ({ ticketId }))
    // 库里返回的顺序与新近顺序无关：结果按告警的新近顺序排
    h.chainTickets = [...ids].reverse().map((id) => ({ id, ticketNumber: id.toUpperCase(), priority: 'P4' }))
    await post(fire(SID2, { urgency: 'critical' }))
    const linked = h.relations.filter((r) => r.sourceTicketId === 'tk-new').map((r) => r.targetTicketId)
    expect(linked).toEqual(['tk-1', 'tk-2', 'tk-3', 'tk-4', 'tk-5'])
  })

  it('泛化实体（localhost / root / 公共 DNS）不串攻击链：照常另建单，但不自动关联', async () => {
    setup()
    const res = await post(fire(SID2, { urgency: 'critical', host: 'localhost' }))
    expect((await res.json()).data).toMatchObject({ ticketId: 'tk-new' })
    expect(h.relations).toHaveLength(0)
    expect(h.timelines.filter((t) => t.metadata?.attackChain)).toHaveLength(0)
  })

  it('复发已关联的前序单不再按攻击链重复关联', async () => {
    setup()
    h.prev = { ticketId: 'tk-1' }
    h.ticketById['tk-1'] = { id: 'tk-1', ticketNumber: 'TKT-1', status: 'IN_PROGRESS', priority: 'P3' }
    await post(fire(SID2, { urgency: 'critical' }))
    // 只有复发那一对，没有攻击链的第二对
    expect(h.relations).toHaveLength(2)
    expect(h.timelines.filter((t) => t.metadata?.attackChain)).toHaveLength(0)
  })
})

describe('D7 Copilot 推送', () => {
  it('工单描述以完整报告开头（报告 > 2000 字不截断）', async () => {
    const report = `## RST Copilot 调查报告\n\n${'证据。\n'.repeat(800)}END-OF-REPORT`
    await post({ ...fire('copilot_1'), source: 'copilot', report })
    const d = h.tickets[0].description as string
    expect(d.startsWith('## RST Copilot 调查报告')).toBe(true)
    expect(d).toContain('END-OF-REPORT')
  })
})

const activeAlert = (over: Record<string, unknown> = {}) => ({
  id: 'al-1',
  tenantId: 't1',
  alertId: `${SID1}-0123456789ab`,
  externalAlertId: `${SID1}-0123456789ab`,
  rawPayload: fire(SID1),
  alertTime: new Date(1792511821000),
  occurrenceCount: 3,
  ticketId: 'tk-1',
  ticketNumber: 'TKT-1',
  status: 'NEW',
  siemRefs: [],
  ...over,
})

describe('#1 工单结案后同指纹再次触发', () => {
  it('结案后的复发：建新单，与前序工单双向 RELATES_TO，新单时间线写明前序工单', async () => {
    // 结案已把旧告警连带处置，去重查不到活跃告警；同指纹的上一条告警挂在 TKT-1 上
    h.prev = { ticketId: 'tk-1' }
    h.ticketById['tk-1'] = { id: 'tk-1', ticketNumber: 'TKT-1', status: 'CLOSED' }
    const res = await post(fire(SID2))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.data).toMatchObject({ ticketId: 'tk-new', ticketNumber: 'TKT-NEW', previousTicketNumber: 'TKT-1' })

    expect(h.created).toHaveLength(1)
    const tl = h.tickets[0].timeline.create
    expect(tl.map((t: any) => t.description)).toContain('同一告警再次触发，前序工单 TKT-1')
    expect(h.relations).toEqual([
      { sourceTicketId: 'tk-new', targetTicketId: 'tk-1', relationType: 'RELATES_TO' },
      { sourceTicketId: 'tk-1', targetTicketId: 'tk-new', relationType: 'RELATES_TO' },
    ])
    expect(h.timelines).toEqual([expect.objectContaining({ ticketId: 'tk-1', description: '同一告警再次触发，已新建工单 TKT-NEW' })])
  })

  it('存量数据：活跃告警仍挂着已结案工单 → 先补上连带处置，再按复发建新单（不再只加计数）', async () => {
    h.existing = activeAlert()
    h.ticketById['tk-1'] = { id: 'tk-1', ticketNumber: 'TKT-1', status: 'RESOLVED' }
    h.prev = { ticketId: 'tk-1' }
    const res = await post(fire(SID2))
    expect(res.status).toBe(201)

    const resolve = h.updateManys.find((u) => u.where.id === 'al-1')
    expect(resolve.where).toMatchObject({ tenantId: 't1', status: { in: ['NEW', 'ACKNOWLEDGED', 'IN_PROGRESS'] } })
    expect(resolve.data).toMatchObject({ status: 'RESOLVED', resolvedBy: 'system:ticket-closed' })
    // 旧告警没有被加计数
    expect(h.updates.some((u) => u.where.id === 'al-1' && u.data.occurrenceCount)).toBe(false)
    expect(h.created).toHaveLength(1)
    expect(h.tickets).toHaveLength(1)
    expect(h.relations).toHaveLength(2)
  })

  it('工单未结案时照常去重并入（不建新单、不建关联）', async () => {
    h.existing = activeAlert()
    const body = await (await post(fire(SID2))).json()
    expect(body.data).toMatchObject({ deduplicated: true, ticketId: 'tk-1', occurrenceCount: 4 })
    expect(h.tickets).toHaveLength(0)
    expect(h.relations).toHaveLength(0)
  })

  it('没有前序工单时不建关联、不写复发时间线', async () => {
    await post(fire(SID1))
    expect(h.relations).toHaveLength(0)
    expect(h.tickets[0].timeline.create).toHaveLength(1)
  })
})

describe('#10 告警入库与建单不原子：孤儿告警自愈', () => {
  it('建单与回写告警在同一事务里，回写带 ticketId: null 条件', async () => {
    await post(fire(SID1))
    const claim = h.updateManys.find((u) => u.where.id === 'al-new')
    expect(claim.where).toEqual({ id: 'al-new', tenantId: 't1', ticketId: null })
    // 认领同时清掉压制标记（同一条 UPDATE，见 routes/alerts.ts NOT_SUPPRESSED）
    expect(claim.data).toEqual({
      ticketId: 'tk-new', ticketNumber: 'TKT-NEW',
      suppressReason: null, suppressRuleId: null, suppressRuleName: null, suppressedAt: null,
    })
  })

  it('建单失败：请求失败、不留半张单', async () => {
    h.ticketCreateError = new Error('db down')
    const res = await post(fire(SID1))
    expect(res.status).toBe(500)
    expect(h.tickets).toHaveLength(0)
  })

  it('同指纹下次触发命中 ticketId 为空的活跃告警 → 计数 +1 并补建工单', async () => {
    h.existing = activeAlert({ ticketId: null, ticketNumber: null })
    const res = await post(fire(SID2))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.data).toMatchObject({ alertId: 'al-1', ticketId: 'tk-new' })
    // 计数只加在仍活跃的告警上（条件更新，见 mergeOccurrence）
    expect(h.updateManys.find((u) => u.where.id === 'al-1' && u.data.occurrenceCount).data.occurrenceCount).toEqual({ increment: 1 })
    expect(h.created).toHaveLength(0)
    expect(h.tickets).toHaveLength(1)
    expect(h.tickets[0].relatedAlertIds).toEqual(['al-1'])
  })

  it('两个请求并发补建同一条孤儿：认领输了的那个回滚自己的工单，回赢家的单', async () => {
    h.existing = activeAlert({ ticketId: null, ticketNumber: null })
    h.claimCount = 0
    const res = await post(fire(SID2))
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ deduplicated: true, ticketId: 'tk-winner', ticketNumber: 'TKT-W' })
    expect(h.txRolledBack).toBe(1)
    expect(h.tickets).toHaveLength(0)
  })
})

describe('#11 唯一约束冲突按 meta.target 区分', () => {
  const p2002 = (target: unknown) => Object.assign(new Error('Unique constraint failed'), { code: 'P2002', meta: { target } })

  it('同一行重投撞 alertId：幂等 200，回原告警与工单，不建单', async () => {
    h.createError = p2002(['tenantId', 'alertId'])
    h.dupById = activeAlert({ status: 'RESOLVED', ticketId: 'tk-1', ticketNumber: 'TKT-1' })
    const res = await post(fire(SID1))
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ id: 'al-1', duplicate: true, ticketId: 'tk-1', ticketNumber: 'TKT-1' })
    expect(h.tickets).toHaveLength(0)
  })

  it('撞 externalAlertId 约束（索引名字符串形态）同样幂等', async () => {
    h.createError = p2002('Alert_tenantId_externalAlertId_sourcePlatform_key')
    h.dupById = activeAlert({ status: 'CLOSED' })
    expect((await post(fire(SID1))).status).toBe(200)
  })

  it('撞活跃指纹索引：并入并发请求刚建的那条', async () => {
    h.createError = p2002('Alert_active_fingerprint_key')
    let n = 0
    // 快路径没查到（并发），撞约束后再查到赢家
    h.existing = null
    const { prisma } = (await import('../../server/lib/prisma')) as any
    prisma.alert.findFirst.mockImplementationOnce(async () => (n++, null))
    h.existing = activeAlert()
    const body = await (await post(fire(SID2))).json()
    expect(n).toBe(1)
    expect(body.data).toMatchObject({ id: 'al-1', deduplicated: true, ticketId: 'tk-1' })
  })

  it('alertId 冲突但查不到原告警：照旧抛错', async () => {
    h.createError = p2002(['tenantId', 'alertId'])
    expect((await post(fire(SID1))).status).toBe(500)
  })
})
