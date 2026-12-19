// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

/**
 * 结案满意度评价（CSAT）的回归测试。
 *
 * 重点在**安全边界**，因为这是全站仅有的无认证、且会读写数据库的端点：
 *   1. 返回体只有工单号与标题 —— 一旦带出内部处置内容，拿到转发邮件的人
 *      就能读到研判过程；
 *   2. 过期 / 已提交 / 伪造 token 一律不可用，且对外都是同一个 404；
 *   3. 提交后令牌立即失效，重复提交被拒（一次性，不许改）；
 *   4. 结案口径：没有客户的内部单不发评价，否则回收率被稀释成
 *      「有多少单是内部单」；
 *   5. 聚合口径：回收率分母＝窗口内**发出**的评价数（按 sentAt 落窗）。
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

// 限流放行：配了 REDIS_URL 时限流计数落在 Redis，键是 ratelimit:open-survey:<IP>，测试里 IP 恒为
// unknown —— 60 秒内重跑、或别的进程同时在跑，就共用同一份 30/min 配额，评分端点用例偶发 429。
// 限流本身由 rate-limit.test.ts 覆盖
vi.mock('../../server/middleware/rate-limit', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  rateLimiter: () => async (_c: any, next: any) => next(),
}))
vi.mock('../../server/middleware/api-key', () => ({
  apiKeyAuth: () => async (_c: any, next: any) => next(),
  requireScope: () => async (_c: any, next: any) => next(),
}))

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let app: any
let svc: any
let tenantId = ''
let otherTenantId = ''

async function mkUser(tid: string, role: string) {
  const n = `sv-${role}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  const u = await prisma.user.create({
    data: { tenantId: tid, username: n, email: `${n}@sv.test`, password: 'x', name: n, role },
    select: { id: true },
  })
  return u.id
}

async function mkTicket(tid: string, extra: any = {}) {
  const t = await prisma.ticket.create({
    data: {
      tenantId: tid,
      ticketNumber: `TKT-SV-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      title: '客户可见标题',
      // 内部处置内容：下面的用例会断言它**不出现在**公开返回体里
      description: '内部研判：攻击者使用 mimikatz 抓取了域管凭据，处置方案见剧本 P-17',
      priority: 'P3',
      source: 'API',
      ...extra,
    },
    select: { id: true, customerId: true, customerName: true, createdById: true },
  })
  return t
}

const getSurvey = (token: string) => app.request(`/open/survey/${token}`)
const postSurvey = (token: string, body: unknown) =>
  app.request(`/open/survey/${token}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  svc = await import('../../server/services/survey')
  const { openRoutes } = await import('../../server/routes/open')
  const { errorHandler } = await import('../../server/middleware/error-handler')
  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/open', openRoutes)
  app.onError(errorHandler)

  const t = await prisma.tenant.create({ data: { name: 'sv-test ' + Date.now() }, select: { id: true } })
  tenantId = t.id
  const o = await prisma.tenant.create({ data: { name: 'sv-other ' + Date.now() }, select: { id: true } })
  otherTenantId = o.id
})

afterAll(async () => {
  if (!hasDb || !prisma) return
  for (const tid of [tenantId, otherTenantId].filter(Boolean)) {
    await prisma.ticketSurvey.deleteMany({ where: { tenantId: tid } })
    await prisma.ticket.deleteMany({ where: { tenantId: tid } })
    await prisma.user.deleteMany({ where: { tenantId: tid } })
    await prisma.tenant.deleteMany({ where: { id: tid } })
  }
  await prisma.$disconnect()
})

const d = hasDb ? describe : describe.skip

// ============================ 结案口径 ============================

d('发不发评价的口径', () => {
  it('挂了客户档案的工单要发', async () => {
    const ticket = await mkTicket(tenantId, { customerId: 'cust-1' })
    expect(await svc.issueSurvey(tenantId, ticket)).not.toBeNull()
  })

  it('只填了客户名的工单也要发', async () => {
    const ticket = await mkTicket(tenantId, { customerName: '某某银行' })
    expect(await svc.issueSurvey(tenantId, ticket)).not.toBeNull()
  })

  it('门户报单人建的单要发', async () => {
    const reporter = await mkUser(tenantId, 'CUSTOMER_USER')
    const ticket = await mkTicket(tenantId, { createdById: reporter })
    expect(await svc.issueSurvey(tenantId, ticket)).not.toBeNull()
  })

  it('SOC 自建自结的内部单不发 —— 没有评价对象，发了只会稀释回收率', async () => {
    const analyst = await mkUser(tenantId, 'L2_ANALYST')
    const ticket = await mkTicket(tenantId, { createdById: analyst })
    expect(await svc.issueSurvey(tenantId, ticket)).toBeNull()
    expect(await prisma.ticketSurvey.count({ where: { tenantId, ticketId: ticket.id } })).toBe(0)
  })

  it('无客户、无建单人的单不发', async () => {
    const ticket = await mkTicket(tenantId)
    expect(await svc.issueSurvey(tenantId, ticket)).toBeNull()
  })

  it('重复结案不重发 —— 重开再关不能覆盖客户已给的分', async () => {
    const ticket = await mkTicket(tenantId, { customerId: 'cust-2' })
    const first = await svc.issueSurvey(tenantId, ticket)
    const second = await svc.issueSurvey(tenantId, ticket)
    expect(second.token).toBe(first.token)
    expect(await prisma.ticketSurvey.count({ where: { tenantId, ticketId: ticket.id } })).toBe(1)
  })

  it('token 是 32 字节随机十六进制，不是 cuid', async () => {
    const ticket = await mkTicket(tenantId, { customerId: 'cust-3' })
    const { token } = await svc.issueSurvey(tenantId, ticket)
    expect(token).toMatch(/^[0-9a-f]{64}$/)
  })
})

// ============================ 公开端点的安全边界 ============================

d('公开评分端点', () => {
  async function issued(extra: any = {}) {
    const ticket = await mkTicket(tenantId, { customerId: 'cust-x', ...extra })
    const { token } = await svc.issueSurvey(tenantId, ticket)
    return { ticket, token }
  }

  it('GET 只回工单号与标题，绝不含内部处置内容', async () => {
    const { token } = await issued()
    const res = await getSurvey(token)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(Object.keys(body.data).sort()).toEqual(['expiresAt', 'ticketNumber', 'title'])
    // 整个响应体里不能出现 description / 内部 id
    const raw = JSON.stringify(body)
    expect(raw).not.toContain('mimikatz')
    expect(raw).not.toContain('P-17')
    expect(raw).not.toContain(tenantId)
  })

  it('伪造 / 不存在的 token 一律 404', async () => {
    expect((await getSurvey('a'.repeat(64))).status).toBe(404)
    expect((await postSurvey('a'.repeat(64), { score: 5 })).status).toBe(404)
  })

  it('过期的 token 不可用，且过期与不存在的响应无法区分', async () => {
    const { ticket, token } = await issued()
    await prisma.ticketSurvey.updateMany({
      where: { tenantId, ticketId: ticket.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    const expired = await getSurvey(token)
    const bogus = await getSurvey('b'.repeat(64))
    expect(expired.status).toBe(404)
    expect(await expired.json()).toEqual(await bogus.json())
    expect((await postSurvey(token, { score: 5 })).status).toBe(404)
  })

  it('提交后令牌立即失效：GET 取不到，再次 POST 被拒', async () => {
    const { token } = await issued()
    expect((await postSurvey(token, { score: 4, comment: '还行' })).status).toBe(200)
    expect((await getSurvey(token)).status).toBe(404)
    // 第二次提交不能覆盖第一次的分数
    expect((await postSurvey(token, { score: 1 })).status).toBe(404)
    const row = await prisma.ticketSurvey.findUnique({ where: { token } })
    expect(row.score).toBe(4)
    expect(row.comment).toBe('还行')
    expect(row.respondedAt).not.toBeNull()
  })

  it('分数越界被拒，行不落库', async () => {
    const { token } = await issued()
    for (const score of [0, 6, 3.5, -1]) {
      const res = await postSurvey(token, { score })
      expect(res.status).toBe(400)
    }
    const row = await prisma.ticketSurvey.findUnique({ where: { token } })
    expect(row.score).toBeNull()
  })

  it('空评语存 null，不存空串', async () => {
    const { token } = await issued()
    await postSurvey(token, { score: 5, comment: '   ' })
    const row = await prisma.ticketSurvey.findUnique({ where: { token } })
    expect(row.comment).toBeNull()
  })
})

// ============================ 聚合口径 ============================

d('CSAT 聚合', () => {
  it('回收率分母是窗口内发出的评价数（sentAt 落窗），不是回复数', async () => {
    const start = new Date('2026-03-01T00:00:00Z')
    const end = new Date('2026-03-31T23:59:59Z')

    // 窗口内发出 4 份，其中 2 份回复（5 分、3 分）
    for (const [i, score] of [[0, 5], [1, 3], [2, null], [3, null]] as const) {
      const ticket = await mkTicket(otherTenantId, { customerId: `c${i}` })
      await prisma.ticketSurvey.create({
        data: {
          tenantId: otherTenantId,
          ticketId: ticket.id,
          token: `agg-${Date.now()}-${i}-${Math.random()}`,
          sentAt: new Date('2026-03-10T00:00:00Z'),
          expiresAt: new Date('2026-04-10T00:00:00Z'),
          score,
          respondedAt: score == null ? null : new Date('2026-03-12T00:00:00Z'),
        },
      })
    }
    // 窗口外发出的一份高分：既不进分子也不进分母
    const outside = await mkTicket(otherTenantId, { customerId: 'c-out' })
    await prisma.ticketSurvey.create({
      data: {
        tenantId: otherTenantId,
        ticketId: outside.id,
        token: `agg-out-${Date.now()}-${Math.random()}`,
        sentAt: new Date('2026-02-01T00:00:00Z'),
        expiresAt: new Date('2026-04-10T00:00:00Z'),
        score: 5,
        respondedAt: new Date('2026-03-15T00:00:00Z'),
      },
    })

    const csat = await svc.summarizeCsat(otherTenantId, start, end)
    expect(csat.sent).toBe(4)
    expect(csat.responded).toBe(2)
    expect(csat.responseRate).toBe(50)
    expect(csat.avgScore).toBe(4) // (5+3)/2
    expect(csat.distribution).toEqual({ '1': 0, '2': 0, '3': 1, '4': 0, '5': 1 })
  })

  it('跨租户不串：另一个租户看不到这批数据', async () => {
    const csat = await svc.summarizeCsat(
      tenantId,
      new Date('2026-03-01T00:00:00Z'),
      new Date('2026-03-31T23:59:59Z')
    )
    expect(csat.sent).toBe(0)
    expect(csat.responseRate).toBe(0)
    expect(csat.avgScore).toBe(0)
  })
})

// ============================ 报表快照兼容 ============================

d('报表序列化', () => {
  it('老报表快照没有 csat 字段时不能崩', async () => {
    const { metricsToCsv } = await import('../../server/services/report-metrics')
    const legacy: any = {
      period: { start: '2026-01-01T00:00:00.000Z', end: '2026-01-08T00:00:00.000Z' },
      tickets: {
        totalCreated: 1, totalResolved: 1, totalClosed: 0,
        byPriority: {}, byStatus: {}, avgResolutionMinutes: 0,
        slaComplianceRate: 100, topCategories: [],
      },
      alerts: { totalReceived: 0, bySeverity: {} },
      // worklog / csat 都缺席 —— 这就是升级前生成的快照的样子
    }
    const csv = metricsToCsv('WEEKLY', legacy, '2026-01-08T00:00:00.000Z')
    expect(csv).toContain('Tickets,Total Created,1')
    expect(csv).not.toContain('CSAT')
  })
})

// ============================ 结案邮件里的评分链接 ============================

d('结案邮件带评分入口', () => {
  /**
   * 这条钉的是**时序**，不是渲染。
   *
   * 结案路由里 issueSurvey 与 triggerNotification 挨着调用，通知那侧要靠
   * existingSurveyUrl 读出 token 才能把链接放进邮件。issueSurvey 一旦不 await，
   * 两者并发，邮件多半在记录落库前就渲染完了 —— 发出去一封没有评分入口的结案信。
   *
   * why 必须有用例：这个失败**完全没有运行期症状**。状态流转成功、邮件也发了、
   * 日志一切正常，只是客户永远收不到评分链接，CSAT 永远是空的，而没人会去对
   * 一封已发出的邮件逐字检查。实测就是这么发现的。
   */
  it('评价记录先落库，existingSurveyUrl 才读得到；渲染出的邮件含链接', async () => {
    const { issueSurvey, existingSurveyUrl } = await import('../../server/services/survey')
    const { renderTicketResolved } = await import('../../server/services/email')

    const t = await mkTicket(tenantId, { customerName: '演示客户' })

    // 落库前读不到 —— 这正是不 await 时通知侧看到的状态
    expect(await existingSurveyUrl(tenantId, t.id)).toBeUndefined()

    const issued = await issueSurvey(tenantId, {
      id: t.id,
      customerId: null,
      customerName: '演示客户',
      createdById: null,
    })
    expect(issued?.token).toBeTruthy()

    const url = await existingSurveyUrl(tenantId, t.id)
    expect(url).toBe(issued!.url)

    const mail = renderTicketResolved(
      { ticketNumber: 'TKT-SV-MAIL', title: 'x', priority: 'P3', status: 'RESOLVED' } as never,
      'http://localhost:5173',
      url
    )
    expect(mail.html).toContain(issued!.token)
    // 纯文本那一份也要带，很多客户端只渲染 text
    expect(mail.text).toContain(issued!.token)
  })

  it('没有评价对象时邮件不出现评分区块，也不留空壳', async () => {
    const { renderTicketResolved } = await import('../../server/services/email')
    const mail = renderTicketResolved(
      { ticketNumber: 'TKT-X', title: 'x', priority: 'P3', status: 'RESOLVED' } as never,
      'http://localhost:5173',
      undefined
    )
    expect(mail.html).not.toContain('/survey?token=')
    expect(mail.text).not.toContain('/survey?token=')
  })
})
