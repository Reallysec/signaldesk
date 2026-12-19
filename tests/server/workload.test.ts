// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

/**
 * 人员负载聚合（4-1）的回归测试。
 *
 * 纯函数层钉住状态口径的边界（maxWip=0 = 不限、离岗优先于满载）；
 * 真库层验四条会真出事的性质：
 *   1. 在手量与「工单列表按 assigneeId + 未结案状态筛出来的 total」逐字相等
 *      —— 两处口径一旦分家，看板说满载、列表却只有 3 张单，没人知道信哪个；
 *   2. 百人规模下查询条数**不变**（真的数，不是靠眼看）；
 *   3. 离岗判定与 assignment.ts 的 isOnDuty 是同一个函数；
 *   4. 没处理过工单的人 slaComplianceRate 是 null，不是 100；跨租户不串。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

// service 层 import 会连带把 BullMQ 队列拉起来，无 Redis 环境直接挂
vi.mock('../../server/lib/queue', () => {
  const fake = {
    add: vi.fn(async () => ({ id: 'job' })),
    upsertJobScheduler: vi.fn(async () => ({})),
    removeJobScheduler: vi.fn(async () => true),
  }
  return {
    slaAttachQueue: fake, slaCheckQueue: fake, notificationQueue: fake,
    aiTriageQueue: fake, ldapSyncQueue: fake, retentionQueue: fake,
    automationQueue: fake, reportQueue: fake,
  }
})

let authTenantId = ''
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', authTenantId)
    c.set('user', { userId: 'test-user', name: 'Tester', role: 'OPS_ADMIN', tenantId: authTenantId })
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const { deriveLoadState, utilizationPercent, dayKeys } = await import(
  '../../server/services/workload'
)

// ============================ 纯函数层 ============================

const BASE = {
  currentWip: 1,
  maxWip: 10,
  availableForAssignment: true,
  status: 'ACTIVE',
  onDuty: true,
}

describe('负载状态口径', () => {
  it('无单 = 空闲，有单未满 = 正常', () => {
    expect(deriveLoadState({ ...BASE, currentWip: 0 })).toEqual({ state: 'IDLE', reason: null })
    expect(deriveLoadState({ ...BASE, currentWip: 5 })).toEqual({ state: 'NORMAL', reason: null })
  })

  it('恰好到上限即满载，差一个仍正常', () => {
    expect(deriveLoadState({ ...BASE, currentWip: 9, maxWip: 10 }).state).toBe('NORMAL')
    expect(deriveLoadState({ ...BASE, currentWip: 10, maxWip: 10 }).state).toBe('FULL')
    expect(deriveLoadState({ ...BASE, currentWip: 99, maxWip: 10 }).state).toBe('FULL')
  })

  it('maxWip = 0 表示不限（与组级 checkGroupAssignable 同口径），永远不会满载', () => {
    expect(deriveLoadState({ ...BASE, currentWip: 10_000, maxWip: 0 }).state).toBe('NORMAL')
    expect(utilizationPercent(10_000, 0)).toBeNull()
  })

  it('三种不接单的原因都是 OFF_DUTY，但 reason 能分辨', () => {
    expect(deriveLoadState({ ...BASE, status: 'ON_LEAVE' })).toEqual({
      state: 'OFF_DUTY', reason: 'INACTIVE',
    })
    expect(deriveLoadState({ ...BASE, availableForAssignment: false })).toEqual({
      state: 'OFF_DUTY', reason: 'UNAVAILABLE',
    })
    expect(deriveLoadState({ ...BASE, onDuty: false })).toEqual({
      state: 'OFF_DUTY', reason: 'OUT_OF_SCHEDULE',
    })
  })

  it('离岗优先于满载 —— 下班的人手上压着 20 张单，要显示的是「他不在」', () => {
    expect(deriveLoadState({ ...BASE, currentWip: 20, maxWip: 5, onDuty: false }).state).toBe(
      'OFF_DUTY'
    )
  })

  it('负载率按 maxWip 折算，取一位小数', () => {
    expect(utilizationPercent(0, 10)).toBe(0)
    expect(utilizationPercent(3, 10)).toBe(30)
    expect(utilizationPercent(1, 3)).toBe(33.3)
  })
})

describe('日期桶', () => {
  it('长度等于 days，升序，最后一格是今天（按报表时区）', () => {
    const now = new Date('2026-08-23T02:00:00Z') // = 2026-08-23 10:00 Asia/Shanghai
    const keys = dayKeys(now, 7)
    expect(keys).toHaveLength(7)
    expect(keys[6]).toBe('2026-08-23')
    expect(keys[0]).toBe('2026-08-17')
    expect([...keys].sort()).toEqual(keys)
  })

  it('UTC 深夜属于次日（+08:00），不会把夜班的量记到前一天', () => {
    // 2026-08-22T17:30Z = 2026-08-23 01:30 Asia/Shanghai
    expect(dayKeys(new Date('2026-08-22T17:30:00Z'), 1)).toEqual(['2026-08-23'])
    // 2026-08-22T15:30Z = 2026-08-22 23:30 Asia/Shanghai
    expect(dayKeys(new Date('2026-08-22T15:30:00Z'), 1)).toEqual(['2026-08-22'])
  })

  it('跟随 DEFAULT_TIMEZONE —— 此前偏移写死 +08:00，非东八区整格错一天', () => {
    const prev = process.env.DEFAULT_TIMEZONE
    // 选跨过夏令时切换（2026-11-01 EDT→EST）的一段，写死偏移的实现在这里必错
    process.env.DEFAULT_TIMEZONE = 'America/New_York'
    try {
      // 2026-11-02T12:00Z = 2026-11-02 07:00 EST
      expect(dayKeys(new Date('2026-11-02T12:00:00Z'), 5)).toEqual([
        '2026-10-29',
        '2026-10-30',
        '2026-10-31',
        '2026-11-01',
        '2026-11-02',
      ])
    } finally {
      if (prev === undefined) delete process.env.DEFAULT_TIMEZONE
      else process.env.DEFAULT_TIMEZONE = prev
    }
  })
})

// ============================ 真库层 ============================

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let getWorkload: any
let isOnDuty: any
let ticketRoutes: any
let tenantId = ''
let otherTenantId = ''
const users: Record<string, string> = {}

const OPEN_STATUSES = 'NEW,TRIAGE,IN_PROGRESS,PENDING,REOPENED'
/** 全天候排班：让 onDuty 判定不受跑测试的时刻影响 */
const ALWAYS = {
  workDays: [0, 1, 2, 3, 4, 5, 6],
  startTime: '00:00',
  endTime: '23:59',
  timezone: 'Asia/Shanghai',
}

async function mkUser(tid: string, name: string, extra: Record<string, unknown> = {}) {
  const stamp = `${name}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  const u = await prisma.user.create({
    data: {
      tenantId: tid,
      username: `wl-${stamp}`,
      email: `wl-${stamp}@test.local`,
      password: 'x',
      name,
      role: 'L1_ANALYST',
      workSchedule: ALWAYS,
      ...extra,
    },
    select: { id: true },
  })
  return u.id
}

async function mkTicket(tid: string, assigneeId: string | null, status: string, extra: any = {}) {
  return prisma.ticket.create({
    data: {
      tenantId: tid,
      ticketNumber: `TKT-WL-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      title: `wl ${status}`,
      description: 'x',
      priority: 'P3',
      source: 'API',
      status: status as never,
      assigneeId,
      ...extra,
    },
    select: { id: true },
  })
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ getWorkload } = await import('../../server/services/workload'))
  ;({ isOnDuty } = await import('../../server/services/assignment'))
  ;({ ticketRoutes } = await import('../../server/routes/tickets'))

  const t = await prisma.tenant.create({ data: { name: 'wl-test ' + Date.now() }, select: { id: true } })
  tenantId = t.id
  authTenantId = tenantId
  const o = await prisma.tenant.create({ data: { name: 'wl-other ' + Date.now() }, select: { id: true } })
  otherTenantId = o.id

  // alice：满载（3 张在手 / maxWip 3），处理过 4 张、违约 1 次
  users.alice = await mkUser(tenantId, 'Alice', { maxWip: 3, totalTicketsHandled: 4 })
  // bob：排班里一天都不上班 → 离岗
  users.bob = await mkUser(tenantId, 'Bob', {
    maxWip: 10,
    workSchedule: { ...ALWAYS, workDays: [] },
  })
  // carol：账号 ON_LEAVE，且从没处理过工单
  users.carol = await mkUser(tenantId, 'Carol', { maxWip: 10, status: 'ON_LEAVE' })
  // dave：不限量（maxWip=0）
  users.dave = await mkUser(tenantId, 'Dave', { maxWip: 0 })
  // 客户账号不该出现在负载看板里
  users.customer = await mkUser(tenantId, 'Customer', { role: 'CUSTOMER_USER' })

  for (const s of ['NEW', 'IN_PROGRESS', 'PENDING']) await mkTicket(tenantId, users.alice, s)
  // 已结案的不占在手量，但计入当天处理量
  await mkTicket(tenantId, users.alice, 'CLOSED', { resolvedAt: new Date() })
  await mkTicket(tenantId, users.dave, 'NEW')

  const slaRule = await prisma.slaRule.create({
    data: {
      tenantId,
      name: 'wl-test-rule',
      ticketPriority: 'P3',
      businessHoursConfig: { resolveMinutes: 60 },
      nonBusinessHoursConfig: { resolveMinutes: 120 },
    },
    select: { id: true },
  })
  await prisma.slaBreach.create({
    data: {
      tenantId,
      ticketId: (await mkTicket(tenantId, users.alice, 'CLOSED', { resolvedAt: new Date() })).id,
      ticketNumber: 'TKT-WL-BREACH',
      slaRuleId: slaRule.id,
      breachedNode: 'RESOLVE',
      dueAt: new Date(),
      breachedAt: new Date(),
      delayMinutes: 10,
      assigneeId: users.alice,
    },
  })

  // 另一个租户：同名指标，绝不能串进来
  const otherUser = await mkUser(otherTenantId, 'Other')
  for (const s of ['NEW', 'IN_PROGRESS']) await mkTicket(otherTenantId, otherUser, s)
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  for (const tid of [tenantId, otherTenantId]) {
    await prisma.slaBreach.deleteMany({ where: { tenantId: tid } })
    await prisma.slaRule.deleteMany({ where: { tenantId: tid } })
    await prisma.assignmentHistory.deleteMany({ where: { tenantId: tid } })
    await prisma.ticketTimeline.deleteMany({ where: { ticket: { tenantId: tid } } })
    await prisma.ticket.deleteMany({ where: { tenantId: tid } })
    await prisma.user.deleteMany({ where: { tenantId: tid } })
    await prisma.tenant.delete({ where: { id: tid } }).catch(() => {})
  }
  await prisma.$disconnect()
})

const byName = (s: any, name: string) => s.items.find((i: any) => i.name === name)

describe.skipIf(!hasDb)('人员负载聚合（真库）', () => {
  it('在手量与工单列表的筛选结果逐字相等', async () => {
    const summary = await getWorkload(tenantId)
    for (const name of ['Alice', 'Dave']) {
      const item = byName(summary, name)
      const res = await ticketRoutes.request(
        `/?assigneeId=${item.id}&status=${OPEN_STATUSES}&limit=200`
      )
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(item.currentWip).toBe(body.data.total)
    }
  })

  it('满载 / 离岗 / 停用 / 不限 四种状态各就各位', async () => {
    const s = await getWorkload(tenantId)
    expect(byName(s, 'Alice')).toMatchObject({ currentWip: 3, maxWip: 3, loadState: 'FULL' })
    expect(byName(s, 'Bob')).toMatchObject({ loadState: 'OFF_DUTY', loadReason: 'OUT_OF_SCHEDULE' })
    expect(byName(s, 'Carol')).toMatchObject({ loadState: 'OFF_DUTY', loadReason: 'INACTIVE' })
    // maxWip=0 = 不限：有单也只是 NORMAL，负载率没有分母
    expect(byName(s, 'Dave')).toMatchObject({ loadState: 'NORMAL', utilization: null })
  })

  it('离岗判定与 isOnDuty 是同一个函数（拿 DB 里的 workSchedule 逐个对）', async () => {
    const s = await getWorkload(tenantId, { now: new Date() })
    const rows = await prisma.user.findMany({
      where: { tenantId, isDeleted: false },
      select: { id: true, workSchedule: true },
    })
    const scheduleById = new Map(rows.map((r: any) => [r.id, r.workSchedule]))
    for (const item of s.items) {
      expect(item.onDuty).toBe(isOnDuty(scheduleById.get(item.id), new Date()))
    }
  })

  it('没处理过工单的人达标率是 null，不是 100', async () => {
    const s = await getWorkload(tenantId)
    expect(byName(s, 'Carol').slaComplianceRate).toBeNull()
    // Alice 处理 4 张、违约 1 张 → 75%
    expect(byName(s, 'Alice').slaComplianceRate).toBe(75)
  })

  it('客户账号不进负载看板', async () => {
    const s = await getWorkload(tenantId)
    expect(s.items.map((i: any) => i.name)).not.toContain('Customer')
  })

  it('跨租户不串：另一个租户的人和在手量都不出现', async () => {
    const s = await getWorkload(tenantId)
    expect(s.items.map((i: any) => i.name)).not.toContain('Other')
    const other = await getWorkload(otherTenantId)
    expect(other.items).toHaveLength(1)
    expect(other.items[0].currentWip).toBe(2)
  })

  it('每日处理量按 resolvedAt 落到今天那一格，且与 dayKeys 等长', async () => {
    const s = await getWorkload(tenantId, { days: 7 })
    const alice = byName(s, 'Alice')
    expect(alice.dailyResolved).toHaveLength(7)
    expect(s.dayKeys).toHaveLength(7)
    // 建了两张带 resolvedAt=now 的已结案工单
    expect(alice.dailyResolved[6]).toBe(2)
    expect(alice.dailyResolved.slice(0, 6)).toEqual([0, 0, 0, 0, 0, 0])
  })

  it('汇总数与逐行一致（甜甜圈的分母不能自己算一份）', async () => {
    const s = await getWorkload(tenantId)
    expect(s.totalStaff).toBe(s.items.length)
    expect(s.totalWip).toBe(s.items.reduce((a: number, i: any) => a + i.currentWip, 0))
    // maxWip=0 的人（Dave）不进容量分母
    expect(s.totalCapacity).toBe(
      s.items.filter((i: any) => i.maxWip > 0).reduce((a: number, i: any) => a + i.maxWip, 0)
    )
    expect(Object.values(s.byState).reduce((a: any, b: any) => a + b, 0)).toBe(s.items.length)
  })
})

describe.skipIf(!hasDb)('转派次数（真库）', () => {
  it('首次分派不算转派：一张工单 N 行历史 → N-1 次转派，且只记在接手人头上', async () => {
    const t = await mkTicket(tenantId, users.alice, 'IN_PROGRESS')
    const base = Date.now() - 3 * 3600_000
    const seq = [users.alice, users.bob, users.alice] // 首次给 alice，再转 bob，再转回 alice
    for (let i = 0; i < seq.length; i++) {
      await prisma.assignmentHistory.create({
        data: {
          tenantId,
          ticketId: t.id,
          ticketNumber: 'TKT-WL-REASSIGN',
          strategy: 'ROUND_ROBIN',
          assignedToId: seq[i],
          assignedToName: 'x',
          assignmentGroup: 'l1-triage',
          selectionReason: 'test',
          assignedAt: new Date(base + i * 60_000),
        },
      })
    }
    const s = await getWorkload(tenantId)
    // 3 行 → 2 次转派：bob 接手 1 次、alice 二次接手 1 次（首行那次不算）
    expect(byName(s, 'Alice').reassignedIn).toBe(1)
    expect(byName(s, 'Bob').reassignedIn).toBe(1)
    expect(byName(s, 'Dave').reassignedIn).toBe(0)
  })
})

describe.skipIf(!hasDb)('百人规模不产生 N+1', () => {
  /**
   * 真的数查询次数，而不是「看起来没有循环查询」。
   *
   * 计数靠给 prisma 的入口方法套一层：先断言 10 人时计数 > 0（instrumentation
   * 本身没生效的话这条会红，避免「一个也没数到」被当成通过），再断言 100 人时
   * 条数**完全相同**。
   */
  function instrument(): { calls: string[]; restore: () => void } {
    const calls: string[] = []
    const restores: Array<() => void> = []
    const wrap = (obj: any, key: string, label: string) => {
      const orig = obj[key]
      obj[key] = (...args: any[]) => {
        calls.push(label)
        return orig.apply(obj, args)
      }
      restores.push(() => {
        obj[key] = orig
      })
    }
    wrap(prisma.user, 'findMany', 'user.findMany')
    wrap(prisma.ticket, 'groupBy', 'ticket.groupBy')
    wrap(prisma.ticket, 'findMany', 'ticket.findMany')
    wrap(prisma.ticket, 'count', 'ticket.count')
    wrap(prisma.slaBreach, 'findMany', 'slaBreach.findMany')
    wrap(prisma, '$queryRaw', '$queryRaw')
    return { calls, restore: () => restores.forEach((r) => r()) }
  }

  it('用户数从 5 涨到 105，查询条数不变', async () => {
    const small = instrument()
    try {
      await getWorkload(tenantId)
    } finally {
      small.restore()
    }
    // 写死 5：用户列表 1 + 在手量 groupBy 1 + SLA 违约 1 + 转派 1 + 每日结案 1。
    // 这条同时兜住「instrumentation 没生效导致一个也没数到」的假通过。
    expect(small.calls.length).toBe(5)

    const extra: string[] = []
    for (let i = 0; i < 100; i++) extra.push(await mkUser(tenantId, `Bulk${i}`))
    try {
      const big = instrument()
      let count = 0
      try {
        const s = await getWorkload(tenantId)
        count = big.calls.length
        expect(s.items.length).toBeGreaterThanOrEqual(104)
      } finally {
        big.restore()
      }
      expect(count).toBe(small.calls.length)
    } finally {
      await prisma.user.deleteMany({ where: { id: { in: extra } } })
    }
  }, 60_000)
})
