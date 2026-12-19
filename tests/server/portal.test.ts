// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { purgeAuditLogs } from '../helpers/audit-log'

/**
 * 客户门户与服务目录（5-5）的回归测试。
 *
 * 这一组的重点**不是目录，是越权**。
 *
 * 本次之前 CUSTOMER_USER 只在写路径上被拦过（不能改告警状态、不能当负责人），
 * 读侧完全敞开：能拉到本租户全部工单（含内部处置）、全部告警（含 IOC 与 SIEM 原文）、
 * 用户名单、资产台账、审计日志。门户让这个角色第一次真正投入使用，
 * 所以下面每一条都在钉「他到底看不看得到」。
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
let authUser = { userId: 'u-admin', name: 'Admin', role: 'OPS_ADMIN' }
/**
 * auth 的替身要**照抄真实 auth() 的报单人门禁**，否则这组测试测的是一个
 * 没有门禁的世界。真门禁在 auth() 里调 assertReporterAllowed（见
 * middleware/reporter-guard.ts 的 why），这里保持同一次调用。
 */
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

const { isReporterAllowedPath, isReporterAllowedTicketOp } = await import(
  '../../server/middleware/reporter-guard'
)
const { reporterTicketOverrides, stripReservedCustomFields, applyCustomFieldsPatch, REPORTER_TICKET_SELECT, isReporter } = await import(
  '../../server/services/portal'
)
// 报单人的可见范围现在由 access-scope 统一给出（报单人恒为 OWN 那一档）
const { buildTicketScopeWhere } = await import('../../server/services/access-scope')

// ============================ 纯函数层 ============================

const REPORTER = { userId: 'cust-1', role: 'CUSTOMER_USER' } as any
const ANALYST = { userId: 'ana-1', role: 'L1_ANALYST' } as any

describe('报单人路由白名单', () => {
  it('门户需要的几条放行', () => {
    for (const p of [
      '/api/auth/me', '/api/account/password', '/api/tickets',
      '/api/tickets/abc', '/api/templates', '/api/notifications', '/api/sse',
    ]) {
      expect(isReporterAllowedPath(p)).toBe(true)
    }
  })

  it('内部运营面一律不放行 —— 这些正是此前敞开着的', () => {
    for (const p of [
      '/api/alerts', '/api/alerts/abc', '/api/users', '/api/assets',
      '/api/approvals', '/api/knowledge', '/api/playbooks', '/api/dashboard',
      '/api/reports', '/api/audit-logs', '/api/siem', '/api/configs',
      '/api/user-groups', '/api/tenants', '/api/api-keys', '/api/sso',
    ]) {
      expect(isReporterAllowedPath(p)).toBe(false)
    }
  })

  it('前缀匹配不能被相似路径骗过去', () => {
    // '/api/ticketsomething' 不是 '/api/tickets' 的子路径
    expect(isReporterAllowedPath('/api/ticketsomething')).toBe(false)
    expect(isReporterAllowedPath('/api/templates-internal')).toBe(false)
  })
})

describe('报单人在工单上的操作细则', () => {
  it('只放行「列表 / 详情 / 提单 / 留言」四条', () => {
    expect(isReporterAllowedTicketOp('GET', '/api/tickets')).toBe(true)
    expect(isReporterAllowedTicketOp('GET', '/api/tickets/abc123')).toBe(true)
    expect(isReporterAllowedTicketOp('POST', '/api/tickets')).toBe(true)
    expect(isReporterAllowedTicketOp('POST', '/api/tickets/abc123/comments')).toBe(true)
  })

  it('导出不能被当成「id 是 export 的详情」放行 —— 那会把全租户工单拉走', () => {
    expect(isReporterAllowedTicketOp('GET', '/api/tickets/export')).toBe(false)
  })

  it('facets 同理：全租户告警分类与数量、负责组都在里面，不能当成「id 是 facets 的详情」放行', () => {
    expect(isReporterAllowedTicketOp('GET', '/api/tickets/facets')).toBe(false)
    expect(isReporterAllowedTicketOp('GET', '/api/tickets/facets-abc')).toBe(true)
  })

  it('其余一律拒绝（fail-closed）', () => {
    for (const [m, p] of [
      ['PATCH', '/api/tickets/abc'],
      ['PATCH', '/api/tickets/abc/status'],
      ['POST', '/api/tickets/bulk'],
      ['DELETE', '/api/tickets/abc'],
      ['POST', '/api/tickets/abc/ai-analyze'],
      ['POST', '/api/tickets/abc/attachments'],
      ['GET', '/api/tickets/abc/attachments/x/download'],
      ['POST', '/api/tickets/abc/closing-report'],
    ] as const) {
      expect(isReporterAllowedTicketOp(m, p)).toBe(false)
    }
  })
})

describe('报单人可见范围（纯函数）', () => {
  it('只看自己创建的；其他角色在默认配置下不加任何限制', () => {
    expect(buildTicketScopeWhere(REPORTER, 'TENANT')).toEqual({ createdById: 'cust-1' })
    expect(buildTicketScopeWhere(ANALYST, 'TENANT')).toEqual({})
    // 租户就算把可见范围收成 GROUP，也不能把报单人放宽 —— 那是安全边界不是偏好
    expect(buildTicketScopeWhere(REPORTER, 'GROUP')).toEqual({ createdById: 'cust-1' })
  })

  it('提单时被覆盖的字段：来源锁成 CUSTOMER，指派 / 自定义字段 / 资产一律清空', () => {
    expect(reporterTicketOverrides()).toEqual({
      source: 'CUSTOMER',
      assigneeId: undefined,
      assignmentGroup: undefined,
      customFields: {},
      assetIds: [],
    })
  })

  // 审计 #15 / #19：aiTriage / playbookRun 由系统写入，调用方预置的一律剔除，其余键保留
  it('stripReservedCustomFields 剔除保留键，保留业务键', () => {
    expect(stripReservedCustomFields({
      aiTriage: { accepted: true }, playbookRun: {}, aiInvestigation: { summary: 'x' }, evil: 1,
    })).toEqual({ evil: 1 })
    expect(stripReservedCustomFields(undefined)).toEqual({})
  })

  it('PATCH 替换用户键，系统键留在库里的那份', () => {
    const stored = { aiTriage: { summary: '真的' }, playbookRun: { title: '隔离' }, region: 'cn', owner: 'a' }
    expect(applyCustomFieldsPatch(stored, { region: 'us', aiTriage: { summary: '伪造' } })).toEqual({
      region: 'us',
      aiTriage: { summary: '真的' },
      playbookRun: { title: '隔离' },
    })
    expect(applyCustomFieldsPatch(null, { k: 1 })).toEqual({ k: 1 })
  })

  it('返回字段是白名单，内部信息一个都不在里面', () => {
    const keys = Object.keys(REPORTER_TICKET_SELECT)
    for (const leaky of [
      'assignmentExplanation', 'aiSummary', 'rawPayload', 'assetIds',
      'relatedAlertIds', 'slaStatus', 'assigneeId', 'customFields',
    ]) {
      expect(keys).not.toContain(leaky)
    }
    expect(keys).toContain('ticketNumber')
    expect(keys).toContain('status')
  })

  it('isReporter 只认 CUSTOMER_USER', () => {
    expect(isReporter(REPORTER)).toBe(true)
    expect(isReporter(ANALYST)).toBe(false)
    expect(isReporter({ role: null } as any)).toBe(false)
  })
})

// ============================ 真库层 ============================

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
/**
 * 测试打的是**挂了前缀的 app**，不是裸子路由。
 *
 * why：报单人的门禁按 `c.req.path` 匹配前缀（/api/tickets、/api/templates……），
 * 直接 request 子路由时 path 是 '/'、'/abc' 这种相对路径，匹配不上 —— 那样测的是
 * 一个和线上不同的世界。顺带挂上真实的 errorHandler，错误响应才是线上那个
 * `{ success:false, error:{ message } }` 结构。
 */
let app: any
let tenantId = ''
const ids: Record<string, string> = {}

function asUser(userId: string, name: string, role: string) {
  authUser = { userId, name, role }
}

async function mkUser(name: string, role: string) {
  const stamp = `${name}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  const u = await prisma.user.create({
    data: {
      tenantId, username: `pt-${stamp}`, email: `pt-${stamp}@test.local`,
      password: 'x', name, role: role as never,
    },
    select: { id: true },
  })
  return u.id
}

async function mkTicket(createdById: string | null, title: string, extra: any = {}) {
  return prisma.ticket.create({
    data: {
      tenantId,
      ticketNumber: `TKT-PT-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      title,
      description: 'x',
      priority: 'P3',
      source: 'API',
      status: 'NEW',
      createdById,
      ...extra,
    },
    select: { id: true },
  })
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  const { Hono } = await import('hono')
  const { errorHandler } = await import('../../server/middleware/error-handler')
  const { ticketRoutes } = await import('../../server/routes/tickets')
  const { templateRoutes } = await import('../../server/routes/templates')
  const { alertRoutes } = await import('../../server/routes/alerts')

  app = new Hono()
  app.onError(errorHandler)
  app.route('/api/tickets', ticketRoutes)
  app.route('/api/templates', templateRoutes)
  app.route('/api/alerts', alertRoutes)

  const t = await prisma.tenant.create({ data: { name: 'pt-test ' + Date.now() }, select: { id: true } })
  tenantId = t.id
  authTenantId = tenantId

  ids.customer = await mkUser('Customer A', 'CUSTOMER_USER')
  ids.otherCustomer = await mkUser('Customer B', 'CUSTOMER_USER')
  ids.analyst = await mkUser('Analyst', 'L1_ANALYST')

  ids.mine = (await mkTicket(ids.customer, '我报的单')).id
  ids.others = (await mkTicket(ids.otherCustomer, '别的客户报的单')).id
  ids.internal = (await mkTicket(ids.analyst, '内部安全事件', {
    aiSummary: '内部研判：疑似 C2 回连',
    assetIds: ['secret-asset'],
  })).id

  await prisma.ticketTemplate.createMany({
    data: [
      { tenantId, name: '账号异常报障', category: 'ACCOUNT', catalogVisible: true, catalogOrder: 1 },
      { tenantId, name: '内部应急流程模板', category: 'IR', catalogVisible: false },
    ],
  })
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  await prisma.ticketTimeline.deleteMany({ where: { ticket: { tenantId } } })
  await prisma.ticketComment.deleteMany({ where: { ticket: { tenantId } } })
  await prisma.ticket.deleteMany({ where: { tenantId } })
  await prisma.ticketTemplate.deleteMany({ where: { tenantId } })
  await prisma.ticketCounter.deleteMany({ where: { tenantId } }).catch(() => {})
  await purgeAuditLogs(prisma, { tenantId })
  // 公开回复会异步发评论通知（fire-and-forget），等在途的落库再清，否则删用户撞 Notification 外键
  await new Promise((r) => setTimeout(r, 300))
  await prisma.notification.deleteMany({ where: { tenantId } })
  await prisma.user.deleteMany({ where: { tenantId } })
  await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('报单人只能看到自己的工单（真库）', () => {
  it('列表里没有别人的单子', async () => {
    asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
    const res = await app.request('/api/tickets?limit=100')
    expect(res.status).toBe(200)
    const items = (await res.json()).data.items
    const got = items.map((t: any) => t.id)
    expect(got).toContain(ids.mine)
    expect(got).not.toContain(ids.others)
    expect(got).not.toContain(ids.internal)
  })

  it('筛选参数盖不过可见范围：指定别人的 createdById / assigneeId 拿不到别人的单', async () => {
    asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
    const own = await (await app.request('/api/tickets?limit=100')).json()
    const mine = own.data.items.map((t: any) => t.id)
    const others = await prisma.ticket.findMany({
      where: { tenantId: authTenantId, id: { notIn: mine } },
      select: { createdById: true },
    })
    const creators = [...new Set(others.map((t: any) => t.createdById).filter(Boolean))]
    expect(creators.length).toBeGreaterThan(0)
    for (const id of creators) {
      const body = await (await app.request(`/api/tickets?limit=100&createdById=${id}`)).json()
      expect(body.data.items.filter((t: any) => !mine.includes(t.id))).toEqual([])
    }
  })

  it('列表与详情同一份字段白名单，内部研判与处理组不外泄', async () => {
    asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
    const { data } = await (await app.request('/api/tickets?limit=100')).json()
    expect(data.items.length).toBeGreaterThan(0)
    for (const t of data.items) {
      expect(Object.keys(t).sort()).toEqual(Object.keys(REPORTER_TICKET_SELECT).sort())
    }
  })

  it('分析师看得到全部 —— 收紧的只是报单人', async () => {
    asUser(ids.analyst, 'Analyst', 'L1_ANALYST')
    const items = (await (await app.request('/api/tickets?limit=100')).json()).data.items
    const got = items.map((t: any) => t.id)
    expect(got).toEqual(expect.arrayContaining([ids.mine, ids.others, ids.internal]))
  })

  it('直接按 id 拿别人的单子是 404，不是 200', async () => {
    asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
    expect((await app.request(`/api/tickets/${ids.others}`)).status).toBe(404)
    expect((await app.request(`/api/tickets/${ids.internal}`)).status).toBe(404)
    expect((await app.request(`/api/tickets/${ids.mine}`)).status).toBe(200)
  })

  it('自己的单子也只返回白名单字段，内部研判不外泄', async () => {
    asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
    const body = await (await app.request(`/api/tickets/${ids.mine}`)).json()
    expect(body.data.ticketNumber).toBeTruthy()
    // comments 现在会返回，但只有对外评论（见下方 D8 一组）
    for (const leaky of ['aiSummary', 'assetIds', 'timeline', 'attachments', 'assignmentExplanation']) {
      expect(body.data).not.toHaveProperty(leaky)
    }
  })

  it('导出走同一个 where —— 不能靠换个接口把全部工单拉走', async () => {
    asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
    const res = await app.request('/api/tickets/export')
    // 导出不在报单人白名单里，应当被守卫直接拦下
    expect(res.status).toBe(403)
  })
})

describe.skipIf(!hasDb)('D8 报单人看得到 SOC 的公开回复（真库）', () => {
  let ticketId = ''
  beforeAll(async () => {
    if (!hasDb) return
    ticketId = (await mkTicket(ids.customer, '门户对话')).id
    const at = (s: number) => new Date(Date.UTC(2026, 9, 1, 0, 0, s))
    await prisma.ticketComment.createMany({
      data: [
        { ticketId, content: '我的电脑弹窗勒索', authorId: ids.customer, authorName: 'Customer A', isInternal: false, createdAt: at(1) },
        { ticketId, content: '内部：疑似 LockBit，先别告诉客户', authorId: ids.analyst, authorName: 'Analyst', isInternal: true, createdAt: at(2) },
        { ticketId, content: '您好，我们已远程隔离该主机', authorId: ids.analyst, authorName: 'Analyst', isInternal: false, createdAt: at(3) },
        { ticketId, content: '系统自动回复', authorId: null, authorName: null, isInternal: false, createdAt: at(4) },
      ],
    })
  })

  it('只返回对外评论，按时间正序；内部评论一条都不在', async () => {
    asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
    const body = await (await app.request(`/api/tickets/${ticketId}`)).json()
    expect(body.data.comments.map((c: any) => c.content)).toEqual(['我的电脑弹窗勒索', '您好，我们已远程隔离该主机', '系统自动回复'])
    expect(JSON.stringify(body)).not.toContain('LockBit')
  })

  it('署名只有「我 / 服务台 / 系统」：不回分析员姓名、内部用户 id、isInternal', async () => {
    asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
    const body = await (await app.request(`/api/tickets/${ticketId}`)).json()
    for (const c of body.data.comments) {
      expect(Object.keys(c).sort()).toEqual(['author', 'content', 'createdAt', 'id'])
    }
    expect(body.data.comments.map((c: any) => c.author)).toEqual(['me', 'service_desk', 'system'])
    const raw = JSON.stringify(body)
    expect(raw).not.toContain(ids.analyst)
    expect(raw).not.toContain('Analyst')
  })

  it('别的客户的单子、别的租户的报单人：404，评论拿不到', async () => {
    asUser(ids.otherCustomer, 'Customer B', 'CUSTOMER_USER')
    expect((await app.request(`/api/tickets/${ticketId}`)).status).toBe(404)

    const other = await prisma.tenant.create({ data: { name: 'pt-other ' + Date.now() }, select: { id: true } })
    const saved = authTenantId
    try {
      authTenantId = other.id
      // 同一个用户 id 换到别的租户的会话里也不行：查询带 tenantId
      asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
      expect((await app.request(`/api/tickets/${ticketId}`)).status).toBe(404)
    } finally {
      authTenantId = saved
      await prisma.tenant.delete({ where: { id: other.id } }).catch(() => {})
    }
  })

  it('内部人员的详情不受影响：照常带内部评论', async () => {
    asUser(ids.analyst, 'Analyst', 'L1_ANALYST')
    const body = await (await app.request(`/api/tickets/${ticketId}`)).json()
    expect(body.data.comments.some((c: any) => c.isInternal)).toBe(true)
  })
})

describe.skipIf(!hasDb)('公开回复计入首次响应（真库）', () => {
  async function comment(ticketId: string, body: Record<string, unknown>) {
    return app.request(`/api/tickets/${ticketId}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }
  async function firstResponseAt(ticketId: string) {
    const t = await prisma.ticket.findUnique({ where: { id: ticketId }, select: { slaStatus: true } })
    return (t.slaStatus as any)?.firstResponseAt ?? null
  }
  const sla = () => ({ slaRuleId: 'r', firstResponseAt: null, firstResponseDue: new Date(Date.now() + 3600_000).toISOString(), breachedNodes: [], totalPausedMs: 0 })

  it('分析员的内部评论、报单人自己的评论都不算；分析员的公开回复算，且只记一次', async () => {
    const id = (await mkTicket(ids.customer, '首响', { slaStatus: sla() })).id

    asUser(ids.analyst, 'Analyst', 'L1_ANALYST')
    expect((await comment(id, { content: '内部：先查日志', isInternal: true })).status).toBe(201)
    expect(await firstResponseAt(id)).toBeNull()

    asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
    expect((await comment(id, { content: '还在等' })).status).toBe(201)
    expect(await firstResponseAt(id)).toBeNull()

    asUser(ids.analyst, 'Analyst', 'L1_ANALYST')
    expect((await comment(id, { content: '已收到，正在处理', isInternal: false })).status).toBe(201)
    const first = await firstResponseAt(id)
    expect(first).toBeTruthy()

    await new Promise((r) => setTimeout(r, 20))
    expect((await comment(id, { content: '补充', isInternal: false })).status).toBe(201)
    expect(await firstResponseAt(id)).toBe(first)
    // 工单状态没动：首响靠的是公开回复
    expect((await prisma.ticket.findUnique({ where: { id }, select: { status: true } })).status).toBe('NEW')
  })

  it('记首响失败（库抖动）：评论照常 201，不让接口 500', async () => {
    const id = (await mkTicket(ids.customer, '首响失败', { slaStatus: sla() })).id
    asUser(ids.analyst, 'Analyst', 'L1_ANALYST')
    // recordFirstResponse 是这条路由里唯一的 $executeRaw
    const spy = vi.spyOn(prisma, '$executeRaw').mockRejectedValueOnce(new Error('db down'))
    try {
      expect((await comment(id, { content: '已收到', isInternal: false })).status).toBe(201)
      expect(spy).toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
    expect(await prisma.ticketComment.count({ where: { ticketId: id } })).toBe(1)
  })

  it('D9 内部人员不传 isInternal：默认内部（不对外、不计首响）；报单人不传仍对外', async () => {
    const id = (await mkTicket(ids.customer, '默认内部', { slaStatus: sla() })).id
    asUser(ids.analyst, 'Analyst', 'L1_ANALYST')
    expect((await comment(id, { content: '集成写的备注' })).status).toBe(201)
    asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
    expect((await comment(id, { content: '客户补充' })).status).toBe(201)
    const rows = await prisma.ticketComment.findMany({ where: { ticketId: id }, orderBy: { createdAt: 'asc' } })
    expect(rows.map((r: any) => [r.content, r.isInternal])).toEqual([
      ['集成写的备注', true],
      ['客户补充', false],
    ])
    expect(await firstResponseAt(id)).toBeNull()
    // 报单人看不到那条默认内部的
    const body = await (await app.request(`/api/tickets/${id}`)).json()
    expect(body.data.comments.map((c: any) => c.content)).toEqual(['客户补充'])
  })

  it('没有 SLA 的工单：公开回复不报错，什么都不写', async () => {
    const id = (await mkTicket(ids.customer, '无 SLA')).id
    asUser(ids.analyst, 'Analyst', 'L1_ANALYST')
    expect((await comment(id, { content: '回复', isInternal: false })).status).toBe(201)
    expect((await prisma.ticket.findUnique({ where: { id }, select: { slaStatus: true } })).slaStatus).toBeNull()
  })
})

describe.skipIf(!hasDb)('报单人的写操作面（真库）', () => {
  async function post(path: string, body: unknown) {
    // path 为 '/' 时不能拼成 '/api/tickets/'（带尾斜杠 Hono 不匹配根路由）
    const url = path === '/' ? '/api/tickets' : `/api/tickets${path}`
    return app.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  it('提单的返回值也只有白名单字段', async () => {
    asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
    const res = await app.request('/api/tickets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '返回字段', description: 'x', priority: 'P3', source: 'CUSTOMER' }),
    })
    expect(res.status).toBe(201)
    const { data } = await res.json()
    expect(Object.keys(data).sort()).toEqual(Object.keys(REPORTER_TICKET_SELECT).sort())
  })

  it('提单时来源被锁成 CUSTOMER、指派被清空、P1 降级', async () => {
    asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
    const res = await post('/', {
      title: '门户提单',
      description: '登录异常',
      priority: 'P1',            // 想插队
      source: 'SIEM',            // 想伪造来源
      assigneeId: ids.analyst,   // 想直接点名
      assignmentGroup: 'l3-expert',
    })
    expect(res.status).toBe(201)
    const created = (await res.json()).data
    const row = await prisma.ticket.findFirst({ where: { id: created.id } })
    expect(row.source).toBe('CUSTOMER')
    expect(row.priority).toBe('P2')
    expect(row.assigneeId).toBeNull()
    expect(row.assignmentGroup).toBeNull()
    expect(row.createdById).toBe(ids.customer)
  })

  it('改状态 / 批量 / 指派 / 删除一律 403（fail-closed 白名单）', async () => {
    asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
    const patch = await app.request(`/api/tickets/${ids.mine}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'CLOSED' }),
    })
    expect(patch.status).toBe(403)

    expect((await post('/bulk', { action: 'status', status: 'CLOSED', ids: [ids.mine] })).status).toBe(403)
    expect((await app.request(`/api/tickets/${ids.mine}`, { method: 'DELETE' })).status).toBe(403)
  })

  it('只能在自己的单子上留言，且留不了内部备注', async () => {
    asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
    expect((await post(`/${ids.others}/comments`, { content: '偷看' })).status).toBe(404)

    const ok = await post(`/${ids.mine}/comments`, { content: '补充信息', isInternal: true })
    expect(ok.status).toBe(201)
    const comment = await prisma.ticketComment.findFirst({
      where: { ticketId: ids.mine },
      orderBy: { createdAt: 'desc' },
    })
    // 请求里写了 isInternal:true，落库必须是 false
    expect(comment.isInternal).toBe(false)
  })
})

describe.skipIf(!hasDb)('服务目录（真库）', () => {
  it('报单人只看得到目录项，看不到内部模板', async () => {
    asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
    const items = (await (await app.request('/api/templates')).json()).data.items
    const names = items.map((x: any) => x.name)
    expect(names).toContain('账号异常报障')
    expect(names).not.toContain('内部应急流程模板')
  })

  it('报单人传 catalog=false 也没用 —— 参数不被信任', async () => {
    asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
    const items = (await (await app.request('/api/templates?catalog=false')).json()).data.items
    expect(items.map((x: any) => x.name)).not.toContain('内部应急流程模板')
  })

  it('内部角色默认看全部，加 catalog=true 才只看目录', async () => {
    asUser(ids.analyst, 'Analyst', 'L1_ANALYST')
    const all = (await (await app.request('/api/templates')).json()).data.items
    expect(all.map((x: any) => x.name)).toContain('内部应急流程模板')

    const cat = (await (await app.request('/api/templates?catalog=true')).json()).data.items
    expect(cat.map((x: any) => x.name)).not.toContain('内部应急流程模板')
  })
})

describe.skipIf(!hasDb)('报单人碰不到内部路由（真库）', () => {
  it('告警接口直接 403 —— 此前他能读到全部 IOC 与 SIEM 原文', async () => {
    asUser(ids.customer, 'Customer A', 'CUSTOMER_USER')
    expect((await app.request('/api/alerts')).status).toBe(403)
  })

  it('分析师访问告警不受影响', async () => {
    asUser(ids.analyst, 'Analyst', 'L1_ANALYST')
    expect((await app.request('/api/alerts')).status).toBe(200)
  })
})
