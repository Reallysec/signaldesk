// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { purgeAuditLogs } from '../helpers/audit-log'

/**
 * 真库集成：工单详情的关联区块与攻击链时间线按查看人的可见范围收口（review H1）。
 * GROUP 模式下 L1 看自己组的单，关联指向别组单时：关联区块不带对端标题，只给个数；
 * 攻击链时间线记录不露对端单号。管理层（范围恒为全租户）照常看到全部。
 *
 * 需要可达的 Postgres（TEST_DATABASE_URL 或 DATABASE_URL），否则整组跳过。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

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
let authUser: any = null
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', authTenantId)
    c.set('user', authUser)
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

let prisma: any
let app: any
let tenantId = ''
let l1: any
let admin: any
let mine = ''
let other: { id: string; ticketNumber: string } = { id: '', ticketNumber: '' }
let sameGroup: { id: string; ticketNumber: string } = { id: '', ticketNumber: '' }
let removedPeer: { id: string; ticketNumber: string } = { id: '', ticketNumber: '' }

const SECRET_TITLE = 'L2-only incident: payroll db exfil'

async function mkTicket(group: string, title: string) {
  return prisma.ticket.create({
    data: {
      tenantId,
      // 真实编号格式（TKT-YYYYMM-N）：老时间线只在 description 里写单号，收窄要能从文本认出来
      ticketNumber: `TKT-209912-${Math.floor(Math.random() * 1e9)}`,
      title, description: 'x', priority: 'P2', source: 'SIEM', assignmentGroup: group,
    },
    select: { id: true, ticketNumber: true },
  })
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  const { ticketRoutes } = await import('../../server/routes/tickets')
  const { errorHandler } = await import('../../server/middleware/error-handler')
  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/', ticketRoutes)
  app.onError(errorHandler)

  tenantId = (await prisma.tenant.create({
    data: { name: 'rel-scope ' + Date.now(), ticketVisibility: 'GROUP' },
    select: { id: true },
  })).id
  authTenantId = tenantId
  const mkUser = async (tag: string, role: string, groups: string[]) => {
    const n = `rs-${tag}-${Date.now()}`
    const u = await prisma.user.create({
      data: { tenantId, username: n, email: `${n}@rs.test`, password: 'x', name: tag, role, assignmentGroups: groups },
      select: { id: true },
    })
    return { userId: u.id, stUserId: u.id, name: tag, role, tenantId, assignmentGroups: groups }
  }
  l1 = await mkUser('l1', 'L1_ANALYST', ['L1'])
  admin = await mkUser('admin', 'OPS_ADMIN', [])

  const a = await mkTicket('L1', 'brute force on bastion')
  mine = a.id
  other = await mkTicket('L2', SECRET_TITLE)
  sameGroup = await mkTicket('L1', 'same group follow-up')
  removedPeer = await mkTicket('L2', 'L2 ticket linked then unlinked')
  const pairs = [[a.id, other.id], [a.id, sameGroup.id]]
  await prisma.ticketRelation.createMany({
    data: pairs.flatMap(([s, t]) => [
      { sourceTicketId: s, targetTicketId: t, relationType: 'RELATES_TO' },
      { sourceTicketId: t, targetTicketId: s, relationType: 'RELATES_TO' },
    ]),
  })
  // 攻击链时间线：一条指向别组单，一条同时指向两张
  const meta = { attackChain: true, correlationField: 'sourceIps', correlationKey: '203.0.113.9' }
  await prisma.ticketTimeline.createMany({
    data: [
      {
        ticketId: a.id, action: 'RELATION_ADDED', isAutomatic: true,
        description: `因同一实体 sourceIps=203.0.113.9 的更高严重度告警自动关联 ${other.ticketNumber}`,
        metadata: { ...meta, relatedTicketIds: [other.id], relatedTicketNumbers: [other.ticketNumber] },
      },
      {
        ticketId: a.id, action: 'RELATION_ADDED', isAutomatic: true,
        description: `因同一实体 sourceIps=203.0.113.9 的更高严重度告警自动关联 ${sameGroup.ticketNumber}、${other.ticketNumber}`,
        metadata: {
          ...meta,
          relatedTicketIds: [sameGroup.id, other.id],
          relatedTicketNumbers: [sameGroup.ticketNumber, other.ticketNumber],
        },
      },
      // 老的手工关联记录：没有 metadata，对端只在 description 里
      { ticketId: a.id, action: 'RELATION_ADDED', description: `Admin 关联了工单 ${other.ticketNumber}（RELATES_TO）` },
      { ticketId: a.id, action: 'RELATION_ADDED', description: `Admin 关联了工单 ${sameGroup.ticketNumber}（RELATES_TO）` },
      // 复发关联：metadata 带 previousTicketId
      {
        ticketId: a.id, action: 'RELATION_ADDED', isAutomatic: true,
        description: `同一告警再次触发，前序工单 ${other.ticketNumber}`,
        metadata: { recurrence: true, alertId: 'al-x', previousTicketId: other.id },
      },
    ],
  })
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  await prisma.ticketRelation.deleteMany({ where: { sourceTicket: { tenantId } } })
  await prisma.ticketTimeline.deleteMany({ where: { ticket: { tenantId } } })
  await prisma.ticket.deleteMany({ where: { tenantId } })
  await purgeAuditLogs(prisma, { tenantId })
  await prisma.user.deleteMany({ where: { tenantId } })
  await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  await prisma.$disconnect()
})

const detail = async (user: any) => {
  authUser = user
  const res = await app.request(`/${mine}`)
  expect(res.status).toBe(200)
  return (await res.json()).data
}

describe.skipIf(!hasDb)('工单详情：关联按查看人可见范围收口', () => {
  it('GROUP 模式的 L1：别组关联只给个数，标题与单号不出现在详情任何位置', async () => {
    const d = await detail(l1)
    expect(d.relations.map((r: any) => r.targetTicketId)).toEqual([sameGroup.id])
    expect(d.hiddenRelationCount).toBe(1)

    const chain = d.timeline.filter((e: any) => e.metadata?.attackChain)
    expect(chain).toHaveLength(2)
    for (const e of chain) {
      expect(e.description).toBe('因同一实体 sourceIps=203.0.113.9 的更高严重度告警自动关联了 ' + e.metadata.linkedCount + ' 张同实体工单')
      expect(e.metadata.relatedTicketIds).not.toContain(other.id)
    }
    expect(chain.map((e: any) => e.metadata.linkedCount).sort()).toEqual([1, 2])
    // 看得到的那张仍保留在 metadata 里（有权限的人可从关联区块点进去）
    expect(chain.find((e: any) => e.metadata.linkedCount === 2).metadata.relatedTicketNumbers).toEqual([sameGroup.ticketNumber])

    const json = JSON.stringify(d)
    expect(json).not.toContain(SECRET_TITLE)
    expect(json).not.toContain(other.ticketNumber)
  })

  it('手工 / 复发 / 已解除的关联记录：看不到的对端单号一律收成计数，看得到的原样', async () => {
    // 管理员走真实接口加一条指向别组单的关联再解除：关联区块里没有了，时间线里两条都还在
    authUser = admin
    expect((await app.request(`/${mine}/relations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetTicketId: removedPeer.id, relationType: 'RELATES_TO' }),
    })).status).toBe(201)
    const rel = await prisma.ticketRelation.findFirst({ where: { sourceTicketId: mine, targetTicketId: removedPeer.id } })
    expect((await app.request(`/${mine}/relations/${rel.id}`, { method: 'DELETE' })).status).toBe(200)

    const d = await detail(l1)
    const descs = d.timeline.filter((e: any) => !e.metadata?.attackChain && e.action.startsWith('RELATION_')).map((e: any) => e.description)
    expect(descs.sort()).toEqual(
      [
        '关联了 1 张你无权查看的工单', // 老手工记录（只靠 description 认出对端）
        '关联了 1 张你无权查看的工单', // 复发记录
        '关联了 1 张你无权查看的工单', // 新手工记录（metadata.targetTicketId）
        '移除了与 1 张你无权查看的工单的关联',
        `Admin 关联了工单 ${sameGroup.ticketNumber}（RELATES_TO）`,
      ].sort()
    )
    const redacted = d.timeline.filter((e: any) => e.metadata?.hiddenLinkedCount === 1)
    expect(redacted).toHaveLength(4)
    for (const e of redacted) {
      expect(e.metadata.previousTicketId).toBeUndefined()
      expect(e.metadata.targetTicketId).toBeUndefined()
    }
    const json = JSON.stringify(d)
    for (const v of [other.ticketNumber, other.id, removedPeer.ticketNumber, removedPeer.id, SECRET_TITLE]) {
      expect(json).not.toContain(v)
    }

    // 管理层看到原文
    const full = JSON.stringify(await detail(admin))
    expect(full).toContain(`同一告警再次触发，前序工单 ${other.ticketNumber}`)
    expect(full).toContain(removedPeer.id)
  })

  it('管理层（全租户范围）：关联与时间线原样', async () => {
    const d = await detail(admin)
    expect(d.relations.map((r: any) => r.targetTicketId).sort()).toEqual([other.id, sameGroup.id].sort())
    expect(d.hiddenRelationCount).toBe(0)
    expect(JSON.stringify(d)).toContain(SECRET_TITLE)
    const chain = d.timeline.filter((e: any) => e.metadata?.attackChain)
    expect(chain.every((e: any) => e.description.includes(other.ticketNumber))).toBe(true)
  })
})
