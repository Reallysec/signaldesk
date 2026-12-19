// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

/**
 * 服务台成员的评论通知：发给报单人的署名统一「服务台」，不暴露分析员姓名，
 * 与门户详情同一口径；发给内部人员的照旧带真名。邮件与站内信两条路都钉。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

/* eslint-disable @typescript-eslint/no-explicit-any */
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

let prisma: any
let triggerNotification: any
let tenantId = ''
const u: Record<string, { id: string; email: string }> = {}
let ticket: { id: string; ticketNumber: string }

async function mkUser(key: string, name: string, role: string) {
  const n = `${key}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  return prisma.user.create({
    data: { tenantId, username: n, email: `${n}@sig.test`, password: 'x', name, role: role as never },
    select: { id: true, email: true },
  })
}

async function notify(event: string, actor: string | null, extra: Record<string, unknown>) {
  queued.length = 0
  await prisma.notification.deleteMany({ where: { tenantId, entityId: ticket.id } })
  await triggerNotification(
    event,
    {
      id: ticket.id, tenantId, ticketNumber: ticket.ticketNumber, title: 'sig test', priority: 'P2', status: 'IN_PROGRESS',
      assigneeId: u.assignee.id, assigneeName: '负责人张三', createdById: u.reporter.id, actorId: actor ? u[actor].id : null,
    },
    extra
  )
  const emails = queued.filter((j) => j.data?.kind === 'email').map((j) => j.data.email)
  const inApp = await prisma.notification.findMany({ where: { tenantId, entityId: ticket.id }, select: { userId: true, title: true, message: true } })
  return { emails, inApp }
}

const comment = (actor: string, authorName: string, authorIsStaff: boolean, extra: Record<string, unknown> = {}) =>
  notify('TICKET_COMMENTED', actor, { authorName, authorIsStaff, commentPreview: '我们已隔离主机', ...extra })

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ triggerNotification } = await import('../../server/services/notification'))
  tenantId = (await prisma.tenant.create({ data: { name: 'sig-test ' + Date.now() }, select: { id: true } })).id
  u.assignee = await mkUser('assignee', '负责人张三', 'L2_ANALYST')
  u.replier = await mkUser('replier', '分析员李四', 'L1_ANALYST')
  u.reporter = await mkUser('reporter', '客户王五', 'CUSTOMER_USER')
  ticket = await prisma.ticket.create({
    data: {
      tenantId, ticketNumber: `TKT-SIG-${Date.now()}`, title: 'sig test', description: 'x', source: 'CUSTOMER',
      priority: 'P2', status: 'IN_PROGRESS', assigneeId: u.assignee.id, createdById: u.reporter.id,
    },
    select: { id: true, ticketNumber: true },
  })
  await prisma.notificationChannel.create({
    data: {
      tenantId, name: 'sig-mail', type: 'EMAIL', enabled: true, events: ['TICKET_COMMENTED', 'TICKET_RESOLVED'],
      config: { host: 'smtp.test', port: 25, fromAddress: 'noreply@sig.test' },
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

describe.runIf(hasDb)('评论通知署名', () => {
  it('分析员评论：报单人那封邮件与站内信署名「服务台」，不含分析员姓名；负责人那封照旧带真名', async () => {
    const r = await comment('replier', '分析员李四', true)
    expect(r.emails).toHaveLength(2)
    const toReporter = r.emails.find((e: any) => e.to.includes(u.reporter.email))
    const toAssignee = r.emails.find((e: any) => e.to.includes(u.assignee.email))
    expect(toReporter.to).toEqual([u.reporter.email])
    expect(JSON.stringify(toReporter)).not.toContain('分析员李四')
    expect(toReporter.subject).toMatch(/服务台|Service desk/)
    expect(toAssignee.to).not.toContain(u.reporter.email)
    expect(toAssignee.subject).toContain('分析员李四')

    const reporterNote = r.inApp.find((n: any) => n.userId === u.reporter.id)
    const assigneeNote = r.inApp.find((n: any) => n.userId === u.assignee.id)
    expect(reporterNote.title).toContain('服务台')
    expect(reporterNote.title).not.toContain('分析员李四')
    expect(assigneeNote.title).toContain('分析员李四')
  })

  it('M1 个人签名与负责人姓名：发给报单人的邮件与站内信都不带；内部人员那封照旧带签名', async () => {
    const r = await comment('replier', '分析员李四', true, { emailSignature: '李四 | 安全运营中心 138-0000-0000' })
    const toReporter = r.emails.find((e: any) => e.to.includes(u.reporter.email))
    const toAssignee = r.emails.find((e: any) => e.to.includes(u.assignee.email))
    const reporterRaw = JSON.stringify(toReporter)
    expect(reporterRaw).not.toContain('李四')
    expect(reporterRaw).not.toContain('138-0000-0000')
    expect(reporterRaw).not.toContain('负责人张三')
    expect(reporterRaw).toContain('我们已隔离主机')
    expect(JSON.stringify(toAssignee)).toContain('138-0000-0000')

    const reporterNote = r.inApp.find((n: any) => n.userId === u.reporter.id)
    expect(reporterNote.message).toBe('我们已隔离主机')
    expect(r.inApp.find((n: any) => n.userId === u.assignee.id).message).toContain('138-0000-0000')
  })

  it('M1 其他事件同一口径：结案通知发给报单人的工单卡片不含负责人姓名', async () => {
    const r = await notify('TICKET_RESOLVED', 'replier', {})
    const toReporter = r.emails.find((e: any) => e.to.includes(u.reporter.email))
    const toAssignee = r.emails.find((e: any) => e.to.includes(u.assignee.email))
    expect(JSON.stringify(toReporter)).not.toContain('负责人张三')
    expect(JSON.stringify(toAssignee)).toContain('负责人张三')
  })

  it('报单人自己评论（或邮件回信）：不改署名，内部人员看到的是客户名，只发一封', async () => {
    const r = await comment('reporter', '客户王五', false)
    expect(r.emails).toHaveLength(1)
    expect(r.emails[0].to).toEqual([u.assignee.email])
    expect(r.emails[0].subject).toContain('客户王五')
  })
})
