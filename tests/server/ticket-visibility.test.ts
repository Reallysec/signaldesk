// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { TicketVisibilityCache, type TicketVisibilityAttrs } from '../../server/services/ticket-visibility-cache'
import { scopeToTicketWhere, ticketMatchesScope, type RecordScope } from '../../server/services/access-scope'

/**
 * SSE 可见性判定改为「进程级共享属性缓存 + 内存判定」后的两件事：
 *  1. 内存判定 ticketMatchesScope 与数据库 where（scopeToTicketWhere）等价 —— 同一组用户 × 工单逐个对照
 *  2. 告警风暴下查询次数有上界：1000 条事件 × 200 个连接，查库次数 ≤ 事件数
 */

const attrs = (id: string): TicketVisibilityAttrs => ({
  tenantId: 't1', isDeleted: false, createdById: `c-${id}`, assigneeId: null, assignmentGroup: 'g1',
})

describe('TicketVisibilityCache', () => {
  it('压测：1000 条事件 × 200 个连接，查库次数 ≤ 事件数；不涉及归属变化的事件命中缓存', async () => {
    let calls = 0
    const cache = new TicketVisibilityCache(async (id) => {
      calls++
      await Promise.resolve()
      return attrs(id)
    }, { ttlMs: 30_000, max: 5000 })
    const conns = Array.from({ length: 200 }, (_, i) => ({
      scope: (i % 2 ? 'GROUP' : 'OWN') as RecordScope,
      user: { userId: `u${i}`, assignmentGroups: i % 4 === 1 ? ['g1'] : [] },
    }))
    let delivered = 0
    for (let i = 0; i < 1000; i++) {
      // 50 张单轮流来；一半是归属可能变化的事件（要取最新属性），一半是普通更新
      const event = { type: i % 2 ? 'TICKET_ASSIGNED' : 'SLA_WARNING', payload: { ticketId: `tk${i % 50}` } }
      const fresh = event.type === 'TICKET_ASSIGNED' ? event : undefined
      const seen = await Promise.all(
        conns.map(async (c) => {
          const a = await cache.get(event.payload.ticketId, fresh)
          return !!a && ticketMatchesScope(c.scope, c.user, a)
        })
      )
      delivered += seen.filter(Boolean).length
    }
    expect(calls).toBeLessThanOrEqual(1000)
    // 普通事件全命中缓存：只有「取最新」的 500 条 + 每张单首次 50 条以内
    expect(calls).toBeLessThanOrEqual(500 + 50)
    expect(delivered).toBeGreaterThan(0)
  })

  it('并发同一 ticketId 的查询合并成一次；TTL 过期后重新查；超出上限按最久未用淘汰', async () => {
    let calls = 0
    let now = 0
    const cache = new TicketVisibilityCache(async (id) => {
      calls++
      return attrs(id)
    }, { ttlMs: 1000, max: 2, now: () => now })
    await Promise.all(Array.from({ length: 100 }, () => cache.get('a')))
    expect(calls).toBe(1)
    now = 999
    await cache.get('a')
    expect(calls).toBe(1)
    now = 1001
    await cache.get('a')
    expect(calls).toBe(2)
    await cache.get('b')
    await cache.get('a') // a 最近用过
    await cache.get('c') // 挤掉 b
    calls = 0
    await cache.get('a')
    await cache.get('b')
    expect(calls).toBe(1)
  })

  it('不存在的工单返回 null 并缓存；同一事件对象重复取最新只查一次', async () => {
    let calls = 0
    const cache = new TicketVisibilityCache(async () => {
      calls++
      return null
    }, { ttlMs: 30_000, max: 10 })
    expect(await cache.get('ghost')).toBeNull()
    expect(await cache.get('ghost')).toBeNull()
    expect(calls).toBe(1)
    const ev = {}
    await Promise.all([cache.get('ghost', ev), cache.get('ghost', ev), cache.get('ghost', ev)])
    expect(calls).toBe(2)
  })
})

// ============================ 真库对照：内存判定 == 数据库 where ============================

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

let prisma: any
let tenantId = ''
const users: Array<{ id: string; assignmentGroups: string[] }> = []

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  tenantId = (await prisma.tenant.create({ data: { name: 'vis-test ' + Date.now() }, select: { id: true } })).id
  const mk = async (key: string, role: string, groups: string[]) => {
    const u = await prisma.user.create({
      data: { tenantId, username: `vis-${key}-${Date.now()}`, email: `vis-${key}-${Date.now()}@t.test`, password: 'x', name: key, role, assignmentGroups: groups },
      select: { id: true },
    })
    users.push({ id: u.id, assignmentGroups: groups })
    return u.id
  }
  const reporter = await mk('reporter', 'CUSTOMER_USER', [])
  const a = await mk('a', 'L1_ANALYST', ['g1'])
  const b = await mk('b', 'L1_ANALYST', [])
  await mk('c', 'L2_ANALYST', ['g1', 'g2'])
  const creators = [reporter, a, b, null]
  const assignees = [a, b, null]
  const groups = ['g1', 'g2', null]
  let n = 0
  for (const createdById of creators) {
    for (const assigneeId of assignees) {
      for (const assignmentGroup of groups) {
        await prisma.ticket.create({
          data: {
            tenantId, ticketNumber: `TKT-VIS-${Date.now()}-${n++}`, title: 'v', description: 'x', priority: 'P3',
            source: 'MANUAL', status: 'NEW', createdById, assigneeId, assignmentGroup,
          },
        })
      }
    }
  }
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  await prisma.ticket.deleteMany({ where: { tenantId } })
  await prisma.user.deleteMany({ where: { tenantId } })
  await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('ticketMatchesScope 与 scopeToTicketWhere 等价（真库对照）', () => {
  it('每个用户 × 每种范围：内存筛出的工单 == 数据库 where 查出的工单', async () => {
    const all = await prisma.ticket.findMany({
      where: { tenantId },
      select: { id: true, createdById: true, assigneeId: true, assignmentGroup: true },
    })
    expect(all.length).toBe(36)
    for (const user of users) {
      for (const scope of ['OWN', 'GROUP', 'TENANT'] as RecordScope[]) {
        const viaDb = (
          await prisma.ticket.findMany({
            where: { tenantId, ...scopeToTicketWhere(scope, { userId: user.id, assignmentGroups: user.assignmentGroups }) },
            select: { id: true },
          })
        ).map((t: any) => t.id).sort()
        const inMemory = all
          .filter((t: any) => ticketMatchesScope(scope, { userId: user.id, assignmentGroups: user.assignmentGroups }, t))
          .map((t: any) => t.id)
          .sort()
        expect(inMemory, `${scope} / ${user.id}`).toEqual(viaDb)
      }
    }
  })
})
