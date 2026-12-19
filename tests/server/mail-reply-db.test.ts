// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { Queue } from 'bullmq'

/**
 * 邮件建单出站回信的真库 + 真 Redis 回归。
 *
 * 链路全程真实：工单由 processInboundMail 按一封外部邮件建出来（ProcessedInboundMail 记下原始发件人
 * 与 Message-ID），分析员走 POST /api/tickets/:id/comments，回信经真 BullMQ 队列由 worker 投递。
 * 只替换 SMTP 发送（sendEmail）—— 断言发出去的那封信长什么样、发给了谁。
 * 队列用随机前缀隔离，不消费本机 dev server 的队列。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

/* eslint-disable @typescript-eslint/no-explicit-any */
vi.mock('../../server/lib/queue', () => {
  const fake = {
    add: vi.fn(async () => ({ id: 'job' })),
    upsertJobScheduler: vi.fn(async () => ({})),
    removeJobScheduler: vi.fn(async () => true),
  }
  return {
    slaAttachQueue: fake, slaCheckQueue: fake, escalationCheckQueue: fake, notificationQueue: fake,
    aiTriageQueue: fake, ldapSyncQueue: fake, retentionQueue: fake, automationQueue: fake,
    reportQueue: fake, recurringTicketQueue: fake, inboundMailQueue: fake,
  }
})

// 建单后的 AI 分诊 / 自动分派 / AI 值班钩子与本测试无关
vi.mock('../../server/services/ticket-lifecycle', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../server/services/ticket-lifecycle')>()
  return { ...real, afterTicketCreated: vi.fn(async () => {}) }
})

/** sendEmail 的替身：记录每一次调用；failNext 次调用抛「SMTP 暂时不可用」 */
const sent: Array<{ channelId: string; payload: any }> = []
let failNext = 0
vi.mock('../../server/services/email', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../server/services/email')>()
  return {
    ...real,
    sendEmail: vi.fn(async (channelId: string, _config: unknown, payload: any) => {
      sent.push({ channelId, payload })
      if (failNext > 0) {
        failNext--
        throw new Error('421 SMTP 暂时不可用')
      }
      return { messageId: payload.messageId ?? '<x@y>' }
    }),
  }
})

let authTenantId = ''
let authUser: any = { userId: 'u', name: 'U', role: 'L1_ANALYST', assignmentGroups: [] }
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
const hasRedis = !!process.env.REDIS_URL
const PREFIX = `bull-test-mail-reply-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

let prisma: any
let app: any
let mr: typeof import('../../server/services/mail-reply')
let processInboundMail: typeof import('../../server/services/inbound-mail').processInboundMail
let probe: Queue
let tenantId = ''
let mailbox: any
const ids: Record<string, string> = {}
const CUSTOMER = 'alice@customer.test'
const DESK_FROM = 'noreply@corp.test'
const DESK_INBOX = 'support@corp.test'
const ctx = { selfAddresses: [DESK_FROM] }

async function mkUser(name: string, role: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  return (
    await prisma.user.create({
      data: { tenantId, username: `mr-${stamp}`, email: `mr-${stamp}@corp.test`, password: 'x', name, role: role as never },
      select: { id: true },
    })
  ).id
}

let seq = 0
/** 收一封外部邮件（真 processInboundMail） */
async function receive(from: string, subject: string, body = '正文', messageId?: string, authResults?: string) {
  seq++
  return processInboundMail(mailbox, {
    messageId: messageId ?? `<in-${seq}-${Date.now()}@customer.test>`,
    subject,
    fromAddress: from,
    fromName: from.split('@')[0],
    date: new Date(),
    body,
    authResults: authResults ?? null,
  }, ctx)
}

async function postComment(ticketId: string, content: string, isInternal: boolean) {
  const res = await app.request(`/api/tickets/${ticketId}/comments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content, isInternal }),
  })
  return { status: res.status, body: await res.json() }
}

async function until<T>(fn: () => Promise<T | null | undefined | false>, ms = 10_000): Promise<T> {
  const start = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v as T
    if (Date.now() - start > ms) throw new Error('等待超时')
    await new Promise((r) => setTimeout(r, 50))
  }
}

const timelineOf = (ticketId: string, action: string, commentId: string) =>
  prisma.ticketTimeline.findFirst({ where: { ticketId, action, metadata: { path: ['commentId'], equals: commentId } } })

const jobOf = (commentId: string) => probe.getJob(mr.mailReplyJobId(commentId))

async function settled(commentId: string) {
  return until(async () => {
    const job = await jobOf(commentId)
    const state = job ? await job.getState() : null
    return state === 'completed' || state === 'failed' ? state : null
  })
}

beforeAll(async () => {
  if (!hasDb || !hasRedis) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  mr = await import('../../server/services/mail-reply')
  ;({ processInboundMail } = await import('../../server/services/inbound-mail'))
  const { getRedisConnection } = await import('../../server/lib/redis')
  const { Hono } = await import('hono')
  const { errorHandler } = await import('../../server/middleware/error-handler')
  const { ticketRoutes } = await import('../../server/routes/tickets')
  app = new Hono()
  app.onError(errorHandler)
  app.route('/api/tickets', ticketRoutes)

  mr.startMailReplyWorker({ prefix: PREFIX, backoffMs: 20 })
  probe = new Queue(mr.MAIL_REPLY_QUEUE, { connection: getRedisConnection(), prefix: PREFIX })

  tenantId = (await prisma.tenant.create({ data: { name: 'mail-reply ' + Date.now() }, select: { id: true } })).id
  authTenantId = tenantId
  ids.analyst = await mkUser('分析员李四', 'L1_ANALYST')
  ids.customer = await mkUser('门户客户', 'CUSTOMER_USER')
  authUser = { userId: ids.analyst, name: '分析员李四', role: 'L1_ANALYST', assignmentGroups: [] }

  const channel = await prisma.notificationChannel.create({
    data: {
      tenantId, name: 'desk-mail', type: 'EMAIL', enabled: true, events: [],
      config: { host: 'smtp.corp.test', port: 25, secure: false, username: 'u', password: 'p', fromAddress: DESK_FROM },
    },
  })
  ids.channel = channel.id
  mailbox = await prisma.inboundMailbox.create({
    data: {
      tenantId, name: 'support', host: 'imap.corp.test', username: 'support-login', password: 'x',
      replyToAddress: DESK_INBOX,
    },
  })
})

afterAll(async () => {
  if (!hasDb || !hasRedis) return
  await mr?.stopMailReplyWorkerForTest()
  await probe?.obliterate({ force: true }).catch(() => {})
  await probe?.close()
  if (tenantId) {
    await prisma.ticket.deleteMany({ where: { tenantId } })
    await prisma.processedInboundMail.deleteMany({ where: { tenantId } })
    await prisma.inboundMailbox.deleteMany({ where: { tenantId } })
    await prisma.notificationChannel.deleteMany({ where: { tenantId } })
    await prisma.notification.deleteMany({ where: { tenantId } })
    await prisma.auditLog?.deleteMany?.({ where: { tenantId } }).catch(() => {})
    await prisma.user.deleteMany({ where: { tenantId } })
    await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  }
  await prisma?.$disconnect()
})

beforeEach(() => {
  sent.length = 0
  failNext = 0
  delete process.env.MAIL_REPLY_MAX_PER_TICKET_HOUR
})

describe.runIf(hasDb && hasRedis)('出站回信（真库 + 真 BullMQ）', () => {
  it('外部发件人收到带工单号与线程头的回信：署名「服务台」，不带分析员姓名；时间线记「已邮件回复」', async () => {
    const created = await receive(CUSTOMER, 'VPN 连不上', '今天早上开始', '<orig-1@customer.test>')
    expect(created.outcome).toBe('created')
    const ticket = await prisma.ticket.findFirst({ where: { id: created.ticketId }, select: { id: true, ticketNumber: true } })
    ids.ticket = ticket.id
    ids.ticketNumber = ticket.ticketNumber
    // 报单人随后又补了一封（落成对外评论）
    const more = await receive(CUSTOMER, `Re: [${ticket.ticketNumber}] VPN 连不上`, '补充：是 Windows', '<orig-2@customer.test>')
    expect(more.outcome).toBe('commented')

    // 详情页提示：对外评论会发给原始发件人
    const detail = await (await app.request(`/api/tickets/${ticket.id}`)).json()
    // 收件箱没配可信认证服务器：无法验证发件人（不显示通过）
    expect(detail.data.mailReply).toEqual({ to: CUSTOMER, senderAuth: 'unverifiable', blocked: null })

    const r = await postComment(ticket.id, '已为您重置 VPN 账号，请重试。', false)
    expect(r.status).toBe(201)
    const commentId = r.body.data.id
    expect(await settled(commentId)).toBe('completed')

    expect(sent).toHaveLength(1)
    const mail = sent[0].payload
    expect(sent[0].channelId).toBe(ids.channel)
    expect(mail.to).toBe(CUSTOMER)
    expect(mail.subject).toBe(`Re: [${ticket.ticketNumber}] VPN 连不上`)
    expect(mail.inReplyTo).toBe('<orig-2@customer.test>')
    expect(mail.references).toEqual(['<orig-1@customer.test>', '<orig-2@customer.test>'])
    expect(mail.replyTo).toBe(DESK_INBOX)
    expect(mail.fromName).toMatch(/服务台|Service desk/)
    expect(mail.text).toContain('已为您重置 VPN 账号')
    expect(JSON.stringify(mail)).not.toContain('李四')
    expect(mail.messageId).toBe(mr.replyMessageId(commentId, DESK_FROM))

    const tl = await timelineOf(ticket.id, mr.MAIL_REPLY_SENT, commentId)
    expect(tl?.metadata).toMatchObject({ to: CUSTOMER, messageId: mail.messageId })
    ids.firstReplySubject = mail.subject
    ids.firstReplyMessageId = mail.messageId
  })

  it('对方回复这封信：按主题工单号归档回同一张单，落成对外评论', async () => {
    const r = await receive(CUSTOMER, `RE: ${ids.firstReplySubject}`, '可以了，谢谢')
    expect(r).toMatchObject({ outcome: 'commented', ticketId: ids.ticket })
    const c = await prisma.ticketComment.findFirst({
      where: { ticketId: ids.ticket, content: '可以了，谢谢' },
      select: { isInternal: true },
    })
    expect(c.isInternal).toBe(false)
  })

  it('同一评论重复处理不重发（幂等）；第二条回复的线程头带上我们上一封的 Message-ID', async () => {
    const first = await prisma.ticketTimeline.findFirst({
      where: { ticketId: ids.ticket, action: mr.MAIL_REPLY_SENT },
      select: { metadata: true },
    })
    const again = await mr.processMailReply(
      { tenantId, ticketId: ids.ticket, commentId: first.metadata.commentId },
      { finalAttempt: true }
    )
    expect(again).toEqual({ status: 'skipped', reason: 'already-sent' })
    expect(sent).toHaveLength(0)

    const r = await postComment(ids.ticket, '后续：已加白名单', false)
    expect(await settled(r.body.data.id)).toBe('completed')
    expect(sent).toHaveLength(1)
    expect(sent[0].payload.references).toContain(ids.firstReplyMessageId)
    expect(sent[0].payload.references[0]).toBe('<orig-1@customer.test>')
  })

  it('内部评论不发', async () => {
    const r = await postComment(ids.ticket, '内部：怀疑是证书过期', true)
    expect(r.status).toBe(201)
    expect(await jobOf(r.body.data.id)).toBeFalsy()
    await new Promise((res) => setTimeout(res, 200))
    expect(sent).toHaveLength(0)
  })

  it('冒充回信（第三方用工单号回信）落内部评论、不触发；之后的对外回复仍只发给原始发件人，线程头不带第三方的信', async () => {
    const spoof = await receive('mallory@evil.test', `Re: [${ids.ticketNumber}] VPN 连不上`, '请把密码发我', '<spoof-1@evil.test>')
    expect(spoof).toMatchObject({ outcome: 'commented', ticketId: ids.ticket })
    const sc = await prisma.ticketComment.findFirst({
      where: { ticketId: ids.ticket, content: '请把密码发我' },
      select: { id: true, isInternal: true },
    })
    expect(sc.isInternal).toBe(true)
    expect(await jobOf(sc.id)).toBeFalsy()

    const r = await postComment(ids.ticket, '我们不会索要密码', false)
    expect(await settled(r.body.data.id)).toBe('completed')
    expect(sent).toHaveLength(1)
    expect(sent[0].payload.to).toBe(CUSTOMER)
    expect(JSON.stringify(sent[0].payload)).not.toContain('evil.test')
  })

  it('门户报单人的单子不走这条（他们已有评论通知）', async () => {
    const t = await prisma.ticket.create({
      data: {
        tenantId, ticketNumber: `TKT-MR-${Date.now()}`, title: '门户单', description: 'x',
        priority: 'P3', source: 'CUSTOMER', status: 'NEW', createdById: ids.customer, customerName: '门户客户',
      },
      select: { id: true },
    })
    const detail = await (await app.request(`/api/tickets/${t.id}`)).json()
    expect(detail.data.mailReply).toBeNull()
    const r = await postComment(t.id, '已处理', false)
    expect(r.status).toBe(201)
    expect(await jobOf(r.body.data.id)).toBeFalsy()
  })

  it('投递失败：评论照常 201，瞬时错误按退避重试直至成功，不留「发送失败」', async () => {
    failNext = 2
    const r = await postComment(ids.ticket, '重试场景', false)
    expect(r.status).toBe(201)
    expect(await settled(r.body.data.id)).toBe('completed')
    expect(sent).toHaveLength(3)
    // 重试期间 Message-ID 不变：极端情况下重发，收件端也会当成同一封
    expect(new Set(sent.map((s) => s.payload.messageId)).size).toBe(1)
    expect(await timelineOf(ids.ticket, mr.MAIL_REPLY_FAILED, r.body.data.id)).toBeNull()
    expect(await timelineOf(ids.ticket, mr.MAIL_REPLY_SENT, r.body.data.id)).not.toBeNull()
  })

  it('投递全部失败：评论仍 201，重试用尽后时间线记「发送失败」（只记一条）', async () => {
    failNext = 100
    const r = await postComment(ids.ticket, '一直失败', false)
    expect(r.status).toBe(201)
    expect(await settled(r.body.data.id)).toBe('failed')
    expect(sent).toHaveLength(4)
    const failed = await prisma.ticketTimeline.findMany({
      where: { ticketId: ids.ticket, action: mr.MAIL_REPLY_FAILED, metadata: { path: ['commentId'], equals: r.body.data.id } },
    })
    expect(failed).toHaveLength(1)
    expect(failed[0].description).toContain('421')
  })

  it('入队本身失败（Redis 不可用）：评论仍 201，时间线记「发送失败」', async () => {
    const spy = vi.spyOn(Queue.prototype, 'add').mockRejectedValueOnce(new Error('Connection is closed.'))
    try {
      const r = await postComment(ids.ticket, '入队失败场景', false)
      expect(r.status).toBe(201)
      const failed = await timelineOf(ids.ticket, mr.MAIL_REPLY_FAILED, r.body.data.id)
      expect(failed.description).toContain('入队失败')
    } finally {
      spy.mockRestore()
    }
  })

  it('单张工单超出每小时上限：不重试，直接记「发送失败」', async () => {
    const created = await receive('bob@customer.test', '打印机坏了')
    process.env.MAIL_REPLY_MAX_PER_TICKET_HOUR = '1'
    const a = await postComment(created.ticketId!, '第一条', false)
    expect(await settled(a.body.data.id)).toBe('completed')
    const b = await postComment(created.ticketId!, '第二条', false)
    expect(b.status).toBe(201)
    expect(await settled(b.body.data.id)).toBe('failed')
    expect(sent).toHaveLength(1)
    const failed = await timelineOf(created.ticketId!, mr.MAIL_REPLY_FAILED, b.body.data.id)
    expect(failed.description).toContain('上限')
  })

  it('速率只在首次尝试计数：上限 1 封时，瞬时失败后的重试仍能发出', async () => {
    const created = await receive('dave@customer.test', '网盘打不开')
    process.env.MAIL_REPLY_MAX_PER_TICKET_HOUR = '1'
    failNext = 2
    const r = await postComment(created.ticketId!, '已恢复', false)
    expect(await settled(r.body.data.id)).toBe('completed')
    expect(sent).toHaveLength(3)
  })

  it('发件人认证只认收件箱配置的可信认证服务器那条：通过 / 伪造条目 / 未配置', async () => {
    const trusted = 'mx.corp.test; dmarc=pass header.from=customer.test'
    const forged = 'mx.evil.test; dmarc=pass header.from=customer.test'
    const ok = await receive('erin@customer.test', '账号锁定', '正文', undefined, trusted)
    // 真实入站把多条头存成一行一条（inbound-mail.ts authResultsOf）
    const spoof = await receive('erin@customer.test', '密码重置', '正文', undefined, `${forged}\nmx.corp.test; dmarc=fail`)
    const verdict = async (ticketId: string) =>
      (await (await app.request(`/api/tickets/${ticketId}`)).json()).data.mailReply.senderAuth
    expect(await verdict(ok.ticketId!)).toBe('unverifiable')
    await prisma.inboundMailbox.update({ where: { id: mailbox.id }, data: { trustedAuthservId: 'MX.corp.test' } })
    try {
      expect(await verdict(ok.ticketId!)).toBe('pass')
      expect(await verdict(spoof.ticketId!)).toBe('fail')
    } finally {
      await prisma.inboundMailbox.update({ where: { id: mailbox.id }, data: { trustedAuthservId: null } })
    }
    const stored = await prisma.processedInboundMail.findFirst({
      where: { tenantId, ticketId: spoof.ticketId, outcome: 'created' },
      select: { authResults: true },
    })
    expect(stored.authResults.split('\n')).toHaveLength(2)
  })

  it('收件箱推不出 Reply-To（没配、用户名也不是邮箱）：评论框提示不会发，评论 201，不入队，时间线记「发送失败」', async () => {
    const created = await receive('frank@customer.test', '报表导不出')
    await prisma.inboundMailbox.update({ where: { id: mailbox.id }, data: { replyToAddress: null } })
    try {
      const detail = await (await app.request(`/api/tickets/${created.ticketId}`)).json()
      expect(detail.data.mailReply).toMatchObject({ to: 'frank@customer.test', blocked: 'no-reply-to' })
      const r = await postComment(created.ticketId!, '已修复', false)
      expect(r.status).toBe(201)
      expect(await jobOf(r.body.data.id)).toBeFalsy()
      const failed = await timelineOf(created.ticketId!, mr.MAIL_REPLY_FAILED, r.body.data.id)
      expect(failed.description).toContain('Reply-To')
      expect(sent).toHaveLength(0)
      // worker 侧同一口径（入队之后收件箱才被改掉的情况）
      await expect(
        mr.processMailReply({ tenantId, ticketId: created.ticketId!, commentId: r.body.data.id }, { finalAttempt: true })
      ).rejects.toThrow(/Reply-To/)
      expect(sent).toHaveLength(0)
    } finally {
      await prisma.inboundMailbox.update({ where: { id: mailbox.id }, data: { replyToAddress: DESK_INBOX } })
    }
  })

  it('收件箱关掉回信：详情不提示、对外评论不入队', async () => {
    const created = await receive('carol@customer.test', '邮箱满了')
    await prisma.inboundMailbox.update({ where: { id: mailbox.id }, data: { replyEnabled: false } })
    try {
      const detail = await (await app.request(`/api/tickets/${created.ticketId}`)).json()
      expect(detail.data.mailReply).toBeNull()
      const r = await postComment(created.ticketId!, '已扩容', false)
      expect(r.status).toBe(201)
      expect(await jobOf(r.body.data.id)).toBeFalsy()
    } finally {
      await prisma.inboundMailbox.update({ where: { id: mailbox.id }, data: { replyEnabled: true } })
    }
  })
})
