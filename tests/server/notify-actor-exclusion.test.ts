// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'

/**
 * 触发操作的人不该收到自己动作的通知。
 *
 * 修掉的问题：整条通知链路此前都不接 actorId —— 负责人自己回一条评论，系统立刻
 * 给他自己发一封「工单有新评论」的邮件加一条站内通知。只有 @提及 那段单独排除了。
 *
 * why 现在才值得修：单人时只是烦。接上关注人之后，一个既是负责人又关注了这单的人，
 * 每次自己操作都会收到自己的回声 —— 而通知一旦变成噪声，人就会去关掉它，
 * 真正该看的 SLA 违约也跟着看不见了。
 *
 * 两条路都要钉：邮件收件人（resolveRecipients）与站内通知（resolveRecipientIds）。
 * 只修一条会得到「站内没有、邮箱里有」这种更难查的分裂。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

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
    automationQueue: fake, reportQueue: fake, recurringTicketQueue: fake,
    inboundMailQueue: fake,
  }
})

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let triggerNotification: any

let tenantId = ''
const u: Record<string, string> = {}
const mail: Record<string, string> = {}
let ticketId = ''
let ticketNumber = ''

async function mkUser(key: string, role: string) {
  const n = `${key}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  return prisma.user.create({
    data: {
      tenantId,
      username: n,
      email: `${n}@ax.test`,
      password: 'x',
      name: key,
      role: role as never,
    },
    select: { id: true, email: true },
  })
}

function lastEmailRecipients(): string[] {
  const job = [...queued].reverse().find((j) => j.data?.kind === 'email')
  return job ? job.data.email.to : []
}

/** 发一次通知，返回站内收件人 id 与邮件收件人地址 */
async function notify(event: string, actorId?: string | null, extra?: any) {
  queued.length = 0
  await prisma.notification.deleteMany({ where: { tenantId, entityId: ticketId } })
  await triggerNotification(
    event,
    {
      id: ticketId,
      tenantId,
      ticketNumber,
      title: 'actor test',
      priority: 'P2',
      status: 'IN_PROGRESS',
      assigneeId: u.assignee,
      createdById: u.creator,
      actorId,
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
  ;({ triggerNotification } = await import('../../server/services/notification'))

  const t = await prisma.tenant.create({
    data: { name: 'ax-test ' + Date.now() },
    select: { id: true },
  })
  tenantId = t.id

  for (const [key, role] of [
    ['assignee', 'L2_ANALYST'],
    ['creator', 'L1_ANALYST'],
    ['manager', 'SOC_MANAGER'],
  ] as const) {
    const user = await mkUser(key, role)
    u[key] = user.id
    mail[key] = user.email
  }

  const ticket = await prisma.ticket.create({
    data: {
      tenantId,
      ticketNumber: `TKT-AX-${Date.now()}`,
      title: 'actor test',
      description: 'x',
      source: 'MANUAL',
      priority: 'P2',
      status: 'IN_PROGRESS',
      assigneeId: u.assignee,
      createdById: u.creator,
    },
    select: { id: true, ticketNumber: true },
  })
  ticketId = ticket.id
  ticketNumber = ticket.ticketNumber

  // 订阅了全部事件的邮件通道，否则邮件那条路不会被走到
  await prisma.notificationChannel.create({
    data: {
      tenantId,
      name: 'ax-mail',
      type: 'EMAIL',
      enabled: true,
      events: [
        'TICKET_CREATED', 'TICKET_ASSIGNED', 'TICKET_RESOLVED',
        'TICKET_COMMENTED', 'TICKET_ESCALATED', 'SLA_WARNING', 'SLA_BREACHED',
      ],
      config: { host: 'smtp.test', port: 25, fromAddress: 'noreply@ax.test' },
    },
  })
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  await prisma.notification.deleteMany({ where: { tenantId } })
  await prisma.notificationChannel.deleteMany({ where: { tenantId } })
  await prisma.ticket.deleteMany({ where: { tenantId } })
  await prisma.user.deleteMany({ where: { tenantId } })
  await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  await prisma.$disconnect()
})

describe.runIf(hasDb)('个人通知偏好（偏好设置 → 协作提醒）', () => {
  const setPrefs = (data: object) => prisma.user.update({ where: { id: u.creator }, data })
  const matrix = (row: string, cell: object) => ({ preferences: { notifications: { matrix: { [row]: cell } } } })
  afterEach(() => setPrefs({ preferences: {}, emailNotifications: true, pushNotifications: true }))

  it('按事件关掉站内：只少站内这一条，邮件与别人照收，其他事件照收', async () => {
    await setPrefs(matrix('customer-replied', { inApp: false }))
    const r = await notify('TICKET_COMMENTED', undefined, { authorName: 'x', commentPreview: 'hi' })
    expect(r.inApp).not.toContain(u.creator)
    expect(r.emails).toContain(mail.creator)
    expect(r.inApp).toContain(u.assignee)
    expect((await notify('TICKET_RESOLVED')).inApp).toContain(u.creator)
  })

  it('按事件关掉邮件：站内照收', async () => {
    await setPrefs(matrix('customer-replied', { email: false }))
    const r = await notify('TICKET_COMMENTED', undefined, { authorName: 'x', commentPreview: 'hi' })
    expect(r.emails).not.toContain(mail.creator)
    expect(r.inApp).toContain(u.creator)
  })

  it('站内总开关关掉：工单事件都不进站内，邮件照收', async () => {
    await setPrefs({ pushNotifications: false })
    const r = await notify('TICKET_RESOLVED')
    expect(r.inApp).not.toContain(u.creator)
    expect(r.emails).toContain(mail.creator)
  })
})

it.runIf(hasDb)('SLA 站内通知用中文节点名，不露出字段名', async () => {
  await notify('SLA_BREACHED', undefined, { slaNode: 'close', slaDelayMinutes: 5 })
  const row = await prisma.notification.findFirst({ where: { tenantId, type: 'SLA_BREACHED' } })
  expect(row.message).toBe('关闭超时 5 分钟')
})

describe.runIf(hasDb)('触发者不收自己动作的通知', () => {
  it('负责人自己评论：站内与邮件都不再发给他自己，创建人照收', async () => {
    const r = await notify('TICKET_COMMENTED', u.assignee, {
      authorName: 'assignee',
      commentPreview: 'hi',
    })
    expect(r.inApp).not.toContain(u.assignee)
    expect(r.emails).not.toContain(mail.assignee)
    // 别人照收 —— 排除的是触发者，不是把这条通知整个关掉
    expect(r.inApp).toContain(u.creator)
    expect(r.emails).toContain(mail.creator)
  })

  it('创建人自己评论：不发给创建人，负责人照收', async () => {
    const r = await notify('TICKET_COMMENTED', u.creator, {
      authorName: 'creator',
      commentPreview: 'hi',
    })
    expect(r.inApp).not.toContain(u.creator)
    expect(r.emails).not.toContain(mail.creator)
    expect(r.inApp).toContain(u.assignee)
    expect(r.emails).toContain(mail.assignee)
  })

  it('结案：操作人自己不收「工单已解决」', async () => {
    const r = await notify('TICKET_RESOLVED', u.assignee)
    expect(r.inApp).not.toContain(u.assignee)
    expect(r.emails).not.toContain(mail.assignee)
    expect(r.inApp).toContain(u.creator)
  })

  it('管理员也不例外 —— 管理员那条收件人分支同样按 id 排除', async () => {
    // TICKET_ESCALATED 会额外通知 SOC_MANAGER / OPS_ADMIN
    const r = await notify('TICKET_ESCALATED', u.manager, {
      fromLevel: 'L1',
      toLevel: 'L2',
    })
    expect(r.inApp).not.toContain(u.manager)
    expect(r.emails).not.toContain(mail.manager)
    expect(r.inApp).toContain(u.assignee)
  })

  it('机器触发（actorId 缺省）：谁都不排除，行为与改动前一致', async () => {
    // SLA worker / 告警 webhook / 邮件建单 / 周期工单都不传 actorId
    const r = await notify('TICKET_RESOLVED', undefined)
    expect(r.inApp).toEqual(expect.arrayContaining([u.assignee, u.creator]))
    expect(r.emails).toEqual(expect.arrayContaining([mail.assignee, mail.creator]))
  })

  it('actorId 传 null 与缺省同义', async () => {
    const r = await notify('TICKET_RESOLVED', null)
    expect(r.inApp).toContain(u.assignee)
  })

  it('触发者是唯一收件人时收件人为空，不是回落成全员', async () => {
    // 自己建单、自己是负责人、自己结案 —— 没人需要被通知
    const solo = await prisma.ticket.create({
      data: {
        tenantId,
        ticketNumber: `TKT-AX-SOLO-${Date.now()}`,
        title: 'solo',
        description: 'x',
        source: 'MANUAL',
        priority: 'P3',
        status: 'IN_PROGRESS',
        assigneeId: u.assignee,
        createdById: u.assignee,
      },
      select: { id: true, ticketNumber: true },
    })
    queued.length = 0
    await triggerNotification('TICKET_RESOLVED', {
      id: solo.id,
      tenantId,
      ticketNumber: solo.ticketNumber,
      title: 'solo',
      priority: 'P3',
      status: 'RESOLVED',
      assigneeId: u.assignee,
      createdById: u.assignee,
      actorId: u.assignee,
    })
    const rows = await prisma.notification.findMany({
      where: { tenantId, entityId: solo.id },
      select: { userId: true },
    })
    expect(rows).toEqual([])
    expect(lastEmailRecipients()).toEqual([])
  })
})
