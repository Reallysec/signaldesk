// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'

/**
 * 开放接口：写评论（POST /api/open/tickets/:idOrNumber/comments）、AI 追问拉取（GET /api/open/followups）
 * 与报失败（POST /api/open/followups/:id/fail）。真库 + 假 Bot API。
 *
 *  - 作用域：只有 tickets:sync 的 Key 调写接口 403；旧 WebhookConfig.secret 403；tickets:comment 拉追问 403
 *  - 署名不冒充真人；authorId 为空；对外评论刷新 updatedAt、内部不刷新
 *  - 幂等：Idempotency-Key、sourceRef 两种；同键换单 409；同键并发只写一条
 *  - followupId 状态机：PENDING → DONE（同一事务写 commentId）；同一幂等请求重放 duplicate、别的请求 409；
 *    跨单 / 跨租户 404；FAILED 的不能再写回
 *  - fail 接口：PENDING → FAILED + 群里回一句；重放 duplicate 不再发；DONE 的 409
 *  - 推送 Telegram：挂工单根消息 / 回复发问的那条；超长分段；纯文本不带 parse_mode（不解析 HTML / Markdown）
 *  - 404：不存在、已删除；已关闭的单可以写；按工单号寻址
 *  - 租户隔离与追问列表的翻页、过滤、字段
 *
 * 需要可达的 Postgres（TEST_DATABASE_URL 或 DATABASE_URL），否则跳过。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)
if (hasDb) process.env.DATABASE_URL = DB_URL

vi.mock('../../server/lib/event-bus', () => ({ eventBus: { emit: vi.fn(), on: vi.fn() } }))

const { tg, fakeFetch, TOKEN } = await import('./soc-telegram-fakes')

let prisma: any
let app: any

const SUFFIX = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
const CHAT = `-100${String(1_000_000_000 + Math.floor(Math.random() * 8_999_999_999))}`
const LEGACY_SECRET = 'legacy-oc-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)

const T = { a: '', b: '' }
const K = { comment: '', sync: '', both: '', commentB: '', syncB: '' }
let chA = ''
let userA = ''
let seq = 0
let msgSeq = 50_000

async function mkKey(tenantId: string, permissions: string[], name: string) {
  const { generateApiKey } = await import('../../server/services/api-key')
  const g = generateApiKey()
  await prisma.apiKey.create({ data: { tenantId, name, key: g.hash, keyPrefix: g.prefix, permissions } })
  return g.plaintext
}

async function mkTicket(opts: { tenantId?: string; status?: string; deleted?: boolean; thread?: boolean } = {}) {
  seq += 1
  const tenantId = opts.tenantId ?? T.a
  const t = await prisma.ticket.create({
    data: {
      tenantId,
      ticketNumber: `OC-${SUFFIX}-${seq}`,
      title: `oc ${seq}`,
      description: 'x',
      priority: 'P3',
      source: 'API',
      status: opts.status ?? 'IN_PROGRESS',
      isDeleted: !!opts.deleted,
    },
    select: { id: true, ticketNumber: true },
  })
  const root = ++msgSeq
  if (opts.thread !== false && tenantId === T.a) {
    await prisma.chatThread.create({
      data: { tenantId, ticketId: t.id, channelId: chA, externalChatId: CHAT, rootMessageId: String(root) },
    })
  }
  return { ...t, root }
}

async function mkFollowup(ticketId: string, tenantId = T.a, status = 'PENDING') {
  return prisma.ticketFollowup.create({
    data: {
      tenantId,
      ticketId,
      question: '查一下这台主机的登录记录',
      requesterUserId: userA,
      requesterName: '王主管',
      chatId: CHAT,
      messageId: String(++msgSeq),
      status,
    },
  })
}

function post(path: string, key: string, body: unknown, headers: Record<string, string> = {}) {
  return app.request(path, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

function get(path: string, key: string) {
  return app.request(path, { headers: { authorization: `Bearer ${key}` } })
}

const sends = () => tg.of('sendMessage').map((c) => c.params)

beforeAll(async () => {
  if (!hasDb) return
  ;({ prisma } = await import('../../server/lib/prisma'))
  const api = await import('../../server/services/soc/telegram/api')
  api.tgDeps.fetch = fakeFetch as unknown as typeof fetch
  api.tgDeps.sleep = async () => {}
  // 生产上由 telegram 模块的 register() 注册；这里只注册通报实现，不起轮询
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

  T.a = (await prisma.tenant.create({ data: { name: 'oc-A ' + SUFFIX }, select: { id: true } })).id
  T.b = (await prisma.tenant.create({ data: { name: 'oc-B ' + SUFFIX }, select: { id: true } })).id
  chA = (
    await prisma.notificationChannel.create({
      data: { tenantId: T.a, name: 'tg', type: 'TELEGRAM', webhookUrl: `telegram:${CHAT}`, config: { chatId: CHAT, forumTopics: false, secret: encryptSecret(TOKEN) } },
      select: { id: true },
    })
  ).id
  userA = (
    await prisma.user.create({
      data: { tenantId: T.a, username: `oc-${SUFFIX}`, email: `oc-${SUFFIX}@it.local`, password: 'x', name: '王主管', role: 'SOC_MANAGER' },
      select: { id: true },
    })
  ).id
  K.comment = await mkKey(T.a, [S.TICKETS_COMMENT], 'Splunk 同步')
  K.sync = await mkKey(T.a, [S.TICKETS_SYNC, S.TICKETS_READ, S.TICKETS_WRITE], 'sync-only')
  K.both = await mkKey(T.a, [S.TICKETS_SYNC, S.TICKETS_COMMENT], 'both')
  K.commentB = await mkKey(T.b, [S.TICKETS_COMMENT], 'B 的 Key')
  K.syncB = await mkKey(T.b, [S.TICKETS_SYNC], 'B sync')
  await prisma.webhookConfig.create({
    data: {
      tenantId: T.a,
      name: 'legacy-oc',
      secret: LEGACY_SECRET,
      secretHash: hashWebhookSecret(LEGACY_SECRET),
      eventTypes: ['ALERT_RECEIVED'],
      status: 'ACTIVE',
    },
  })
}, 60000)

afterAll(async () => {
  if (!hasDb || !T.a) return
  for (const tenantId of [T.a, T.b]) {
    await prisma.openCommentRequest.deleteMany({ where: { tenantId } })
    await prisma.chatThread.deleteMany({ where: { tenantId } })
    await prisma.ticket.deleteMany({ where: { tenantId } })
    await prisma.webhookConfig.deleteMany({ where: { tenantId } })
    await prisma.apiKey.deleteMany({ where: { tenantId } })
    await prisma.notificationChannel.deleteMany({ where: { tenantId } })
    await prisma.user.deleteMany({ where: { tenantId } })
    await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  }
})

beforeEach(() => {
  tg.reset()
})

describe.skipIf(!hasDb)('作用域', () => {
  it('只有 tickets:sync（含 read/write）的 Key 调写接口 403；旧 Webhook 凭据 403', async () => {
    const t = await mkTicket()
    const f = await mkFollowup(t.id)
    for (const key of [K.sync, LEGACY_SECRET]) {
      expect((await post(`/tickets/${t.id}/comments`, key, { body: 'x' })).status).toBe(403)
      expect((await post(`/followups/${f.id}/fail`, key, { reason: 'x' })).status).toBe(403)
    }
    expect(await prisma.ticketComment.count({ where: { ticketId: t.id } })).toBe(0)
  })

  it('拉追问要 tickets:sync：只有 tickets:comment 的 Key 403', async () => {
    expect((await get('/followups', K.comment)).status).toBe(403)
    expect((await get('/followups', LEGACY_SECRET)).status).toBe(403)
    expect((await get('/followups', K.sync)).status).toBe(200)
  })

  it('tickets:comment 不在旧凭据的隐式作用域里', async () => {
    const { LEGACY_WEBHOOK_SCOPES, API_KEY_SCOPES } = await import('../../server/services/api-key')
    expect(LEGACY_WEBHOOK_SCOPES).not.toContain(API_KEY_SCOPES.TICKETS_COMMENT)
  })
})

describe.skipIf(!hasDb)('写评论', () => {
  it('默认内部；authorId 为空、署名带 Key 名；推到工单卡片下；内部不刷新 updatedAt', async () => {
    const t = await mkTicket()
    await prisma.$executeRaw`UPDATE "Ticket" SET "updatedAt" = '2020-01-01' WHERE id = ${t.id}`
    const res = await post(`/tickets/${t.id}/comments`, K.comment, { body: '登录记录正常', authorName: 'Splunk\nBot' })
    expect(res.status).toBe(201)
    const { data } = await res.json()
    expect(data).toEqual({ commentId: expect.any(String), duplicate: false })
    const c = await prisma.ticketComment.findUnique({ where: { id: data.commentId } })
    expect(c).toMatchObject({ ticketId: t.id, content: '登录记录正常', isInternal: true, authorId: null, authorName: 'Splunk Bot（API：Splunk 同步）' })
    expect((await prisma.ticket.findUnique({ where: { id: t.id } })).updatedAt.toISOString()).toBe('2020-01-01T00:00:00.000Z')
    const [tl] = await prisma.ticketTimeline.findMany({ where: { ticketId: t.id, action: 'COMMENTED' } })
    expect(tl).toMatchObject({ performedById: null, performedByName: 'Splunk Bot（API：Splunk 同步）', metadata: expect.objectContaining({ source: 'open_api' }) })

    const [msg] = sends()
    expect(msg).toMatchObject({
      chat_id: CHAT,
      reply_parameters: { message_id: t.root, allow_sending_without_reply: true },
    })
    // 普通评论也压成短笔记（HTML，末行工单号 + 链接），全文在评论里
    expect(msg.parse_mode).toBe('HTML')
    const lines = msg.text.split('\n')
    expect(lines.slice(0, 2)).toEqual([`[API] Splunk Bot（API：Splunk 同步） · 内部备注 · ${t.ticketNumber}`, '登录记录正常'])
    expect(lines.at(-1).startsWith(t.ticketNumber)).toBe(true)
  })

  it('不给 authorName 用 Key 名；对外评论刷新 updatedAt；按工单号寻址；已关闭的单可以写', async () => {
    const t = await mkTicket({ status: 'CLOSED' })
    await prisma.$executeRaw`UPDATE "Ticket" SET "updatedAt" = '2020-01-01' WHERE id = ${t.id}`
    const res = await post(`/tickets/${t.ticketNumber}/comments`, K.comment, { body: '对外说明', visibility: 'public' })
    expect(res.status).toBe(201)
    const { data } = await res.json()
    const c = await prisma.ticketComment.findUnique({ where: { id: data.commentId } })
    expect(c).toMatchObject({ isInternal: false, authorName: 'API：Splunk 同步' })
    expect((await prisma.ticket.findUnique({ where: { id: t.id } })).updatedAt.getTime()).toBeGreaterThan(Date.parse('2021-01-01'))
  })

  it('404：不存在、已删除、别的租户的单', async () => {
    const del = await mkTicket({ deleted: true })
    const other = await mkTicket({ tenantId: T.b })
    for (const id of ['no-such-ticket', del.id, other.id, other.ticketNumber]) {
      const res = await post(`/tickets/${id}/comments`, K.comment, { body: 'x' })
      expect(res.status).toBe(404)
      expect((await res.json()).error.code).toBe('TICKET_NOT_FOUND')
    }
    expect(await prisma.ticketComment.count({ where: { ticketId: { in: [del.id, other.id] } } })).toBe(0)
  })

  it('400：空正文、只有空白、超长、非法 visibility、非法 Idempotency-Key', async () => {
    const t = await mkTicket()
    for (const body of [{ body: '' }, { body: '   ' }, { body: 'x'.repeat(20_001) }, { body: 'x', visibility: 'secret' }, { body: 'x', authorName: 'a'.repeat(65) }]) {
      expect((await post(`/tickets/${t.id}/comments`, K.comment, body)).status).toBe(400)
    }
    expect((await post(`/tickets/${t.id}/comments`, K.comment, { body: 'x' }, { 'idempotency-key': 'a'.repeat(201) })).status).toBe(400)
    expect(await prisma.ticketComment.count({ where: { ticketId: t.id } })).toBe(0)
  })

  it('推送：超长评论压成单段短笔记（≤ 8 行、≤ 4096）；正文里的 HTML 被转义、不生效；全文留在评论里', async () => {
    const t = await mkTicket()
    const body = '<b>粗体</b> 和 [链接](http://evil.example)\n' + 'a'.repeat(9000) + '\n' + Array.from({ length: 12 }, (_, i) => `第 ${i} 行`).join('\n')
    const res = await post(`/tickets/${t.id}/comments`, K.comment, { body })
    expect(res.status).toBe(201)
    const parts = sends()
    expect(parts.length).toBe(1)
    const p = parts[0]
    expect(p.text.length).toBeLessThanOrEqual(4096)
    expect(p.parse_mode).toBe('HTML')
    expect(p.reply_parameters.message_id).toBe(t.root)
    expect(p.text.split('\n').length).toBeLessThanOrEqual(8)
    expect(p.text).toContain('&lt;b&gt;粗体&lt;/b&gt;')
    expect(p.text).not.toContain('<b>')
    const { data } = await res.json()
    expect((await prisma.ticketComment.findUnique({ where: { id: data.commentId } })).content).toBe(body)
  })
})

describe.skipIf(!hasDb)('幂等', () => {
  it('Idempotency-Key：重复提交返回第一次的结果 + duplicate，只写一条、只推一次', async () => {
    const t = await mkTicket()
    const h = { 'idempotency-key': `idem-${SUFFIX}-1` }
    const r1 = await (await post(`/tickets/${t.id}/comments`, K.comment, { body: '第一次' }, h)).json()
    const res2 = await post(`/tickets/${t.id}/comments`, K.comment, { body: '第二次内容不同也按第一次' }, h)
    expect(res2.status).toBe(201)
    const r2 = await res2.json()
    expect(r2.data).toEqual({ commentId: r1.data.commentId, duplicate: true })
    expect(await prisma.ticketComment.count({ where: { ticketId: t.id } })).toBe(1)
    expect(sends()).toHaveLength(1)
    // 同一个 Idempotency-Key 换一把 Key：是另一个调用方，不算重复
    const r3 = await (await post(`/tickets/${t.id}/comments`, K.both, { body: '另一把 Key' }, h)).json()
    expect(r3.data.duplicate).toBe(false)
  })

  it('幂等窗口 30 天：写评论时顺带清掉 30 天前的幂等记录，之后同键按新请求写入', async () => {
    const t = await mkTicket()
    const h = { 'idempotency-key': `idem-${SUFFIX}-old` }
    const r1 = await (await post(`/tickets/${t.id}/comments`, K.comment, { body: '一个月前' }, h)).json()
    await prisma.openCommentRequest.updateMany({
      where: { commentId: r1.data.commentId },
      data: { createdAt: new Date(Date.now() - 31 * 86_400_000) },
    })
    // 直接调清理本体，不去抢全局锁（并行的用例也会用到这把锁；写评论时顺带清理走的是同一个函数）
    const { purgeExpiredChatRecords } = await import('../../server/services/soc/telegram/bot-messages')
    await purgeExpiredChatRecords()
    const r2 = await (await post(`/tickets/${t.id}/comments`, K.comment, { body: '同键再来' }, h)).json()
    expect(r2.data.duplicate).toBe(false)
    expect(r2.data.commentId).not.toBe(r1.data.commentId)
  })

  it('同一个 Idempotency-Key 用在另一张单上：409', async () => {
    const t1 = await mkTicket()
    const t2 = await mkTicket()
    const h = { 'idempotency-key': `idem-${SUFFIX}-2` }
    expect((await post(`/tickets/${t1.id}/comments`, K.comment, { body: 'a' }, h)).status).toBe(201)
    const res = await post(`/tickets/${t2.id}/comments`, K.comment, { body: 'a' }, h)
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe('IDEMPOTENCY_KEY_REUSED')
  })

  it('没有 Idempotency-Key 时按 sourceRef 去重；有 Idempotency-Key 时 sourceRef 不参与', async () => {
    const t = await mkTicket()
    const ref = `splunk:notable:${SUFFIX}`
    const r1 = await (await post(`/tickets/${t.id}/comments`, K.comment, { body: 'a', sourceRef: ref })).json()
    const r2 = await (await post(`/tickets/${t.id}/comments`, K.comment, { body: 'b', sourceRef: ref })).json()
    expect(r2.data).toEqual({ commentId: r1.data.commentId, duplicate: true })
    const r3 = await (await post(`/tickets/${t.id}/comments`, K.comment, { body: 'c', sourceRef: ref }, { 'idempotency-key': `idem-${SUFFIX}-3` })).json()
    expect(r3.data.duplicate).toBe(false)
    expect(await prisma.ticketComment.count({ where: { ticketId: t.id } })).toBe(2)
  })

  it('同键并发：只写一条评论，其余都是 duplicate', async () => {
    const t = await mkTicket()
    const h = { 'idempotency-key': `idem-${SUFFIX}-race` }
    const all = await Promise.all(Array.from({ length: 6 }, () => post(`/tickets/${t.id}/comments`, K.comment, { body: 'race' }, h)))
    const bodies = await Promise.all(all.map((r: Response) => r.json()))
    expect(all.map((r: Response) => r.status)).toEqual(Array(6).fill(201))
    expect(new Set(bodies.map((b: any) => b.data.commentId)).size).toBe(1)
    expect(bodies.filter((b: any) => !b.data.duplicate)).toHaveLength(1)
    expect(await prisma.ticketComment.count({ where: { ticketId: t.id } })).toBe(1)
  })
})

describe.skipIf(!hasDb)('推群前删掉本单的内部 id', () => {
  it('评论正文里的工单 id、关联告警 id、追问 id 不进群（按已知 id 精确删除）；评论全文照存', async () => {
    const t = await mkTicket()
    const a = await prisma.alert.create({
      data: {
        tenantId: T.a,
        ticketId: t.id,
        alertId: `OC-A-${SUFFIX}-${seq}`,
        externalAlertId: `OC-EXT-${SUFFIX}-${seq}`,
        title: 'a',
        fingerprint: `oc-fp-${SUFFIX}-${seq}`,
        severity: 'MEDIUM',
        sourcePlatform: 'SPLUNK',
        alertTime: new Date(),
      },
    })
    const f = await mkFollowup(t.id)
    const body = `工单 ${t.id} 关联告警 ${a.id}，追问 ${f.id} 已查：近 24 小时无异常登录。`
    const res = await post(`/tickets/${t.id}/comments`, K.comment, { body, followupId: f.id })
    expect(res.status).toBe(201)
    const [msg] = sends()
    // 正文里的内部 id 必须删掉。工单链接是唯一允许出现工单 id 的地方：
    // 详情路由按 id 打开，href 里带它才能点进去；告警 id、追问 id 任何地方都不许出现。
    const outsideLink = msg.text.split(`/tickets/${encodeURIComponent(t.id)}`).join('')
    expect(outsideLink).not.toContain(t.id)
    expect(msg.text).not.toContain(a.id)
    expect(msg.text).not.toContain(f.id)
    expect(msg.text).toContain('近 24 小时无异常登录')
    const { data } = await res.json()
    expect((await prisma.ticketComment.findUnique({ where: { id: data.commentId } })).content).toBe(body)
  })
})

describe.skipIf(!hasDb)('通报阶段出错不影响接口结果', () => {
  it('评论落库后查告警 id 失败：仍返回 201、照常推群；推群本身抛错也只记日志', async () => {
    const t = await mkTicket()
    // 不用 vi.spyOn：Prisma 的模型代理上 mockRestore 还原不干净，会连累后面的用例
    const alertDelegate = prisma.alert as { findMany: unknown }
    const original = alertDelegate.findMany
    let failed = 0
    alertDelegate.findMany = () => {
      failed++
      return Promise.reject(new Error('db down'))
    }
    try {
      const res = await post(`/tickets/${t.id}/comments`, K.comment, { body: '查告警失败也要落库' })
      expect(failed).toBe(1)
      expect(res.status).toBe(201)
      expect(sends()).toHaveLength(1)
      const { data } = await res.json()
      expect((await prisma.ticketComment.findUnique({ where: { id: data.commentId } })).content).toBe('查告警失败也要落库')
    } finally {
      alertDelegate.findMany = original
    }

    // 拼笔记 / 发群阶段同步抛错（模拟通报实现出 bug）
    const registry = await import('../../server/services/soc/registry')
    const notifier = registry.getChatNotifier()
    registry.setChatNotifier({
      postToTicketThread: () => {
        throw new Error('notifier bug')
      },
      closeTicketThread: async () => {},
    })
    try {
      const res = await post(`/tickets/${t.id}/comments`, K.comment, { body: '推群抛错也要返回 201' })
      expect(res.status).toBe(201)
    } finally {
      registry.setChatNotifier(notifier)
    }
  })
})

describe.skipIf(!hasDb)('追问回写（followupId）', () => {
  it('PENDING → DONE 并写入 commentId；回复到发起 /ask 的那条消息', async () => {
    const t = await mkTicket()
    const f = await mkFollowup(t.id)
    const res = await post(`/tickets/${t.id}/comments`, K.comment, { body: '近 24 小时无异常登录', followupId: f.id }, { 'idempotency-key': `f-${f.id}` })
    expect(res.status).toBe(201)
    const { data } = await res.json()
    expect(data).toEqual({ commentId: expect.any(String), followupId: f.id, duplicate: false })
    expect(await prisma.ticketFollowup.findUnique({ where: { id: f.id } })).toMatchObject({ status: 'DONE', commentId: data.commentId })
    const [msg] = sends()
    expect(msg.reply_parameters.message_id).toBe(Number(f.messageId))
    // 群里发清洗后的短笔记（HTML，末行工单号 + 链接），不带 [AI]；完整回答在评论里
    expect(msg.parse_mode).toBe('HTML')
    const lines = msg.text.split('\n')
    expect(lines.slice(0, 2)).toEqual([`追问回复 #${f.id.slice(-8)}`, '近 24 小时无异常登录'])
    expect(lines.at(-1).startsWith(t.ticketNumber)).toBe(true)
    expect(msg.text).not.toContain('[AI]')

    // 同一个幂等请求重放：duplicate
    const again = await post(`/tickets/${t.id}/comments`, K.comment, { body: '近 24 小时无异常登录', followupId: f.id }, { 'idempotency-key': `f-${f.id}` })
    expect(again.status).toBe(201)
    expect((await again.json()).data).toEqual({ commentId: data.commentId, followupId: f.id, duplicate: true })
    // 不是同一个请求：409
    const other = await post(`/tickets/${t.id}/comments`, K.comment, { body: '另一次', followupId: f.id })
    expect(other.status).toBe(409)
    expect((await other.json()).error.code).toBe('FOLLOWUP_NOT_PENDING')
    expect(await prisma.ticketComment.count({ where: { ticketId: t.id } })).toBe(1)
  })

  it('追问不属于该工单 / 别的租户：404，评论不落库', async () => {
    const t1 = await mkTicket()
    const t2 = await mkTicket()
    const f = await mkFollowup(t2.id)
    const res = await post(`/tickets/${t1.id}/comments`, K.comment, { body: 'x', followupId: f.id })
    expect(res.status).toBe(404)
    expect((await res.json()).error.code).toBe('FOLLOWUP_NOT_FOUND')
    // B 租户的 Key 拿 A 的追问 id：连工单都找不到
    expect((await post(`/tickets/${t2.id}/comments`, K.commentB, { body: 'x', followupId: f.id })).status).toBe(404)
    expect((await post(`/followups/${f.id}/fail`, K.commentB, { reason: 'x' })).status).toBe(404)
    expect(await prisma.ticketComment.count({ where: { ticketId: { in: [t1.id, t2.id] } } })).toBe(0)
    expect((await prisma.ticketFollowup.findUnique({ where: { id: f.id } })).status).toBe('PENDING')
  })

  it('并发写回同一个追问（不同请求）：只有一个成功，另一个 409 且评论回滚', async () => {
    const t = await mkTicket()
    const f = await mkFollowup(t.id)
    const all = await Promise.all([1, 2, 3].map((i) => post(`/tickets/${t.id}/comments`, K.comment, { body: `answer ${i}`, followupId: f.id })))
    expect(all.map((r: Response) => r.status).sort()).toEqual([201, 409, 409])
    expect(await prisma.ticketComment.count({ where: { ticketId: t.id } })).toBe(1)
  })
})

describe.skipIf(!hasDb)('追问报失败', () => {
  it('PENDING → FAILED，群里回复发问的那条；重放 duplicate 不再发；已 FAILED 的不能再写回', async () => {
    const t = await mkTicket()
    const f = await mkFollowup(t.id)
    const res = await post(`/followups/${f.id}/fail`, K.comment, { reason: 'Splunk 查询超时' })
    expect(res.status).toBe(200)
    expect((await res.json()).data).toEqual({ followupId: f.id, status: 'FAILED', duplicate: false })
    expect(await prisma.ticketFollowup.findUnique({ where: { id: f.id } })).toMatchObject({ status: 'FAILED', failReason: 'Splunk 查询超时' })
    const [msg] = sends()
    expect(msg.text.startsWith('追问未完成：Splunk 查询超时')).toBe(true)
    expect(msg.text).not.toMatch(/\bAI\b/)
    expect(msg.reply_parameters.message_id).toBe(Number(f.messageId))
    const [tl] = await prisma.ticketTimeline.findMany({ where: { ticketId: t.id, action: 'AI_FOLLOWUP_FAILED' } })
    expect(tl.metadata).toMatchObject({ followupId: f.id })

    const again = await post(`/followups/${f.id}/fail`, K.comment, { reason: 'Splunk 查询超时' })
    expect((await again.json()).data.duplicate).toBe(true)
    expect(sends()).toHaveLength(1)

    const write = await post(`/tickets/${t.id}/comments`, K.comment, { body: 'x', followupId: f.id })
    expect(write.status).toBe(409)
  })

  it('失败原因同样清洗：全被滤掉时群里写「处理失败」，库里照存原文', async () => {
    const t = await mkTicket()
    const f = await mkFollowup(t.id)
    const reason = '作为 AI 助手，我没有工具可以查询 Splunk。'
    expect((await post(`/followups/${f.id}/fail`, K.comment, { reason })).status).toBe(200)
    const [msg] = sends()
    expect(msg.text.startsWith('追问未完成：处理失败\n')).toBe(true)
    expect(await prisma.ticketFollowup.findUnique({ where: { id: f.id } })).toMatchObject({ failReason: reason })
  })

  it('已 DONE 的 409；不存在的 404；reason 超长 400', async () => {
    const t = await mkTicket()
    const f = await mkFollowup(t.id, T.a, 'DONE')
    const res = await post(`/followups/${f.id}/fail`, K.comment, { reason: 'x' })
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe('FOLLOWUP_NOT_PENDING')
    expect((await post(`/followups/nope/fail`, K.comment, { reason: 'x' })).status).toBe(404)
    const p = await mkFollowup(t.id)
    expect((await post(`/followups/${p.id}/fail`, K.comment, { reason: 'x'.repeat(501) })).status).toBe(400)
  })
})

describe.skipIf(!hasDb)('GET /followups', () => {
  it('字段、status 过滤、游标翻页不重不漏、租户隔离、已删除工单不返回', async () => {
    const t = await mkTicket()
    const del = await mkTicket({ deleted: true })
    await mkFollowup(del.id)
    const ids: string[] = []
    for (let i = 0; i < 5; i++) ids.push((await mkFollowup(t.id)).id)
    // 同一毫秒：翻页边界最容易出重 / 漏
    const SAME = new Date('2030-01-01T00:00:00.123Z')
    await prisma.$executeRaw`UPDATE "TicketFollowup" SET "updatedAt" = ${SAME} WHERE id = ANY(${ids})`
    await prisma.ticketFollowup.update({ where: { id: ids[0] }, data: { status: 'FAILED', failReason: 'r' } })
    await prisma.$executeRaw`UPDATE "TicketFollowup" SET "updatedAt" = ${SAME} WHERE id = ${ids[0]}`

    const seen: string[] = []
    let cursor: string | null = null
    for (let i = 0; i < 10; i++) {
      const qs = new URLSearchParams({ updated_since: '2030-01-01T00:00:00Z', limit: '2' })
      if (cursor) qs.set('cursor', cursor)
      const res = await get(`/followups?${qs}`, K.sync)
      expect(res.status).toBe(200)
      const { data } = await res.json()
      seen.push(...data.followups.map((f: any) => f.id))
      if (!data.hasMore) break
      cursor = data.nextCursor
    }
    expect([...seen].sort()).toEqual([...ids].sort())

    const res = await get('/followups?updated_since=2030-01-01T00:00:00Z&status=PENDING', K.sync)
    const { data } = await res.json()
    expect(data.followups.map((f: any) => f.id).sort()).toEqual(ids.slice(1).sort())
    expect(Object.keys(data.followups[0]).sort()).toEqual(
      ['id', 'ticketId', 'ticketNumber', 'question', 'requesterName', 'status', 'commentId', 'failReason', 'createdAt', 'updatedAt'].sort()
    )
    expect(data.followups[0]).toMatchObject({ ticketId: t.id, ticketNumber: t.ticketNumber, requesterName: '王主管' })

    // B 租户看不到 A 的追问
    const b = await (await get('/followups', K.syncB)).json()
    expect(b.data.followups).toEqual([])
  })

  it('参数校验：limit 超上限、坏游标、非法 status → 400', async () => {
    for (const q of ['limit=201', 'cursor=!!', 'status=DOING', 'updated_since=yesterday']) {
      expect((await get(`/followups?${q}`, K.sync)).status).toBe(400)
    }
  })
})
