// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { purgeAuditLogs } from '../helpers/audit-log'

/**
 * 工单关注人的回归测试。
 *
 * 这个功能的**全部价值在通知**：一张只能看的名单等于没做。所以真正要钉住的是：
 *   1. 关注人真的进了收件人（站内通知 + 邮件收件人两条路都要）；
 *   2. 去重 —— 关注人同时是负责人/创建人时，只收一份；
 *   3. 事件挑选：建单/指派不打扰关注人，评论/解决/升级/SLA 才通知；
 *   4. 租户隔离：别的租户的人加不进来，也删不掉我的关注记录；
 *   5. 报单人（CUSTOMER_USER）不能被加成关注人 —— 关注人会收到内部处置内容。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

// 队列被 mock 掉：邮件不会真发，但 add() 的入参就是「收件人是谁」的证据
const queued: any[] = []
vi.mock('../../server/lib/queue', () => {
  const fake = {
    add: vi.fn(async (name: string, data: any) => {
      queued.push({ name, data })
      return { id: 'job' }
    }),
    upsertJobScheduler: vi.fn(async () => ({})),
    removeJobScheduler: vi.fn(async () => true),
  }
  return {
    slaAttachQueue: fake, slaCheckQueue: fake, notificationQueue: fake,
    aiTriageQueue: fake, ldapSyncQueue: fake, retentionQueue: fake,
    automationQueue: fake, reportQueue: fake,
  }
})

vi.mock('../../server/services/license', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return { ...actual, hasFeature: () => true }
})

let authTenantId = ''
let authUserId = 'test-user'
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', authTenantId)
    c.set('user', { userId: authUserId, name: 'Tester', role: 'OPS_ADMIN', tenantId: authTenantId })
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let listWatchers: any
let addWatcher: any
let removeWatcher: any
let watcherUserIds: any
let triggerNotification: any
let ticketRoutes: any

let tenantId = ''
let otherTenantId = ''
const u: Record<string, string> = {}
const mail: Record<string, string> = {}
let ticketId = ''
let ticketNumber = ''

async function mkUser(tid: string, key: string, role: string) {
  const n = `${key}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  const user = await prisma.user.create({
    data: {
      tenantId: tid,
      username: n,
      email: `${n}@wt.test`,
      password: 'x',
      name: key,
      role: role as never,
    },
    select: { id: true, email: true },
  })
  return user
}

/** 某次通知的邮件收件人（队列里最后一条 email 任务） */
function lastEmailRecipients(): string[] {
  const job = [...queued].reverse().find((j) => j.data?.kind === 'email')
  return job ? job.data.email.to : []
}

async function notify(event: string, extra?: any) {
  queued.length = 0
  await prisma.notification.deleteMany({ where: { tenantId, entityId: ticketId } })
  await triggerNotification(
    event,
    {
      id: ticketId,
      tenantId,
      ticketNumber,
      title: 'watcher test',
      priority: 'P2',
      status: 'IN_PROGRESS',
      assigneeId: u.assignee,
      createdById: u.creator,
    },
    extra
  )
  const rows = await prisma.notification.findMany({
    where: { tenantId, entityId: ticketId },
    select: { userId: true },
  })
  return { inApp: rows.map((r: any) => r.userId), emails: lastEmailRecipients() }
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ listWatchers, addWatcher, removeWatcher, watcherUserIds } = await import(
    '../../server/services/watcher'
  ))
  ;({ triggerNotification } = await import('../../server/services/notification'))
  ;({ ticketRoutes } = await import('../../server/routes/tickets'))

  const t = await prisma.tenant.create({ data: { name: 'wt-test ' + Date.now() }, select: { id: true } })
  tenantId = t.id
  authTenantId = tenantId
  const o = await prisma.tenant.create({ data: { name: 'wt-other ' + Date.now() }, select: { id: true } })
  otherTenantId = o.id

  for (const [key, role] of [
    ['assignee', 'L2_ANALYST'],
    ['creator', 'L1_ANALYST'],
    ['watcher', 'L2_ANALYST'],   // 只关注，不是负责人也不是创建人
    ['customer', 'CUSTOMER_USER'],
  ] as const) {
    const user = await mkUser(tenantId, key, role)
    u[key] = user.id
    mail[key] = user.email
  }
  const outsider = await mkUser(otherTenantId, 'outsider', 'L2_ANALYST')
  u.outsider = outsider.id
  authUserId = u.assignee

  const ticket = await prisma.ticket.create({
    data: {
      tenantId,
      ticketNumber: `TKT-WT-${Date.now()}`,
      title: 'watcher test',
      description: 'x',
      priority: 'P2',
      source: 'API',
      status: 'IN_PROGRESS',
      assigneeId: u.assignee,
      createdById: u.creator,
    },
    select: { id: true, ticketNumber: true },
  })
  ticketId = ticket.id
  ticketNumber = ticket.ticketNumber

  // 一个订阅了全部关心事件的邮件通道 —— 没有它就没有邮件收件人可看
  await prisma.notificationChannel.create({
    data: {
      tenantId,
      name: 'wt-smtp',
      type: 'EMAIL',
      events: [
        'TICKET_CREATED', 'TICKET_ASSIGNED', 'TICKET_RESOLVED',
        'TICKET_COMMENTED', 'TICKET_ESCALATED', 'SLA_WARNING', 'SLA_BREACHED',
      ],
      config: { host: 'smtp.test', port: 25, fromAddress: 'noreply@wt.test' },
    },
  })
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  for (const tid of [tenantId, otherTenantId]) {
    await prisma.ticketWatcher.deleteMany({ where: { tenantId: tid } })
    await prisma.notification.deleteMany({ where: { tenantId: tid } })
    await prisma.notificationChannel.deleteMany({ where: { tenantId: tid } })
    await prisma.ticketTimeline.deleteMany({ where: { ticket: { tenantId: tid } } })
    await prisma.ticket.deleteMany({ where: { tenantId: tid } })
    await prisma.user.deleteMany({ where: { tenantId: tid } })
    await purgeAuditLogs(prisma, { tenantId: tid })
    await prisma.tenant.delete({ where: { id: tid } }).catch(() => {})
  }
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('关注人名单（真库）', () => {
  it('加人、列出、重复加不报错也不多出一条', async () => {
    await addWatcher({ tenantId, ticketId, userId: u.watcher, addedById: u.assignee })
    const again = await addWatcher({ tenantId, ticketId, userId: u.watcher, addedById: u.creator })
    expect(again.addedById).toBe(u.assignee) // 第一次的记录，没被覆盖

    const list = await listWatchers(tenantId, ticketId)
    expect(list).toHaveLength(1)
    expect(list[0].user.name).toBe('watcher')
    expect(await watcherUserIds(tenantId, ticketId)).toEqual([u.watcher])
  })

  it('别的租户删不掉我的关注记录', async () => {
    expect(await removeWatcher(otherTenantId, ticketId, u.watcher)).toBe(false)
    expect(await watcherUserIds(tenantId, ticketId)).toEqual([u.watcher])
  })
})

describe.skipIf(!hasDb)('关注人进通知收件人（真库）', () => {
  it('评论：关注人收到站内通知与邮件', async () => {
    const { inApp, emails } = await notify('TICKET_COMMENTED', {
      authorName: 'Tester',
      commentPreview: 'hi',
    })
    expect(inApp).toContain(u.watcher)
    expect(emails).toContain(mail.watcher)
    // 负责人/创建人照旧
    expect(inApp).toContain(u.assignee)
    expect(inApp).toContain(u.creator)
  })

  it('去重：关注人同时是负责人时只收一份', async () => {
    await addWatcher({ tenantId, ticketId, userId: u.assignee, addedById: u.creator })
    const { inApp, emails } = await notify('TICKET_COMMENTED', { authorName: 'T', commentPreview: 'x' })

    expect(inApp.filter((id) => id === u.assignee)).toHaveLength(1)
    expect(emails.filter((e) => e === mail.assignee)).toHaveLength(1)
    expect(new Set(inApp).size).toBe(inApp.length)
    expect(new Set(emails).size).toBe(emails.length)

    await removeWatcher(tenantId, ticketId, u.assignee)
  })

  it('SLA 违约：关注人收到（负责人之外的旁观者也要知道）', async () => {
    const { inApp, emails } = await notify('SLA_BREACHED', { slaNode: 'RESPONSE', slaDelayMinutes: 10 })
    expect(inApp).toContain(u.watcher)
    expect(emails).toContain(mail.watcher)
  })

  it('建单与指派不打扰关注人', async () => {
    const created = await notify('TICKET_CREATED')
    expect(created.inApp).not.toContain(u.watcher)
    expect(created.emails).not.toContain(mail.watcher)

    const assigned = await notify('TICKET_ASSIGNED')
    expect(assigned.inApp).not.toContain(u.watcher)
    expect(assigned.emails).not.toContain(mail.watcher)
  })

  it('关掉邮件通知偏好的关注人不收邮件，但站内通知照收', async () => {
    await prisma.user.update({ where: { id: u.watcher }, data: { emailNotifications: false } })
    const { inApp, emails } = await notify('TICKET_RESOLVED')
    expect(emails).not.toContain(mail.watcher)
    expect(inApp).toContain(u.watcher)
    await prisma.user.update({ where: { id: u.watcher }, data: { emailNotifications: true } })
  })
})

describe.skipIf(!hasDb)('关注人路由（真库）', () => {
  const req = (path: string, init?: RequestInit) =>
    ticketRoutes.request(path, init)

  const postWatcher = (userId: string) =>
    req(`/${ticketId}/watchers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId }),
    })

  it('GET 列出关注人', async () => {
    const res = await req(`/${ticketId}/watchers`)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.map((w: any) => w.userId)).toContain(u.watcher)
  })

  it('POST 把别人加进来；再加自己走同一条路由', async () => {
    expect((await postWatcher(u.creator)).status).toBe(201)
    expect((await postWatcher(authUserId)).status).toBe(201)
    expect(await watcherUserIds(tenantId, ticketId)).toEqual(
      expect.arrayContaining([u.watcher, u.creator, authUserId])
    )
  })

  it('别的租户的用户加不进来', async () => {
    const res = await postWatcher(u.outsider)
    expect(res.status).toBe(400)
    expect(await watcherUserIds(tenantId, ticketId)).not.toContain(u.outsider)
  })

  it('客户联系人不能被加成关注人', async () => {
    expect((await postWatcher(u.customer)).status).toBe(400)
  })

  it('DELETE 取消关注；没关注过的返回 404', async () => {
    expect((await req(`/${ticketId}/watchers/${u.creator}`, { method: 'DELETE' })).status).toBe(200)
    expect((await req(`/${ticketId}/watchers/${u.creator}`, { method: 'DELETE' })).status).toBe(404)
    expect(await watcherUserIds(tenantId, ticketId)).not.toContain(u.creator)
  })

  it('工单不属于本租户时 404，不泄露名单', async () => {
    const foreign = await prisma.ticket.create({
      data: {
        tenantId: otherTenantId,
        ticketNumber: `TKT-WT-O-${Date.now()}`,
        title: 'other', description: 'x', priority: 'P3', source: 'API',
      },
      select: { id: true },
    })
    expect((await req(`/${foreign.id}/watchers`)).status).toBe(404)
  })
})
