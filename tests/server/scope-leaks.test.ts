// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { purgeAuditLogs } from '../helpers/audit-log'

/**
 * 记录范围的几处旁路（真库回归）：
 *  - @提及：内部评论不能把内容推给报单人 / 看不到这张单的人；同名不猜
 *  - 关注人：被加的人必须能看到这张单
 *  - 仪表盘 /stats /trends /reports：工单类数字与「最近工单」按查看者范围统计
 *  - /trends?days 校验
 *  - 报表 SLA 合规率按去重的违约工单计，不会因一张单多节点违约而算成负数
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
let authUser: any = { userId: 'u', name: 'U', role: 'OPS_ADMIN', assignmentGroups: [] }
vi.mock('../../server/middleware/auth', async () => {
  const { assertReporterAllowed } = await import('../../server/middleware/reporter-guard')
  return {
    auth: () => async (c: any, next: any) => {
      const user = { ...authUser, tenantId: authTenantId }
      assertReporterAllowed(user, c.req.path, c.req.method)
      c.set('tenantId', authTenantId)
      c.set('user', user)
      await next()
    },
    requireRoles: () => async (_c: any, next: any) => next(),
  }
})

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let app: any
let computeReportMetrics: any
let tenantId = ''
const ids: Record<string, string> = {}

function asUser(userId: string, role: string, groups: string[], name = 'T') {
  authUser = { userId, name, role, assignmentGroups: groups }
}
const asL1 = () => asUser(ids.l1, 'L1_ANALYST', ['l1-triage'], 'L1')
const asMgr = () => asUser(ids.mgr, 'SOC_MANAGER', ['soc-team'], 'Manager')

async function mkUser(name: string, role: string, groups: string[]) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  const u = await prisma.user.create({
    data: {
      tenantId, username: `sl-${stamp}`, email: `sl-${stamp}@test.local`,
      password: 'x', name, role: role as never, assignmentGroups: groups,
    },
    select: { id: true },
  })
  return u.id
}

async function mkTicket(title: string, extra: any = {}) {
  return (
    await prisma.ticket.create({
      data: {
        tenantId,
        ticketNumber: `TKT-SL-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
        title, description: 'x', priority: 'P3', source: 'API', status: 'NEW',
        ...extra,
      },
      select: { id: true, ticketNumber: true },
    })
  )
}

async function setVisibility(v: string) {
  await prisma.tenant.update({ where: { id: tenantId }, data: { ticketVisibility: v } })
}

async function mentionNotified(userId: string) {
  return prisma.notification.count({ where: { tenantId, userId, type: 'MENTION' } })
}

async function comment(ticketId: string, body: any) {
  await prisma.notification.deleteMany({ where: { tenantId, type: 'MENTION' } })
  const res = await app.request(`/api/tickets/${ticketId}/comments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  expect(res.status).toBe(201)
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ computeReportMetrics } = await import('../../server/services/report-metrics'))
  const { Hono } = await import('hono')
  const { errorHandler } = await import('../../server/middleware/error-handler')
  const { ticketRoutes } = await import('../../server/routes/tickets')
  const { dashboardRoutes } = await import('../../server/routes/dashboard')

  app = new Hono()
  app.onError(errorHandler)
  app.route('/api/tickets', ticketRoutes)
  app.route('/api/dashboard', dashboardRoutes)

  const t = await prisma.tenant.create({ data: { name: 'sl-test ' + Date.now() }, select: { id: true } })
  tenantId = t.id
  authTenantId = tenantId

  ids.l1 = await mkUser('L1', 'L1_ANALYST', ['l1-triage'])
  ids.l1b = await mkUser('L1 同组', 'L1_ANALYST', ['l1-triage'])
  ids.l2 = await mkUser('L2 别组', 'L2_ANALYST', ['l2-investigation'])
  ids.mgr = await mkUser('Manager', 'SOC_MANAGER', ['soc-team'])
  ids.customer = await mkUser('客户张三', 'CUSTOMER_USER', [])
  // 两个同名的有资格用户：按名字提及时必须判为歧义
  ids.dupA = await mkUser('重名', 'L2_ANALYST', ['l1-triage'])
  ids.dupB = await mkUser('重名', 'L2_ANALYST', ['l1-triage'])

  // 客户提的单，分在 L1 组
  const own = await mkTicket('客户提的单', { assignmentGroup: 'l1-triage', createdById: ids.customer })
  ids.l1Ticket = own.id
  const other = await mkTicket('L2 组的机密单 SECRET-TITLE', { assignmentGroup: 'l2-investigation' })
  ids.l2Ticket = other.id
  ids.l2TicketNumber = other.ticketNumber
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  await prisma.notification.deleteMany({ where: { tenantId } })
  await prisma.ticketWatcher.deleteMany({ where: { tenantId } })
  await prisma.slaBreach.deleteMany({ where: { tenantId } })
  await prisma.slaRule.deleteMany({ where: { tenantId } })
  await prisma.ticketComment.deleteMany({ where: { ticket: { tenantId } } })
  await prisma.ticketTimeline.deleteMany({ where: { ticket: { tenantId } } })
  await prisma.ticket.deleteMany({ where: { tenantId } })
  await purgeAuditLogs(prisma, { tenantId })
  await prisma.user.deleteMany({ where: { tenantId } })
  await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('#5 @提及收件人（真库）', () => {
  it('内部评论 @客户：即使客户是提单人、能看到这张单，也不通知', async () => {
    asMgr()
    await comment(ids.l1Ticket, { content: '内部：@客户张三 疑似内鬼', isInternal: true, mentions: ['客户张三'] })
    expect(await mentionNotified(ids.customer)).toBe(0)
    // 按 id 也不行
    await comment(ids.l1Ticket, { content: '内部', isInternal: true, mentionUserIds: [ids.customer] })
    expect(await mentionNotified(ids.customer)).toBe(0)
  })

  it('对外评论 @提单客户：他看得到这张单，可以通知', async () => {
    asMgr()
    await comment(ids.l1Ticket, { content: '@客户张三 请确认', isInternal: false, mentions: ['客户张三'] })
    expect(await mentionNotified(ids.customer)).toBe(1)
  })

  it('GROUP 模式下 @看不到这张单的别组分析师：不通知', async () => {
    await setVisibility('GROUP')
    try {
      asMgr()
      await comment(ids.l1Ticket, { content: '@L2 别组 看下', isInternal: true, mentions: ['L2 别组'] })
      expect(await mentionNotified(ids.l2)).toBe(0)
      await comment(ids.l1Ticket, { content: '@L1 同组', isInternal: true, mentions: ['L1 同组'] })
      expect(await mentionNotified(ids.l1b)).toBe(1)
    } finally {
      await setVisibility('TENANT')
    }
  })

  it('按名字提及同名者（歧义）不通知；按 id 提及精确命中', async () => {
    asMgr()
    await comment(ids.l1Ticket, { content: '@重名', isInternal: true, mentions: ['重名'] })
    expect(await mentionNotified(ids.dupA)).toBe(0)
    expect(await mentionNotified(ids.dupB)).toBe(0)

    await comment(ids.l1Ticket, { content: '@重名', isInternal: true, mentionUserIds: [ids.dupA] })
    expect(await mentionNotified(ids.dupA)).toBe(1)
    expect(await mentionNotified(ids.dupB)).toBe(0)
  })

  it('不通知自己', async () => {
    asMgr()
    await comment(ids.l1Ticket, { content: '@Manager', isInternal: true, mentionUserIds: [ids.mgr] })
    expect(await mentionNotified(ids.mgr)).toBe(0)
  })
})

describe.skipIf(!hasDb)('#7 关注人可见性（真库）', () => {
  async function addWatcher(ticketId: string, userId: string) {
    return app.request(`/api/tickets/${ticketId}/watchers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId }),
    })
  }

  it('GROUP 模式下不能把看不到这张单的人加成关注人', async () => {
    await setVisibility('GROUP')
    try {
      asMgr()
      const res = await addWatcher(ids.l1Ticket, ids.l2)
      expect(res.status).toBe(400)
      expect(await prisma.ticketWatcher.count({ where: { tenantId, userId: ids.l2 } })).toBe(0)

      const ok = await addWatcher(ids.l1Ticket, ids.l1b)
      expect(ok.status).toBe(201)
    } finally {
      await setVisibility('TENANT')
    }
  })

  it('TENANT 模式下同租户分析师照常可加（行为不变）', async () => {
    asMgr()
    const res = await addWatcher(ids.l1Ticket, ids.l2)
    expect(res.status).toBe(201)
  })
})

describe.skipIf(!hasDb)('#6 仪表盘按范围统计（真库）', () => {
  it('GROUP 下 L1 的 /stats 看不到别组工单的标题与计数', async () => {
    await setVisibility('GROUP')
    try {
      asL1()
      const res = await app.request('/api/dashboard/stats')
      expect(res.status).toBe(200)
      const { data } = await res.json()
      const titles = data.recentTickets.map((t: any) => t.title)
      expect(titles).toContain('客户提的单')
      expect(titles).not.toContain('L2 组的机密单 SECRET-TITLE')
      expect(data.tickets.total).toBe(1)

      // 管理层豁免，仍看全租户
      asMgr()
      const all = await (await app.request('/api/dashboard/stats')).json()
      expect(all.data.tickets.total).toBe(2)
    } finally {
      await setVisibility('TENANT')
    }
  })

  it('GROUP 下 L1 的 /trends 与 /reports 只计本范围工单', async () => {
    await setVisibility('GROUP')
    try {
      asL1()
      const trends = await (await app.request('/api/dashboard/trends?days=7')).json()
      const created = trends.data.tickets.reduce((n: number, d: any) => n + d.created, 0)
      expect(created).toBe(1)

      const rep = await (await app.request('/api/dashboard/reports/weekly')).json()
      expect(rep.data.tickets.totalCreated).toBe(1)

      const csv = await (await app.request('/api/dashboard/reports/weekly?format=csv')).text()
      expect(csv).toContain('Tickets,Total Created,1')
    } finally {
      await setVisibility('TENANT')
    }
  })
})

describe.skipIf(!hasDb)('#16 /trends 参数校验（真库）', () => {
  it.each(['abc', '0', '-3', '366', '1.5'])('days=%s 返回 400 而不是 500', async (d) => {
    asMgr()
    const res = await app.request(`/api/dashboard/trends?days=${d}`)
    expect(res.status).toBe(400)
  })

  it('缺省与边界值正常', async () => {
    asMgr()
    expect((await app.request('/api/dashboard/trends')).status).toBe(200)
    expect((await app.request('/api/dashboard/trends?days=1')).status).toBe(200)
    expect((await app.request('/api/dashboard/trends?days=365')).status).toBe(200)
  })
})

describe.skipIf(!hasDb)('#9 SLA 合规率按违约工单去重（真库）', () => {
  it('一张单两个节点违约只算一张，合规率不会变负', async () => {
    const rule = await prisma.slaRule.create({
      data: {
        tenantId, name: 'sl-rule', ticketPriority: 'P3',
        businessHoursConfig: {}, nonBusinessHoursConfig: {},
      },
    })
    for (const node of ['firstResponse', 'resolve', 'close']) {
      await prisma.slaBreach.create({
        data: {
          tenantId, ticketId: ids.l2Ticket, ticketNumber: ids.l2TicketNumber, slaRuleId: rule.id,
          breachedNode: node, dueAt: new Date(), breachedAt: new Date(), delayMinutes: 5,
        },
      })
    }
    const start = new Date(Date.now() - 24 * 3600_000)
    const m = await computeReportMetrics(tenantId, start, new Date())
    // 2 张单、1 张违约（3 条记录）→ 50%；旧口径是 (2-3)/2 = -50%
    expect(m.tickets.totalCreated).toBe(2)
    expect(m.tickets.slaComplianceRate).toBe(50)

    // /stats 的违约卡同样按张数
    asMgr()
    const stats = await (await app.request('/api/dashboard/stats')).json()
    expect(stats.data.tickets.breached).toBe(1)

    // GROUP 下 L1 看不到那张违约单，违约卡为 0
    await setVisibility('GROUP')
    try {
      asL1()
      const l1 = await (await app.request('/api/dashboard/stats')).json()
      expect(l1.data.tickets.breached).toBe(0)
    } finally {
      await setVisibility('TENANT')
    }
  })
})
