// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { purgeAuditLogs } from '../helpers/audit-log'

/**
 * 真库并发集成测试：覆盖两个只有在真实并发下才暴露、且实测都发生过的缺陷。
 *
 * 1) 工单编号生成
 *    原实现用一句 raw `INSERT ... ON CONFLICT` 做原子自增，但漏了 `updatedAt`
 *    （Prisma 的 `@updatedAt` 不会在库上建默认值），于是**每次都撞 NOT NULL 失败**，
 *    被 `.catch()` 静默降级成 `count(ticket) + 1`。那个兜底既不原子也不正确。
 *    实测 20 个并发建单：3 成功、17 个 500（撞 ticketNumber 唯一约束）。
 *    SIEM 告警风暴走的正是这条路径，等于告警一多就大面积丢单。
 *
 * 2) 工单状态机
 *    `canTransition` 校验的是读快照，读与写之间没有互斥。实测 8 个并发请求打同一张
 *    工单，6 个都通过校验并写入，时间线里混着 NEW→IN_PROGRESS、NEW→TRIAGE、
 *    TRIAGE→CLOSED，终态取决于谁最后落盘 —— 状态机形同虚设，审计链断裂。
 *
 * 需要可达的 Postgres；设 TEST_DATABASE_URL 才运行，否则整组跳过（与本仓其他
 * 真库测试一致，不阻断无 DB 的流水线）。
 *
 *   TEST_DATABASE_URL="postgresql://postgres:test@localhost:55444/signaldesk" \
 *     npx vitest run tests/server/ticket-concurrency.test.ts
 */

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let signJwt: any
let sessionCookieString: any
let ticketRoutes: any
let generateTicketNumber: any

let tenantId = ''
let userId = ''
let cookie = ''

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ signJwt, sessionCookieString } = await import('../../server/lib/auth'))
  ;({ ticketRoutes } = await import('../../server/routes/tickets'))
  ;({ generateTicketNumber } = await import('../../server/lib/ticket-number'))

  const t = await prisma.tenant.create({ data: { name: 'conc ' + Date.now() }, select: { id: true } })
  tenantId = t.id
  const suffix = tenantId.slice(-10)
  const u = await prisma.user.create({
    data: {
      tenantId,
      username: `conc-${suffix}`,
      email: `conc-${suffix}@it.local`,
      password: 'x',
      name: 'CONC',
      role: 'OPS_ADMIN',
    },
    select: { id: true },
  })
  userId = u.id

  const token = await signJwt({
    sub: userId, tenantId, email: `conc-${suffix}@it.local`,
    name: 'CONC', role: 'OPS_ADMIN', permissions: [],
  })
  cookie = sessionCookieString(token).split(';')[0]
}, 30000)

afterAll(async () => {
  if (!hasDb || !prisma) return
  await prisma.ticketTimeline.deleteMany({ where: { ticket: { tenantId } } }).catch(() => {})
  await prisma.ticket.deleteMany({ where: { tenantId } }).catch(() => {})
  await prisma.ticketCounter.deleteMany({ where: { tenantId } }).catch(() => {})
  await purgeAuditLogs(prisma, { tenantId }).catch(() => {})
  await prisma.user.deleteMany({ where: { tenantId } }).catch(() => {})
  await prisma.tenant.deleteMany({ where: { id: tenantId } }).catch(() => {})
  await prisma.$disconnect().catch(() => {})
})

const req = (path: string, method: string, body?: unknown) =>
  ticketRoutes.request(path, {
    method,
    headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

describe.skipIf(!hasDb)('工单编号：并发下唯一且原子 (integration, real DB)', () => {
  it('计数器行真的被写入 —— 不再静默退化到 count()+1', async () => {
    await generateTicketNumber(tenantId)
    const row = await prisma.ticketCounter.findFirst({ where: { tenantId } })
    expect(row).not.toBeNull()
    expect(row.seq).toBeGreaterThanOrEqual(1)
  })

  it('并发调用 30 次拿到 30 个互不相同的编号', async () => {
    const nums = await Promise.all(Array.from({ length: 30 }, () => generateTicketNumber(tenantId)))
    expect(new Set(nums).size).toBe(30)
    for (const n of nums) expect(n).toMatch(/^TKT-\d{6}-\d{6}$/)
  })

  it('计数器从历史最大序号接续，不与既有编号冲突', async () => {
    // 造一条「历史」工单，序号远高于当前计数器
    const now = new Date()
    const dateStr = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`
    await prisma.ticket.create({
      data: {
        tenantId, ticketNumber: `TKT-${dateStr}-009000`, title: 'legacy',
        description: 'x', priority: 'P4', source: 'MANUAL', status: 'NEW', currentLevel: 'L1',
      },
    })
    // 清掉计数器，模拟「老部署第一次用上新逻辑」
    await prisma.ticketCounter.deleteMany({ where: { tenantId } })

    const next = await generateTicketNumber(tenantId)
    const seq = Number(next.slice(-6))
    expect(seq).toBe(9001)
  })

  it('并发建单 25 次全部成功且编号唯一（撞唯一约束就会抛）', async () => {
    // 不走 HTTP：POST /api/tickets 会往 BullMQ 入队，测试环境无 Redis 会挂住。
    // 这里直插 Prisma，考的是「编号生成 + ticketNumber 唯一约束」这一对，正是原 bug 所在。
    const created = await Promise.all(
      Array.from({ length: 25 }, async (_, i) => {
        const ticketNumber = await generateTicketNumber(tenantId)
        return prisma.ticket.create({
          data: {
            tenantId, ticketNumber, title: `conc ${i}`, description: 'x',
            priority: 'P4', source: 'MANUAL', status: 'NEW', currentLevel: 'L1',
          },
          select: { ticketNumber: true },
        })
      })
    )
    const nums = created.map((t: any) => t.ticketNumber)
    expect(nums).toHaveLength(25)
    expect(new Set(nums).size).toBe(25)
  }, 30000)
})

describe.skipIf(!hasDb)('工单状态机：并发下不被绕过 (integration, real DB)', () => {
  const VALID: Record<string, string[]> = {
    NEW: ['TRIAGE', 'IN_PROGRESS', 'CLOSED'],
    TRIAGE: ['IN_PROGRESS', 'PENDING', 'CLOSED'],
    IN_PROGRESS: ['PENDING', 'RESOLVED', 'CLOSED'],
    PENDING: ['IN_PROGRESS', 'RESOLVED', 'CLOSED'],
    RESOLVED: ['CLOSED', 'REOPENED'],
    CLOSED: ['REOPENED'],
    REOPENED: ['TRIAGE', 'IN_PROGRESS'],
  }

  // 同上：绕开建单路由的队列依赖，直接落库。被测的是 PATCH /:id/status 的并发行为。
  async function mkTicket(title: string) {
    const ticketNumber = await generateTicketNumber(tenantId)
    return prisma.ticket.create({
      data: {
        tenantId, ticketNumber, title, description: 'x',
        priority: 'P4', source: 'MANUAL', status: 'NEW', currentLevel: 'L1',
      },
      select: { id: true },
    })
  }

  it('8 个并发状态变更后，时间线仍是一条合法且连贯的状态链', async () => {
    const t = await mkTicket('race-status')
    const targets = ['TRIAGE', 'IN_PROGRESS', 'CLOSED', 'TRIAGE', 'IN_PROGRESS', 'CLOSED', 'TRIAGE', 'IN_PROGRESS']
    await Promise.all(targets.map((s) => req(`/${t.id}/status`, 'PATCH', { status: s })))

    const rows = await prisma.ticketTimeline.findMany({
      where: { ticketId: t.id, action: 'STATUS_CHANGED' },
      orderBy: { createdAt: 'asc' },
    })
    const final = await prisma.ticket.findUnique({ where: { id: t.id }, select: { status: true } })

    let cur = 'NEW'
    for (const row of rows) {
      const meta = row.metadata as any
      // 每一步的 from 必须等于上一步的 to：并发写入不得插队或基于陈旧快照
      expect(meta.from).toBe(cur)
      expect(VALID[meta.from]).toContain(meta.to)
      cur = meta.to
    }
    // 链尾必须就是库里的终态：不允许「写了状态却没记时间线」或反之
    expect(final.status).toBe(cur)
  }, 30000)

  it('并发争用时落败的一方拿到 409，而不是静默覆盖', async () => {
    const t = await mkTicket('race-409')
    const res = await Promise.all(
      Array.from({ length: 6 }, () => req(`/${t.id}/status`, 'PATCH', { status: 'CLOSED', closureCode: 'TRUE_POSITIVE' }))
    )
    const codes = res.map((r: any) => r.status)
    expect(codes.filter((s: number) => s === 200)).toHaveLength(1)
    // 其余要么 409（被乐观锁挡下），要么 400（状态机已不允许再转），绝不能是 200 或 500
    for (const s of codes.filter((x: number) => x !== 200)) {
      expect([400, 409]).toContain(s)
    }
  }, 30000)

  it('批量入口同样受乐观锁保护', async () => {
    const t = await mkTicket('race-bulk')
    const res = await Promise.all(
      ['TRIAGE', 'IN_PROGRESS', 'CLOSED'].map((s) =>
        req('/bulk', 'POST', { ids: [t.id], action: 'status', status: s })
      )
    )
    const bodies = await Promise.all(res.map((r: any) => r.json()))
    const totalUpdated = bodies.reduce((n: number, b: any) => n + (b.data?.updated ?? 0), 0)
    expect(totalUpdated).toBe(1)
  }, 30000)
})

/**
 * 回归护栏：assigneeId 必须属于当前租户。
 *
 * 原实现把请求体里的 assigneeId 原样写进 Ticket.assigneeId，没有任何归属校验。
 * 填一个别的租户的 userId，工单就挂到了外人名下 —— 而 triggerNotification 会
 * 按 assigneeId 建通知，把本租户工单的标题推送给另一个租户的用户，是跨租户泄露。
 * 建单与改单两条路径都中招（批量指派当时已有 tenantId 过滤，这里一并锁住）。
 */
describe.skipIf(!hasDb)('工单指派：跨租户 assigneeId 被拒 (integration, real DB)', () => {
  let foreignUserId = ''
  let foreignTenantId = ''
  let ownTicketId = ''

  beforeAll(async () => {
    if (!hasDb) return
    const ft = await prisma.tenant.create({ data: { name: 'foreign ' + Date.now() }, select: { id: true } })
    foreignTenantId = ft.id
    const suffix = foreignTenantId.slice(-10)
    const fu = await prisma.user.create({
      data: {
        tenantId: foreignTenantId, username: `foreign-${suffix}`,
        email: `foreign-${suffix}@it.local`, password: 'x', name: 'FOREIGN', role: 'OPS_ADMIN',
      },
      select: { id: true },
    })
    foreignUserId = fu.id

    const ticketNumber = await generateTicketNumber(tenantId)
    const t = await prisma.ticket.create({
      data: {
        tenantId, ticketNumber, title: 'own', description: 'x',
        priority: 'P4', source: 'MANUAL', status: 'NEW', currentLevel: 'L1',
      },
      select: { id: true },
    })
    ownTicketId = t.id
  }, 30000)

  afterAll(async () => {
    if (!hasDb || !prisma) return
    await prisma.user.deleteMany({ where: { tenantId: foreignTenantId } }).catch(() => {})
    await prisma.tenant.deleteMany({ where: { id: foreignTenantId } }).catch(() => {})
  })

  it('PATCH /:id 不接受他租户的 assigneeId', async () => {
    const res = await req(`/${ownTicketId}`, 'PATCH', { assigneeId: foreignUserId })
    expect(res.status).toBe(400)
    const row = await prisma.ticket.findUnique({ where: { id: ownTicketId }, select: { assigneeId: true } })
    expect(row.assigneeId).toBeNull()
  })

  it('PATCH /:id 不接受完全不存在的 assigneeId', async () => {
    const res = await req(`/${ownTicketId}`, 'PATCH', { assigneeId: 'no-such-user-id' })
    expect(res.status).toBe(400)
  })

  it('PATCH /:id 接受本租户的 assigneeId', async () => {
    const res = await req(`/${ownTicketId}`, 'PATCH', { assigneeId: userId })
    expect(res.status).toBe(200)
    const row = await prisma.ticket.findUnique({ where: { id: ownTicketId }, select: { assigneeId: true } })
    expect(row.assigneeId).toBe(userId)
  })

  it('bulk 指派同样拒绝他租户用户', async () => {
    const res = await req('/bulk', 'POST', {
      ids: [ownTicketId], action: 'assign', assigneeId: foreignUserId,
    })
    expect(res.status).toBe(400)
  })
})
