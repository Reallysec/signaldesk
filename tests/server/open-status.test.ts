// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'

/**
 * 开放接口：改工单状态（POST /api/open/tickets/:idOrNumber/status）。真库 + 假 Bot API。
 *
 *  - 作用域：只有 tickets:comment / tickets:sync 的 Key 403；旧 WebhookConfig.secret 403；只有 `*` 也 403（必须显式勾选）
 *  - 限流：每把 Key 每分钟 60 次，超出 429，别的 Key 不受影响
 *  - 请求校验：只能转 IN_PROGRESS / RESOLVED；RESOLVED 必须带人工结案码与说明；AUTO_* 400；转处理中带结案信息 400
 *  - 走 changeTicketStatus：状态机拒绝 409 INVALID_TRANSITION；乐观锁冲突 409 CONFLICT（幂等记录跟着回滚）；
 *    已是目标状态 409 ALREADY_IN_STATUS
 *  - 幂等：Idempotency-Key、sourceRef 两种；同键换单 / 换目标状态 409；同键并发只改一次；重放带 currentStatus
 *  - 租户隔离、已删除、按工单号寻址
 *  - 操作人：时间线、审计、Telegram 状态通报都是「<operatorName>（API：<Key 名>）」，换行压掉，控制 / 格式字符剔除
 *  - 开放接口给的结案码不写进 AI 调查的 humanVerdict
 *
 * 需要可达的 Postgres（TEST_DATABASE_URL 或 DATABASE_URL），否则跳过。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)
if (hasDb) process.env.DATABASE_URL = DB_URL

vi.mock('../../server/lib/event-bus', () => ({ eventBus: { emit: vi.fn(), on: vi.fn() } }))

/** 记下状态流转交给自动化的 facts（静默流转要带 silent，第七轮 L5） */
const automationCalls: Array<{ entityId?: string | null; facts: Record<string, unknown> }> = []
vi.mock('../../server/services/automation-events', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    enqueueAutomation: vi.fn((ctx: { entityId?: string | null; facts: Record<string, unknown> }) => {
      automationCalls.push(ctx)
    }),
  }
})

/**
 * 状态钩子只接 Telegram 的状态通报（真实 notifier + 假 Bot API），其余 SOC 模块（调查、SIEM 回写）不起。
 * 钩子是 fire-and-forget，测试里用 hookDone 等它跑完再看群消息
 */
const hookDone: Promise<unknown>[] = []
vi.mock('../../server/services/soc', () => ({
  socAfterTicketCreated: vi.fn(async () => {}),
  socAfterAlertLinked: vi.fn(async () => {}),
  socAfterTicketStatusChanged: vi.fn((...args: any[]) => {
    const p = import('../../server/services/soc/telegram/notifier').then((n) =>
      (n.onTicketStatusChanged as any)(...args)
    )
    hookDone.push(p)
    return p
  }),
}))

const { tg, fakeFetch, TOKEN } = await import('./soc-telegram-fakes')

let prisma: any
let app: any

const SUFFIX = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
const CHAT = `-100${String(1_000_000_000 + Math.floor(Math.random() * 8_999_999_999))}`
const LEGACY_SECRET = 'legacy-os-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)

const T = { a: '', b: '' }
const K = { update: '', comment: '', sync: '', star: '', updateB: '' }
let chA = ''
let assigneeA = ''
let seq = 0
let msgSeq = 70_000

async function mkKey(tenantId: string, permissions: string[], name: string) {
  const { generateApiKey } = await import('../../server/services/api-key')
  const g = generateApiKey()
  await prisma.apiKey.create({ data: { tenantId, name, key: g.hash, keyPrefix: g.prefix, permissions } })
  return g.plaintext
}

async function mkTicket(opts: { tenantId?: string; status?: string; deleted?: boolean; assigned?: boolean } = {}) {
  seq += 1
  const tenantId = opts.tenantId ?? T.a
  const t = await prisma.ticket.create({
    data: {
      tenantId,
      ticketNumber: `OS-${SUFFIX}-${seq}`,
      title: `os ${seq}`,
      description: 'x',
      priority: 'P3',
      source: 'API',
      status: opts.status ?? 'NEW',
      isDeleted: !!opts.deleted,
      ...(opts.assigned ? { assigneeId: assigneeA } : {}),
    },
    select: { id: true, ticketNumber: true },
  })
  if (tenantId === T.a) {
    await prisma.chatThread.create({
      data: { tenantId, ticketId: t.id, channelId: chA, externalChatId: CHAT, rootMessageId: String(++msgSeq) },
    })
  }
  return t
}

function post(path: string, key: string, body: unknown, headers: Record<string, string> = {}) {
  return app.request(path, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

const resolved = (extra: Record<string, unknown> = {}) => ({
  status: 'RESOLVED',
  closureCode: 'FALSE_POSITIVE',
  closureNote: '扫描器触发，已加白',
  ...extra,
})

const statusOf = async (id: string) => (await prisma.ticket.findUnique({ where: { id }, select: { status: true } })).status
const statusTimeline = (ticketId: string) =>
  prisma.ticketTimeline.findMany({ where: { ticketId, action: 'STATUS_CHANGED' }, orderBy: { createdAt: 'asc' } })

beforeAll(async () => {
  if (!hasDb) return
  ;({ prisma } = await import('../../server/lib/prisma'))
  const api = await import('../../server/services/soc/telegram/api')
  api.tgDeps.fetch = fakeFetch as unknown as typeof fetch
  api.tgDeps.sleep = async () => {}
  const registry = await import('../../server/services/soc/registry')
  const { telegramChatNotifier } = await import('../../server/services/soc/telegram/notifier')
  registry.setChatNotifier(telegramChatNotifier)

  const { openRoutes } = await import('../../server/routes/open')
  const { errorHandler } = await import('../../server/middleware/error-handler')
  const { Hono } = await import('hono')
  app = new Hono().route('/', openRoutes)
  app.onError(errorHandler)

  const { encryptSecret } = await import('../../server/lib/secret-box')
  const { hashWebhookSecret } = await import('../../server/middleware/api-key')
  const { API_KEY_SCOPES: S } = await import('../../server/services/api-key')

  T.a = (await prisma.tenant.create({ data: { name: 'os-A ' + SUFFIX }, select: { id: true } })).id
  T.b = (await prisma.tenant.create({ data: { name: 'os-B ' + SUFFIX }, select: { id: true } })).id
  chA = (
    await prisma.notificationChannel.create({
      data: { tenantId: T.a, name: 'tg', type: 'TELEGRAM', webhookUrl: `telegram:${CHAT}`, config: { chatId: CHAT, forumTopics: false, secret: encryptSecret(TOKEN) } },
      select: { id: true },
    })
  ).id
  assigneeA = (
    await prisma.user.create({
      data: { tenantId: T.a, username: `os-${SUFFIX}`, email: `os-${SUFFIX}@it.local`, password: 'x', name: '小李', role: 'L1_ANALYST' },
      select: { id: true },
    })
  ).id
  K.update = await mkKey(T.a, [S.TICKETS_UPDATE], '自动分诊')
  K.comment = await mkKey(T.a, [S.TICKETS_COMMENT, S.TICKETS_READ, S.TICKETS_WRITE], 'comment-only')
  K.sync = await mkKey(T.a, [S.TICKETS_SYNC], 'sync-only')
  K.star = await mkKey(T.a, ['*'], 'star')
  K.updateB = await mkKey(T.b, [S.TICKETS_UPDATE], 'B 的 Key')
  await prisma.webhookConfig.create({
    data: {
      tenantId: T.a,
      name: 'legacy-os',
      secret: LEGACY_SECRET,
      secretHash: hashWebhookSecret(LEGACY_SECRET),
      eventTypes: ['ALERT_RECEIVED'],
      status: 'ACTIVE',
    },
  })
}, 60000)

afterAll(async () => {
  if (!hasDb || !T.a) return
  await Promise.allSettled(hookDone)
  for (const tenantId of [T.a, T.b]) {
    await prisma.openCommentRequest.deleteMany({ where: { tenantId } })
    await prisma.aiInvestigation.deleteMany({ where: { tenantId } })
    await prisma.chatThread.deleteMany({ where: { tenantId } })
    await prisma.chatBotMessage.deleteMany({ where: { tenantId } }).catch(() => {})
    await prisma.ticket.deleteMany({ where: { tenantId } })
    await prisma.webhookConfig.deleteMany({ where: { tenantId } })
    await prisma.apiKey.deleteMany({ where: { tenantId } })
    await prisma.notificationChannel.deleteMany({ where: { tenantId } })
    await prisma.user.deleteMany({ where: { tenantId } })
    await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  }
})

beforeEach(async () => {
  tg.reset()
  // 改状态按 Key 限流（60 次/分钟），整个文件共用一把会超；每个用例换一把同名的新 Key
  if (hasDb && T.a) {
    const { API_KEY_SCOPES: S } = await import('../../server/services/api-key')
    K.update = await mkKey(T.a, [S.TICKETS_UPDATE], '自动分诊')
  }
})

describe.skipIf(!hasDb)('作用域', () => {
  it('只有 tickets:comment（含 read/write）或 tickets:sync 的 Key 403；旧 Webhook 凭据 403', async () => {
    const t = await mkTicket()
    for (const key of [K.comment, K.sync, LEGACY_SECRET]) {
      expect((await post(`/tickets/${t.id}/status`, key, { status: 'IN_PROGRESS' })).status).toBe(403)
    }
    expect(await statusOf(t.id)).toBe('NEW')
  })

  it('只有 `*` 不行（tickets:update 必须显式勾选）；`*` + tickets:update 可以；`*` 照旧拥有其他作用域', async () => {
    const t = await mkTicket()
    const res = await post(`/tickets/${t.id}/status`, K.star, { status: 'IN_PROGRESS' })
    expect(res.status).toBe(403)
    expect(await statusOf(t.id)).toBe('NEW')

    const { API_KEY_SCOPES: S, hasScope } = await import('../../server/services/api-key')
    const starPlus = await mkKey(T.a, ['*', S.TICKETS_UPDATE], 'star+update')
    expect((await post(`/tickets/${t.id}/status`, starPlus, { status: 'IN_PROGRESS' })).status).toBe(200)
    expect(await statusOf(t.id)).toBe('IN_PROGRESS')

    // `*` 的其他作用域不变：写评论照样能用
    expect((await post(`/tickets/${t.id}/comments`, K.star, { body: 'x' })).status).toBe(201)
    for (const scope of Object.values(S)) {
      expect(hasScope(['*'], scope)).toBe(scope !== S.TICKETS_UPDATE)
    }
  })

  it('tickets:update 不在旧凭据的隐式作用域里', async () => {
    const { LEGACY_WEBHOOK_SCOPES, API_KEY_SCOPES } = await import('../../server/services/api-key')
    expect(LEGACY_WEBHOOK_SCOPES).not.toContain(API_KEY_SCOPES.TICKETS_UPDATE)
  })
})

describe.skipIf(!hasDb)('请求校验 → 400', () => {
  it('只能转 IN_PROGRESS / RESOLVED', async () => {
    const t = await mkTicket({ status: 'RESOLVED' })
    for (const status of ['CLOSED', 'REOPENED', 'TRIAGE', 'PENDING', 'NEW', 'in_progress']) {
      const res = await post(`/tickets/${t.id}/status`, K.update, { status, closureCode: 'DUPLICATE', closureNote: 'x' })
      expect(res.status).toBe(400)
    }
    expect(await statusOf(t.id)).toBe('RESOLVED')
  })

  it('RESOLVED 缺结案码或说明、说明全空白或超 2000、用 AUTO_* 码 → 400', async () => {
    const t = await mkTicket({ status: 'IN_PROGRESS' })
    const bad = [
      { status: 'RESOLVED', closureNote: 'x' },
      { status: 'RESOLVED', closureCode: 'FALSE_POSITIVE' },
      resolved({ closureNote: '   ' }),
      resolved({ closureNote: 'x'.repeat(2001) }),
      resolved({ closureCode: 'AUTO_CLOSED' }),
      resolved({ closureCode: 'AUTO_RECOVERED' }),
      resolved({ closureCode: 'NOT_A_CODE' }),
      resolved({ operatorName: 'x'.repeat(65) }),
      resolved({ sourceRef: 'x'.repeat(201) }),
    ]
    for (const body of bad) expect((await post(`/tickets/${t.id}/status`, K.update, body)).status).toBe(400)
    // 说明恰好 2000 字可以
    expect((await post(`/tickets/${t.id}/status`, K.update, resolved({ closureNote: 'x'.repeat(2000) }))).status).toBe(200)
  })

  it('转 IN_PROGRESS 带 closureCode 或 closureNote → 400', async () => {
    const t = await mkTicket()
    expect((await post(`/tickets/${t.id}/status`, K.update, { status: 'IN_PROGRESS', closureCode: 'DUPLICATE' })).status).toBe(400)
    expect((await post(`/tickets/${t.id}/status`, K.update, { status: 'IN_PROGRESS', closureNote: 'x' })).status).toBe(400)
    expect(await statusOf(t.id)).toBe('NEW')
  })

  it('Idempotency-Key 格式与写评论相同：控制字符、超长 → 400', async () => {
    const t = await mkTicket()
    expect((await post(`/tickets/${t.id}/status`, K.update, { status: 'IN_PROGRESS' }, { 'idempotency-key': 'a b' })).status).toBe(400)
    expect(
      (await post(`/tickets/${t.id}/status`, K.update, { status: 'IN_PROGRESS' }, { 'idempotency-key': 'k'.repeat(201) })).status
    ).toBe(400)
  })
})

describe.skipIf(!hasDb)('状态流转', () => {
  it('NEW → IN_PROGRESS → RESOLVED：返回体、结案码与说明落库、按工单号寻址', async () => {
    const t = await mkTicket()
    const r1 = await post(`/tickets/${t.ticketNumber}/status`, K.update, { status: 'IN_PROGRESS' })
    expect(r1.status).toBe(200)
    expect((await r1.json()).data).toEqual({
      ticketId: t.id,
      ticketNumber: t.ticketNumber,
      status: 'IN_PROGRESS',
      closureCode: null,
      currentStatus: 'IN_PROGRESS',
      duplicate: false,
    })

    const r2 = await post(`/tickets/${t.id}/status`, K.update, resolved())
    expect(r2.status).toBe(200)
    expect((await r2.json()).data).toEqual({
      ticketId: t.id,
      ticketNumber: t.ticketNumber,
      status: 'RESOLVED',
      closureCode: 'FALSE_POSITIVE',
      currentStatus: 'RESOLVED',
      duplicate: false,
    })
    const row = await prisma.ticket.findUnique({ where: { id: t.id }, select: { status: true, closureCode: true, closureNote: true, resolvedAt: true } })
    expect(row).toMatchObject({ status: 'RESOLVED', closureCode: 'FALSE_POSITIVE', closureNote: '扫描器触发，已加白' })
    expect(row.resolvedAt).toBeInstanceOf(Date)
  })

  it('结案连带处置名下活跃告警（复用 changeTicketStatus）', async () => {
    const t = await mkTicket({ status: 'IN_PROGRESS' })
    const a = await prisma.alert.create({
      data: {
        tenantId: T.a,
        ticketId: t.id,
        alertId: `OS-${SUFFIX}-${t.id}`,
        externalAlertId: `os-${SUFFIX}-${t.id}`,
        title: 'x',
        severity: 'HIGH',
        sourcePlatform: 'SPLUNK',
        status: 'NEW',
        fingerprint: `os-fp-${SUFFIX}-${t.id}`,
        alertTime: new Date(),
      },
      select: { id: true },
    })
    expect((await post(`/tickets/${t.id}/status`, K.update, resolved())).status).toBe(200)
    expect((await prisma.alert.findUnique({ where: { id: a.id }, select: { status: true } })).status).toBe('RESOLVED')
    await prisma.alert.deleteMany({ where: { ticketId: t.id } })
  })

  it('状态机不允许 → 409 INVALID_TRANSITION（NEW → RESOLVED、CLOSED → IN_PROGRESS）', async () => {
    const t = await mkTicket()
    const res = await post(`/tickets/${t.id}/status`, K.update, resolved())
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe('INVALID_TRANSITION')
    expect(await statusOf(t.id)).toBe('NEW')

    const c = await mkTicket({ status: 'CLOSED' })
    const res2 = await post(`/tickets/${c.id}/status`, K.update, { status: 'IN_PROGRESS' })
    expect(res2.status).toBe(409)
    expect((await res2.json()).error.code).toBe('INVALID_TRANSITION')
  })

  it('已是目标状态且不是重放 → 409 ALREADY_IN_STATUS，不写时间线', async () => {
    const t = await mkTicket({ status: 'IN_PROGRESS' })
    const res = await post(`/tickets/${t.id}/status`, K.update, { status: 'IN_PROGRESS' })
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe('ALREADY_IN_STATUS')
    // 带一个新幂等键也一样：它不是任何一次请求的重放
    const res2 = await post(`/tickets/${t.id}/status`, K.update, { status: 'IN_PROGRESS' }, { 'idempotency-key': `fresh-${SUFFIX}` })
    expect((await res2.json()).error.code).toBe('ALREADY_IN_STATUS')
    expect(await statusTimeline(t.id)).toHaveLength(0)
  })

  it('乐观锁冲突 → 409 CONFLICT，幂等记录跟着回滚，重试照常执行', async () => {
    const t = await mkTicket()
    const key = `conflict-${SUFFIX}`
    // 构造真实的并发：另一个事务把单改成 TRIAGE、持着行锁不提交。接口读到的是已提交的 NEW，
    // 条件更新（where status = NEW）在行锁上等；对方提交后重新求值命中 0 行 → CONFLICT
    let pending: Promise<Response> | undefined
    await prisma.$transaction(async (tx: any) => {
      await tx.ticket.update({ where: { id: t.id }, data: { status: 'TRIAGE' } })
      pending = post(`/tickets/${t.id}/status`, K.update, { status: 'IN_PROGRESS' }, { 'idempotency-key': key })
      await new Promise((r) => setTimeout(r, 800))
    })
    const res = await pending!
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe('CONFLICT')
    expect(await statusOf(t.id)).toBe('TRIAGE')
    expect(await prisma.openCommentRequest.count({ where: { tenantId: T.a, dedupKey: `status:idem:${key}` } })).toBe(0)

    const retry = await post(`/tickets/${t.id}/status`, K.update, { status: 'IN_PROGRESS' }, { 'idempotency-key': key })
    expect(retry.status).toBe(200)
    expect((await retry.json()).data.duplicate).toBe(false)
    expect(await statusOf(t.id)).toBe('IN_PROGRESS')
  })

  it('按 Key 限流：每分钟 60 次，第 61 次 429 RATE_LIMIT；别的 Key 不受影响', async () => {
    const { API_KEY_SCOPES: S } = await import('../../server/services/api-key')
    const k = await mkKey(T.a, [S.TICKETS_UPDATE], 'rate')
    for (let i = 0; i < 60; i++) {
      expect((await post('/tickets/no-such-ticket/status', k, { status: 'IN_PROGRESS' })).status).toBe(404)
    }
    const res = await post('/tickets/no-such-ticket/status', k, { status: 'IN_PROGRESS' })
    expect(res.status).toBe(429)
    expect((await res.json()).error.code).toBe('RATE_LIMIT')
    expect((await post('/tickets/no-such-ticket/status', K.update, { status: 'IN_PROGRESS' })).status).toBe(404)
  })

  it('不存在、已删除、别的租户的单 → 404 TICKET_NOT_FOUND', async () => {
    const del = await mkTicket({ deleted: true })
    const b = await mkTicket({ tenantId: T.b })
    for (const id of ['no-such-ticket', del.id, b.id, b.ticketNumber]) {
      const res = await post(`/tickets/${id}/status`, K.update, { status: 'IN_PROGRESS' })
      expect(res.status).toBe(404)
      expect((await res.json()).error.code).toBe('TICKET_NOT_FOUND')
    }
    expect(await statusOf(b.id)).toBe('NEW')
    // B 自己的 Key 改得动 B 的单
    expect((await post(`/tickets/${b.id}/status`, K.updateB, { status: 'IN_PROGRESS' })).status).toBe(200)
  })
})

describe.skipIf(!hasDb)('幂等', () => {
  it('Idempotency-Key：重放返回第一次的结果 duplicate:true，只改一次', async () => {
    const t = await mkTicket({ status: 'IN_PROGRESS' })
    const h = { 'idempotency-key': `idem-${SUFFIX}-1` }
    const first = await (await post(`/tickets/${t.id}/status`, K.update, resolved(), h)).json()
    expect(first.data.duplicate).toBe(false)
    const again = await post(`/tickets/${t.id}/status`, K.update, resolved({ closureCode: 'DUPLICATE' }), h)
    expect(again.status).toBe(200)
    // 第一次的结果：结案码是 FALSE_POSITIVE，不是重放请求里的 DUPLICATE
    expect((await again.json()).data).toEqual({ ...first.data, duplicate: true })
    expect(await statusTimeline(t.id)).toHaveLength(1)
  })

  it('sourceRef：同一事件先转处理中再转已解决不算重放；同一步重放 duplicate', async () => {
    const t = await mkTicket()
    const ref = `notable-${SUFFIX}`
    expect((await (await post(`/tickets/${t.id}/status`, K.update, { status: 'IN_PROGRESS', sourceRef: ref })).json()).data.duplicate).toBe(false)
    const r2 = await (await post(`/tickets/${t.id}/status`, K.update, resolved({ sourceRef: ref }))).json()
    expect(r2.data).toMatchObject({ status: 'RESOLVED', duplicate: false })
    const r3 = await post(`/tickets/${t.id}/status`, K.update, resolved({ sourceRef: ref }))
    expect(r3.status).toBe(200)
    expect((await r3.json()).data).toMatchObject({ status: 'RESOLVED', closureCode: 'FALSE_POSITIVE', duplicate: true })
    const r4 = await post(`/tickets/${t.id}/status`, K.update, { status: 'IN_PROGRESS', sourceRef: ref })
    expect((await r4.json()).data).toMatchObject({ status: 'IN_PROGRESS', duplicate: true })
    expect(await statusTimeline(t.id)).toHaveLength(2)
    // sourceRef 记进时间线
    expect((await statusTimeline(t.id))[1].metadata).toMatchObject({ source: 'open_api', sourceRef: ref })
  })

  it('同一个键用在别的工单上 → 409 IDEMPOTENCY_KEY_REUSED；换目标状态也是', async () => {
    const t1 = await mkTicket()
    const t2 = await mkTicket()
    const h = { 'idempotency-key': `idem-${SUFFIX}-reuse` }
    expect((await post(`/tickets/${t1.id}/status`, K.update, { status: 'IN_PROGRESS' }, h)).status).toBe(200)
    const res = await post(`/tickets/${t2.id}/status`, K.update, { status: 'IN_PROGRESS' }, h)
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe('IDEMPOTENCY_KEY_REUSED')
    expect(await statusOf(t2.id)).toBe('NEW')
    const res2 = await post(`/tickets/${t1.id}/status`, K.update, resolved(), h)
    expect((await res2.json()).error.code).toBe('IDEMPOTENCY_KEY_REUSED')

    const ref = `ref-${SUFFIX}-reuse`
    expect((await post(`/tickets/${t1.id}/status`, K.update, resolved({ sourceRef: ref }))).status).toBe(200)
    const res3 = await post(`/tickets/${t2.id}/status`, K.update, resolved({ sourceRef: ref }))
    expect((await res3.json()).error.code).toBe('IDEMPOTENCY_KEY_REUSED')
  })

  it('与写评论的幂等键互不撞；别的 Key 用同一个键各算各的', async () => {
    const t = await mkTicket()
    const h = { 'idempotency-key': `idem-${SUFFIX}-shared` }
    const { API_KEY_SCOPES: S } = await import('../../server/services/api-key')
    const both = await mkKey(T.a, [S.TICKETS_UPDATE, S.TICKETS_COMMENT], 'both')
    expect((await post(`/tickets/${t.id}/comments`, both, { body: '先写一条' }, h)).status).toBe(201)
    const res = await post(`/tickets/${t.id}/status`, both, { status: 'IN_PROGRESS' }, h)
    expect(res.status).toBe(200)
    expect((await res.json()).data.duplicate).toBe(false)
  })

  it('重放带 currentStatus：工单之后被重开，重放仍是第一次的 RESOLVED，但 currentStatus 是 REOPENED', async () => {
    const t = await mkTicket({ status: 'IN_PROGRESS' })
    const h = { 'idempotency-key': crypto.randomUUID() }
    expect((await post(`/tickets/${t.id}/status`, K.update, resolved(), h)).status).toBe(200)
    await prisma.ticket.update({ where: { id: t.id }, data: { status: 'REOPENED' } })
    const res = await post(`/tickets/${t.id}/status`, K.update, resolved(), h)
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ status: 'RESOLVED', currentStatus: 'REOPENED', duplicate: true })
  })

  it('同键并发：只改一次，其余按重放返回', async () => {
    const t = await mkTicket({ status: 'IN_PROGRESS' })
    const h = { 'idempotency-key': `idem-${SUFFIX}-race` }
    const all = await Promise.all(Array.from({ length: 6 }, () => post(`/tickets/${t.id}/status`, K.update, resolved(), h)))
    const bodies = await Promise.all(all.map((r: Response) => r.json()))
    expect(all.map((r: Response) => r.status)).toEqual(Array(6).fill(200))
    expect(bodies.filter((b: any) => b.data.duplicate === false)).toHaveLength(1)
    // 撞唯一约束按重放返回的，currentStatus 也是提交后的状态，不是开头读到的旧快照
    expect(bodies.map((b: any) => b.data.currentStatus)).toEqual(Array(6).fill('RESOLVED'))
    expect(await statusTimeline(t.id)).toHaveLength(1)
  })
})

describe.skipIf(!hasDb)('操作人与审计', () => {
  it('时间线、审计：「<operatorName>（API：<Key 名>）」，换行压掉；origin 带 apiKeyId 与 sourceRef', async () => {
    const t = await mkTicket({ status: 'IN_PROGRESS' })
    const res = await post(`/tickets/${t.id}/status`, K.update, resolved({ operatorName: '分诊\n机器人', sourceRef: 'nb-1' }))
    expect(res.status).toBe(200)
    const [tl] = await statusTimeline(t.id)
    expect(tl.performedById).toBeNull()
    expect(tl.performedByName).toBe('分诊 机器人（API：自动分诊）')
    expect(tl.metadata).toMatchObject({ from: 'IN_PROGRESS', to: 'RESOLVED', closureCode: 'FALSE_POSITIVE', source: 'open_api', sourceRef: 'nb-1' })
    expect(typeof tl.metadata.apiKeyId).toBe('string')

    await vi.waitFor(async () => {
      const audit = await prisma.auditLog.findFirst({ where: { tenantId: T.a, resourceId: t.id, type: 'TICKET_STATUS' } })
      expect(audit).toBeTruthy()
      expect(audit.userName).toBe('分诊 机器人（API：自动分诊）')
      expect(audit.userId).toBeNull()
      expect(audit.metadata).toMatchObject({ source: 'open_api', apiKeyId: tl.metadata.apiKeyId, sourceRef: 'nb-1' })
    })
  })

  it('operatorName 与 Key 名里的控制字符、格式字符（RLO、零宽）剔除', async () => {
    const { apiAuthorName } = await import('../../server/services/open-comments')
    expect(apiAuthorName('张\u202E三\u200B\t李\u0007', 'Key\u200D\u2066名')).toBe('张三 李（API：Key名）')
    const t = await mkTicket()
    const res = await post(`/tickets/${t.id}/status`, K.update, { status: 'IN_PROGRESS', operatorName: '分\u202E诊\u200B机器人\u0000x' })
    expect(res.status).toBe(200)
    const [tl] = await statusTimeline(t.id)
    expect(tl.performedByName).toBe('分诊机器人 x（API：自动分诊）')
    expect(/[\p{Cc}\p{Cf}]/u.test(tl.performedByName)).toBe(false)
  })

  it('开放接口的结案码不写进 AI 调查的 humanVerdict；不带 open_api 来源的同样流转会写', async () => {
    const t = await mkTicket({ status: 'IN_PROGRESS' })
    const inv = await prisma.aiInvestigation.create({ data: { tenantId: T.a, ticketId: t.id, status: 'DONE' }, select: { id: true } })
    expect((await post(`/tickets/${t.id}/status`, K.update, resolved())).status).toBe(200)
    const row = await prisma.aiInvestigation.findUnique({ where: { id: inv.id }, select: { humanVerdict: true, humanVerdictAt: true } })
    expect(row).toEqual({ humanVerdict: null, humanVerdictAt: null })

    // 对照：不带 open_api 来源走同一个 changeTicketStatus 会配上判定，说明上面是来源被跳过，而不是没找到调查
    const t2 = await mkTicket({ status: 'IN_PROGRESS' })
    const inv2 = await prisma.aiInvestigation.create({ data: { tenantId: T.a, ticketId: t2.id, status: 'DONE' }, select: { id: true } })
    const { changeTicketStatus } = await import('../../server/services/ticket-lifecycle')
    const full = await prisma.ticket.findUnique({ where: { id: t2.id } })
    // userId 为空（不进审计的用户外键）：判定只看来源，与是不是真人账号无关
    const r = await changeTicketStatus(T.a, { userId: null, name: '小李' }, full, 'RESOLVED', {
      closure: { code: 'FALSE_POSITIVE', note: '人工判定' },
    })
    expect(r.ok).toBe(true)
    expect((await prisma.aiInvestigation.findUnique({ where: { id: inv2.id }, select: { humanVerdict: true } })).humanVerdict).toBe('FALSE_POSITIVE')
  })

  it('没给 operatorName：记「API：<Key 名>」', async () => {
    const t = await mkTicket()
    expect((await post(`/tickets/${t.id}/status`, K.update, { status: 'IN_PROGRESS' })).status).toBe(200)
    const [tl] = await statusTimeline(t.id)
    expect(tl.performedByName).toBe('API：自动分诊')
  })

  it('Telegram：开放接口改状态 → 卡片按最新状态重渲染（结论取开放接口写的说明），回复署名「服务台」', async () => {
    // 前面用例的状态钩子是 fire-and-forget，等它们发完再清空，免得混进本用例的群消息
    await Promise.allSettled(hookDone)
    tg.reset()
    hookDone.length = 0
    const t = await mkTicket({ status: 'IN_PROGRESS' })
    expect((await post(`/tickets/${t.id}/status`, K.update, resolved({ operatorName: 'Splunk 分诊' }))).status).toBe(200)
    await vi.waitFor(() => expect(hookDone.length).toBe(1))
    await Promise.all(hookDone)
    const sep = String.fromCharCode(0x3000)
    // 这张单没有可编辑的卡片记录（测试里直接建的线程）：发一张新卡，再回复一句
    const sends = tg.of('sendMessage').map((c: any) => c.params.text as string)
    const card = sends.find((s) => s.includes('安全告警'))
    expect(card).toContain(`结论${sep}误报（扫描器触发，已加白）`)
    expect(sends).toContain('服务台（API：自动分诊） 已解决：误报')
    // 署名只带 Key 名，不带调用方给的操作人名
    expect(sends.join(' ')).not.toContain('Splunk 分诊')

    tg.reset()
    hookDone.length = 0
    const t2 = await mkTicket({ assigned: true })
    expect((await post(`/tickets/${t2.id}/status`, K.update, { status: 'IN_PROGRESS' })).status).toBe(200)
    await vi.waitFor(() => expect(hookDone.length).toBe(1))
    await Promise.all(hookDone)
    expect(tg.of('sendMessage').map((c: any) => c.params.text as string)).toContain('服务台（API：自动分诊） 已认领')
  })

  it('notify=false 静默结案：群里一条都不发，时间线与状态钩子都标明静默；不带 notify 照常推（默认 true）', async () => {
    await Promise.allSettled(hookDone)
    tg.reset()
    hookDone.length = 0
    const t = await mkTicket({ status: 'IN_PROGRESS' })
    expect((await post(`/tickets/${t.id}/status`, K.update, resolved({ notify: false }))).status).toBe(200)
    await vi.waitFor(() => expect(hookDone.length).toBe(1))
    await Promise.all(hookDone)
    expect(tg.of('sendMessage')).toHaveLength(0)
    const [tl] = await statusTimeline(t.id)
    expect(tl.description).toContain('（静默结案，未推送）')
    expect(tl.metadata).toMatchObject({ source: 'open_api', silent: true })
    const row = await prisma.ticket.findUnique({ where: { id: t.id } })
    expect(row.status).toBe('RESOLVED')
    // 结案说明来源记下来：开放接口写的
    expect(row.closureNoteSource).toBe('open_api')
    // 交给自动化的 facts 带 silent：规则里的推送据此跳过 Telegram
    expect(automationCalls.filter((c) => c.entityId === t.id).at(-1)!.facts).toMatchObject({ toStatus: 'RESOLVED', silent: true })

    // 之后由人关单、不带新说明：说明沿用，来源也沿用（不按这次操作人算成 user）
    const { changeTicketStatus } = await import('../../server/services/ticket-lifecycle')
    const r = await changeTicketStatus(T.a, { userId: null, name: '小李' }, row, 'CLOSED', {})
    expect(r.ok).toBe(true)
    const closed = await prisma.ticket.findUnique({ where: { id: t.id } })
    expect(closed.closureNote).toBe(row.closureNote)
    expect(closed.closureNoteSource).toBe('open_api')
    expect(automationCalls.filter((c) => c.entityId === t.id).at(-1)!.facts.silent).toBeUndefined()
    // 重开：结案码、说明与来源一起清空；再由系统路径写新说明结案，来源记 system（人写的记 user，见群命令用例）
    expect((await changeTicketStatus(T.a, { userId: null, name: '小李' }, closed, 'REOPENED', { reason: '误关' })).ok).toBe(true)
    const reopened = await prisma.ticket.findUnique({ where: { id: t.id } })
    expect(reopened).toMatchObject({ closureCode: null, closureNote: null, closureNoteSource: null })
    expect((await changeTicketStatus(T.a, { userId: null, name: '小李' }, reopened, 'IN_PROGRESS', {})).ok).toBe(true)
    const working = await prisma.ticket.findUnique({ where: { id: t.id } })
    expect(
      (await changeTicketStatus(T.a, { userId: null, name: '自动化' }, working, 'RESOLVED', { closure: { code: 'FALSE_POSITIVE', note: '规则判定为扫描器。' } })).ok
    ).toBe(true)
    expect((await prisma.ticket.findUnique({ where: { id: t.id } })).closureNoteSource).toBe('system')

    // notify 不是布尔值：400
    const t2 = await mkTicket({ status: 'IN_PROGRESS' })
    expect((await post(`/tickets/${t2.id}/status`, K.update, resolved({ notify: 'no' }))).status).toBe(400)

    // 默认（不带 notify）照常推
    tg.reset()
    hookDone.length = 0
    expect((await post(`/tickets/${t2.id}/status`, K.update, resolved())).status).toBe(200)
    await vi.waitFor(() => expect(hookDone.length).toBe(1))
    await Promise.all(hookDone)
    expect(tg.of('sendMessage').length).toBeGreaterThan(0)
    const [tl2] = await statusTimeline(t2.id)
    expect(tl2.description).not.toContain('静默')
  })

  it('值班群回复署名：开放接口写「服务台（API：Key 名）」，系统路径写「服务台」', async () => {
    const { staffStatusReply } = await import('../../server/services/soc/telegram/format')
    expect(staffStatusReply({ actorUserId: null, actorName: 'API：SignalDesk', actorSource: 'open_api', to: 'RESOLVED', closureCode: 'FALSE_POSITIVE' })).toBe(
      '服务台（API：SignalDesk） 已解决：误报'
    )
    expect(staffStatusReply({ actorUserId: null, actorName: 'SignalDesk', actorSource: null, to: 'RESOLVED', closureCode: 'FALSE_POSITIVE' })).toBe('服务台 已解决：误报')
    expect(
      staffStatusReply({ actorUserId: null, actorName: `${'长'.repeat(64)}（API：${'k'.repeat(64)}）`, actorSource: 'open_api', to: 'IN_PROGRESS', closureCode: null })
    ).toBe(`服务台（API：${'k'.repeat(64)}） 已认领`)
  })
})
