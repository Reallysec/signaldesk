// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { purgeAuditLogs } from '../helpers/audit-log'

/**
 * GET /api/open/tickets（SIEM 增量回拉）。
 *
 * 分两层：
 *  1. 纯函数层（无需 DB）：游标编解码、告警的 sid / sids / eventIds 推导（含老告警按 legacySiemRefs 还原）、
 *     对外评论的署名规则。
 *  2. 真库集成层：作用域（要 tickets:sync，tickets:read 与旧 WebhookConfig.secret 都 403）、租户隔离、
 *     游标连续翻页不重不漏（含同一 updatedAt 的多张单）、updated_since、limit 上限、页级告警预算、
 *     include=notes 不含内部备注且署名按门户口径、告警（取最新的）/ 评论截断与总数、结案说明不外发、
 *     已删除工单以 deleted:true 返回（含真走一遍删除接口），以及对外评论 / 新 notable 刷新工单 updatedAt。
 *
 * 集成层需要可达的 Postgres（TEST_DATABASE_URL 或 DATABASE_URL），否则跳过，同 api-key.test.ts。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)
// services/open-tickets 一导入就带出 prisma 单例（构造时读连接串），必须在导入前落定
if (hasDb) process.env.DATABASE_URL = DB_URL

const {
  decodeCursor,
  encodeCursor,
  alertSiemIds,
  noteAuthorName,
  reporterOf,
  listTicketsSince,
  OPEN_TICKET_ALERTS_MAX,
  OPEN_TICKET_NOTES_MAX,
  OPEN_ALERT_REFS_MAX,
  OPEN_NOTE_CONTENT_MAX,
} = await import('../../server/services/open-tickets')
const { API_KEY_SCOPES, generateApiKey } = await import('../../server/services/api-key')

// ============================ 1. 纯函数层 ============================

describe('游标', () => {
  it('编解码往返一致，毫秒不丢', () => {
    const c = { t: new Date('2026-10-29T01:02:03.456Z'), id: 'cmabc123xyz' }
    const d = decodeCursor(encodeCursor(c))
    expect(d?.t.toISOString()).toBe(c.t.toISOString())
    expect(d?.id).toBe(c.id)
  })

  it('篡改 / 乱码游标解不开', () => {
    expect(decodeCursor('not base64 !!')).toBeNull()
    expect(decodeCursor(Buffer.from('abc.def').toString('base64url'))).toBeNull()
    expect(decodeCursor(Buffer.from("1.x' OR 1=1").toString('base64url'))).toBeNull()
    expect(decodeCursor('')).toBeNull()
  })
})

describe('alertSiemIds', () => {
  const at = new Date('2026-10-01T00:00:00Z')

  it('siemRefs 有内容：eventIds / sids 取全部去重，sid 取第一次触发的', () => {
    const r = alertSiemIds({
      sourcePlatform: 'SPLUNK',
      externalAlertId: 'scheduler__first-0123456789ab',
      siemRefs: [
        { sid: 'scheduler__first', eventId: 'E1@@notable@@a', at: at.toISOString() },
        { sid: 'scheduler__second', eventId: 'E2@@notable@@b', at: at.toISOString() },
        { sid: 'scheduler__second', eventId: 'E1@@notable@@a', at: at.toISOString() },
        { sid: 'scheduler__fourth', row: { host: 'h1' }, at: at.toISOString() },
      ],
      rawPayload: null,
      alertTime: at,
    })
    expect(r).toEqual({
      sid: 'scheduler__first',
      sids: ['scheduler__first', 'scheduler__second', 'scheduler__fourth'],
      // 去重后按最后一次出现的先后排：E1 在第 3 条又出现了一次，排到 E2 后面
      eventIds: ['E2@@notable@@b', 'E1@@notable@@a'],
      refsTruncated: false,
    })
  })

  it('引用超过上限：sids / eventIds 各只给最近的，标记 refsTruncated', () => {
    const n = OPEN_ALERT_REFS_MAX + 10
    const r = alertSiemIds({
      sourcePlatform: 'SPLUNK',
      externalAlertId: 'scheduler__s0-0123456789ab',
      siemRefs: Array.from({ length: n }, (_, i) => ({ sid: `scheduler__s${i}`, eventId: `E${i}@@notable@@x`, at: at.toISOString() })),
      rawPayload: null,
      alertTime: at,
    })
    expect(r.refsTruncated).toBe(true)
    expect(r.eventIds).toHaveLength(OPEN_ALERT_REFS_MAX)
    expect(r.eventIds[0]).toBe('E10@@notable@@x')
    expect(r.eventIds[OPEN_ALERT_REFS_MAX - 1]).toBe(`E${n - 1}@@notable@@x`)
    expect(r.sids).toHaveLength(OPEN_ALERT_REFS_MAX)
    // sid 仍是第一次触发的，不受截断影响
    expect(r.sid).toBe('scheduler__s0')
  })

  it('老告警 siemRefs 为空：从 rawPayload 还原 event_id', () => {
    const r = alertSiemIds({
      sourcePlatform: 'SPLUNK',
      externalAlertId: 'scheduler__old-0123456789ab',
      siemRefs: [],
      rawPayload: { sid: 'scheduler__latest', result: { event_id: 'E3@@notable@@c', orig_host: 'h' } },
      alertTime: at,
    })
    expect(r).toEqual({ sid: 'scheduler__old', sids: ['scheduler__latest'], eventIds: ['E3@@notable@@c'], refsTruncated: false })
  })

  it('externalAlertId 认不出 sid 时取引用里的 sid', () => {
    const r = alertSiemIds({
      sourcePlatform: 'SPLUNK',
      externalAlertId: 'SPL-1700000000000',
      siemRefs: [{ sid: 'rt_md_1', at: at.toISOString() }],
      rawPayload: null,
      alertTime: at,
    })
    expect(r).toEqual({ sid: 'rt_md_1', sids: ['rt_md_1'], eventIds: [], refsTruncated: false })
  })

  it('非 Splunk 告警不推 sid，即使 externalAlertId 长得像', () => {
    const r = alertSiemIds({
      sourcePlatform: 'ELASTICSEARCH',
      externalAlertId: 'watch-0123456789ab',
      siemRefs: [],
      rawPayload: null,
      alertTime: at,
    })
    expect(r).toEqual({ sid: null, sids: [], eventIds: [], refsTruncated: false })
  })
})

describe('noteAuthorName（与门户同一署名口径）', () => {
  it('服务台成员署「服务台」，报单人保留原名，没有作者的给 null', () => {
    expect(noteAuthorName({ authorId: 'u-analyst', authorName: '张三' }, 'u-reporter', '服务台')).toBe('服务台')
    expect(noteAuthorName({ authorId: 'u-reporter', authorName: 'Carol' }, 'u-reporter', '服务台')).toBe('Carol')
    expect(noteAuthorName({ authorId: null, authorName: '自动化规则「x」' }, 'u-reporter', '服务台')).toBeNull()
    // 没有报单人的单（告警建的）：有作者的一律是服务台
    expect(noteAuthorName({ authorId: 'u-analyst', authorName: '张三' }, null, 'Service desk')).toBe('Service desk')
  })

  it('reporterOf：只有报单人角色的建单人才算报单人（分析员自己建的单不算）', () => {
    expect(reporterOf({ createdById: 'u-r', createdBy: { role: 'CUSTOMER_USER' } })).toBe('u-r')
    expect(reporterOf({ createdById: 'u-a', createdBy: { role: 'L1_ANALYST' } })).toBeNull()
    expect(reporterOf({ createdById: null, createdBy: null })).toBeNull()
  })
})

// ============================ 2. 真库集成层 ============================

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let app: any
let ticketRoutes: any
let createTicketComment: any
let signJwt: any
let sessionCookieString: any

let tenantA = ''
let tenantB = ''
let keyA = ''
let keyB = ''
let keyIngestOnly = ''
let keyReadOnly = ''
let tenantC = ''
let keyC = ''
const ticketsC: string[] = []
const LEGACY_SECRET = 'legacy-ot-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
/** 租户 A 的全部工单（含已删除的那张），按 (updatedAt, id) 升序 */
let expectedA: string[] = []
let deletedA = ''
let ticketB = ''
let notesTicket = ''
let bigTicket = ''
let manyNotesTicket = ''
let staffA = ''
let reporterA = ''
let managerB = ''
const SAME_TS = new Date('2026-01-01T00:00:05.123Z')
const SUFFIX = Date.now().toString(36)

async function mkKey(tenantId: string, permissions: string[]): Promise<string> {
  const g = generateApiKey()
  await prisma.apiKey.create({
    data: { tenantId, name: 'ot-' + Math.random().toString(36).slice(2, 8), key: g.hash, keyPrefix: g.prefix, permissions },
  })
  return g.plaintext
}

async function mkUser(tenantId: string, role: string, name: string): Promise<string> {
  const tag = `${SUFFIX}-${Math.random().toString(36).slice(2, 8)}`
  const u = await prisma.user.create({
    data: { tenantId, username: `ot-${tag}`, email: `ot-${tag}@it.local`, password: 'x', name, role },
    select: { id: true },
  })
  return u.id
}

let seq = 0
async function mkTicket(tenantId: string, updatedAt: Date, extra: Record<string, unknown> = {}): Promise<string> {
  seq += 1
  const t = await prisma.ticket.create({
    data: {
      tenantId,
      ticketNumber: `OT-${SUFFIX}-${seq}`,
      title: `open-tickets ${seq}`,
      description: 'x',
      priority: 'P3',
      source: 'API',
      ...extra,
    },
    select: { id: true },
  })
  // @updatedAt 写入时总是取当前时间，测试要精确控制，直接改列
  await prisma.$executeRaw`UPDATE "Ticket" SET "updatedAt" = ${updatedAt} WHERE id = ${t.id}`
  return t.id
}

async function mkAlert(tenantId: string, ticketId: string | null, over: Record<string, unknown> = {}) {
  seq += 1
  return prisma.alert.create({
    data: {
      tenantId,
      ticketId,
      alertId: `OT-${SUFFIX}-${seq}`,
      externalAlertId: `OT-EXT-${SUFFIX}-${seq}`,
      title: 'a',
      fingerprint: `ot-fp-${SUFFIX}-${seq}`,
      severity: 'MEDIUM',
      sourcePlatform: 'OTHER',
      // 不占 Alert_active_fingerprint_key 也无所谓（指纹各不相同），用 RESOLVED 免得撞别的测试
      status: 'RESOLVED',
      alertTime: new Date('2026-01-01T00:00:00Z'),
      ...over,
    },
    select: { id: true },
  })
}

function get(path: string, key: string) {
  return app.request(path, { headers: { authorization: `Bearer ${key}` } })
}

async function pageAll(key: string, query: string, limit: number) {
  const seen: string[] = []
  let cursor: string | null = null
  for (let i = 0; i < 100; i++) {
    const qs = new URLSearchParams(query)
    qs.set('limit', String(limit))
    if (cursor) qs.set('cursor', cursor)
    const res = await get(`/tickets?${qs}`, key)
    expect(res.status).toBe(200)
    const { data } = await res.json()
    expect(data.tickets.length).toBeLessThanOrEqual(limit)
    seen.push(...data.tickets.map((t: any) => t.id))
    if (!data.hasMore) {
      expect(data.nextCursor).toBeNull()
      return seen
    }
    expect(data.nextCursor).toBeTruthy()
    cursor = data.nextCursor
  }
  throw new Error('翻页没有结束')
}

beforeAll(async () => {
  if (!hasDb) return
  ;({ prisma } = await import('../../server/lib/prisma'))
  const { openRoutes } = await import('../../server/routes/open')
  ;({ ticketRoutes } = await import('../../server/routes/tickets'))
  const { errorHandler } = await import('../../server/middleware/error-handler')
  ;({ createTicketComment } = await import('../../server/services/ticket-comment'))
  ;({ signJwt, sessionCookieString } = await import('../../server/lib/auth'))
  const { Hono } = await import('hono')
  // 套上全局 errorHandler：Zod 校验失败要看到的是 400，不是 Hono 默认的 500
  app = new Hono().route('/', openRoutes)
  app.onError(errorHandler)

  // A 的门户语言设成英文：对外评论的「服务台」署名要跟着它走
  tenantA = (
    await prisma.tenant.create({ data: { name: 'ot-A ' + SUFFIX, settings: { portalLanguage: 'en' } }, select: { id: true } })
  ).id
  tenantB = (await prisma.tenant.create({ data: { name: 'ot-B ' + SUFFIX }, select: { id: true } })).id
  keyA = await mkKey(tenantA, [API_KEY_SCOPES.TICKETS_SYNC, API_KEY_SCOPES.TICKETS_READ])
  keyB = await mkKey(tenantB, [API_KEY_SCOPES.TICKETS_SYNC])
  keyIngestOnly = await mkKey(tenantA, [API_KEY_SCOPES.ALERTS_INGEST])
  keyReadOnly = await mkKey(tenantA, [API_KEY_SCOPES.TICKETS_READ, API_KEY_SCOPES.TICKETS_WRITE])
  // 旧的 WebhookConfig.secret：隐式作用域 LEGACY_WEBHOOK_SCOPES，不含 tickets:sync
  const { hashWebhookSecret } = await import('../../server/middleware/api-key')
  await prisma.webhookConfig.create({
    data: {
      tenantId: tenantA,
      name: 'legacy-ot',
      secret: LEGACY_SECRET,
      secretHash: hashWebhookSecret(LEGACY_SECRET),
      eventTypes: ['ALERT_RECEIVED'],
      status: 'ACTIVE',
    },
  })
  staffA = await mkUser(tenantA, 'L1_ANALYST', 'Analyst Zhang')
  reporterA = await mkUser(tenantA, 'CUSTOMER_USER', 'Carol')
  managerB = await mkUser(tenantB, 'SOC_MANAGER', 'Manager B')

  // 5 张同一毫秒的单（翻页边界最容易出重 / 漏的地方），外加一张同一毫秒的已删除单，前后各有几张
  const ids: { id: string; at: Date }[] = []
  for (const ms of [1000, 2000, 3000]) {
    const at = new Date(Date.UTC(2026, 0, 1) + ms)
    ids.push({ id: await mkTicket(tenantA, at), at })
  }
  for (let i = 0; i < 5; i++) ids.push({ id: await mkTicket(tenantA, SAME_TS), at: SAME_TS })
  deletedA = await mkTicket(tenantA, SAME_TS, { isDeleted: true, deletedAt: new Date() })
  ids.push({ id: deletedA, at: SAME_TS })
  for (const ms of [9000, 10000, 11000]) {
    const at = new Date(Date.UTC(2026, 0, 1) + ms)
    // 10000：报单人建的单；11000：分析员自己建的单（他的对外回复不能被当成「报单人本人」）
    const createdById = ms === 10000 ? reporterA : ms === 11000 ? staffA : undefined
    ids.push({ id: await mkTicket(tenantA, at, createdById ? { createdById } : {}), at })
  }
  bigTicket = ids[0].id
  notesTicket = ids[ids.length - 2].id
  manyNotesTicket = ids[ids.length - 1].id
  ticketB = await mkTicket(tenantB, SAME_TS)

  expectedA = ids
    .sort((a, b) => a.at.getTime() - b.at.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((x) => x.id)

  // 告警：一条 Splunk（新格式 siemRefs）、一条 Splunk 老告警（siemRefs 为空）、一条别的来源
  await mkAlert(tenantA, notesTicket, {
    sourcePlatform: 'SPLUNK',
    externalAlertId: `scheduler__ot${SUFFIX}-0123456789ab`,
    siemRefs: [
      { sid: `scheduler__ot${SUFFIX}`, eventId: 'EV1@@notable@@x', at: '2026-01-01T00:00:00.000Z' },
      { sid: `scheduler__ot${SUFFIX}b`, eventId: 'EV2@@notable@@x', at: '2026-01-01T00:01:00.000Z' },
    ],
  })
  await mkAlert(tenantA, notesTicket, {
    sourcePlatform: 'SPLUNK',
    externalAlertId: `scheduler__old${SUFFIX}-abcdef012345`,
    siemRefs: [],
    rawPayload: { sid: `scheduler__new${SUFFIX}`, result: { event_id: 'EV3@@notable@@y', orig_host: 'h1' } },
  })
  await mkAlert(tenantA, notesTicket, { sourcePlatform: 'OTHER' })

  // 一张挂了超上限告警的单
  await prisma.alert.createMany({
    data: Array.from({ length: OPEN_TICKET_ALERTS_MAX + 1 }, (_, i) => ({
      tenantId: tenantA,
      ticketId: bigTicket,
      alertId: `OT-BIG-${SUFFIX}-${i}`,
      externalAlertId: `OT-BIG-EXT-${SUFFIX}-${i}`,
      title: 'big',
      fingerprint: `ot-big-${SUFFIX}-${i}`,
      severity: 'LOW',
      sourcePlatform: 'OTHER',
      status: 'RESOLVED',
      alertTime: new Date('2026-01-01T00:00:00Z'),
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
    })),
  })

  // 租户 C：11 张各挂 200 条告警的单，共 2200 条，超过页级告警预算（2000）
  tenantC = (await prisma.tenant.create({ data: { name: 'ot-C ' + SUFFIX }, select: { id: true } })).id
  keyC = await mkKey(tenantC, [API_KEY_SCOPES.TICKETS_SYNC])
  for (let k = 0; k < 11; k++) {
    const id = await mkTicket(tenantC, new Date(Date.UTC(2026, 0, 1) + k * 1000))
    ticketsC.push(id)
    await prisma.alert.createMany({
      data: Array.from({ length: OPEN_TICKET_ALERTS_MAX }, (_, i) => ({
        tenantId: tenantC,
        ticketId: id,
        alertId: `OT-C-${SUFFIX}-${k}-${i}`,
        externalAlertId: `OT-C-EXT-${SUFFIX}-${k}-${i}`,
        title: 'c',
        fingerprint: `ot-c-${SUFFIX}-${k}-${i}`,
        severity: 'LOW',
        sourcePlatform: 'OTHER',
        status: 'RESOLVED',
        alertTime: new Date('2026-01-01T00:00:00Z'),
      })),
    })
  }

  // 租户 C 第一张单再挂 10 条对外评论（页级预算要把评论也算进去），其中一条超长
  await prisma.ticketComment.createMany({
    data: Array.from({ length: 10 }, (_, i) => ({
      ticketId: ticketsC[0],
      content: i === 9 ? 'L'.repeat(OPEN_NOTE_CONTENT_MAX + 1000) : `c-note-${i}`,
      authorId: null,
      isInternal: false,
      createdAt: new Date(Date.UTC(2026, 0, 2, 0, 0, i)),
    })),
  })

  // 评论直接写表，不经 createTicketComment：不想让它刷新 updatedAt 打乱上面的顺序
  await prisma.ticketComment.createMany({
    data: [
      { ticketId: notesTicket, content: 'public-staff', authorId: staffA, authorName: 'Analyst Zhang', isInternal: false, createdAt: new Date('2026-01-02T00:00:00Z') },
      { ticketId: notesTicket, content: 'INTERNAL-SECRET', authorId: staffA, authorName: 'Analyst Zhang', isInternal: true, createdAt: new Date('2026-01-02T00:00:01Z') },
      { ticketId: notesTicket, content: 'public-reporter', authorId: reporterA, authorName: 'Carol', isInternal: false, createdAt: new Date('2026-01-02T00:00:02Z') },
      { ticketId: notesTicket, content: 'public-system', authorId: null, authorName: '自动化规则「x」', isInternal: false, createdAt: new Date('2026-01-02T00:00:03Z') },
      // 已删除单上的评论不该被带出去
      { ticketId: deletedA, content: 'DELETED-TICKET-NOTE', authorId: null, isInternal: false },
      ...Array.from({ length: OPEN_TICKET_NOTES_MAX + 1 }, (_, i) => ({
        ticketId: manyNotesTicket,
        content: `many-${i}`,
        authorId: staffA,
        isInternal: false,
        createdAt: new Date(Date.UTC(2026, 0, 3, 0, 0, i)),
      })),
    ],
  })
}, 120000)

afterAll(async () => {
  if (!hasDb || !prisma) return
  const ids = [tenantA, tenantB, tenantC].filter(Boolean)
  await prisma.webhookConfig.deleteMany({ where: { tenantId: { in: ids } } }).catch(() => {})
  // 删除接口 fire-and-forget 写审计日志：等它落库再清，AuditLog.userId 有外键
  await new Promise((r) => setTimeout(r, 300))
  await prisma.alert.deleteMany({ where: { tenantId: { in: ids } } }).catch(() => {})
  await prisma.ticket.deleteMany({ where: { tenantId: { in: ids } } }).catch(() => {})
  await purgeAuditLogs(prisma, { tenantId: { in: ids } }).catch(() => {})
  await prisma.user.deleteMany({ where: { tenantId: { in: ids } } }).catch(() => {})
  await prisma.apiKey.deleteMany({ where: { tenantId: { in: ids } } }).catch(() => {})
  await prisma.tenant.deleteMany({ where: { id: { in: ids } } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('GET /api/open/tickets（真库）', () => {
  it('要 tickets:sync：只有 alerts:ingest、只有 tickets:read / write、旧 WebhookConfig.secret 都 403', async () => {
    for (const key of [keyIngestOnly, keyReadOnly, LEGACY_SECRET]) {
      const res = await get('/tickets?include=notes', key)
      expect(res.status).toBe(403)
      expect(await res.text()).toContain('tickets:sync')
    }
    // 旧 secret 与只读 key 照旧能按 id 查单（不影响存量接入）
    expect((await get(`/tickets/${notesTicket}`, LEGACY_SECRET)).status).toBe(200)
    expect((await get(`/tickets/${notesTicket}`, keyReadOnly)).status).toBe(200)
    expect((await get('/tickets', keyA)).status).toBe(200)
  })

  it('无 key → 401', async () => {
    expect((await app.request('/tickets')).status).toBe(401)
  })

  it('不分页一次取完：只有本租户（含已删除），按 (updatedAt, id) 升序', async () => {
    const res = await get('/tickets?limit=200', keyA)
    expect(res.status).toBe(200)
    const { data } = await res.json()
    const ids = data.tickets.map((t: any) => t.id)
    expect(ids).toEqual(expectedA)
    expect(ids).not.toContain(ticketB)
    expect(data.hasMore).toBe(false)
    expect(data.nextCursor).toBeNull()
  })

  it('租户隔离：B 的 key 只看得到 B 的单', async () => {
    const { data } = await (await get('/tickets', keyB)).json()
    expect(data.tickets.map((t: any) => t.id)).toEqual([ticketB])
  })

  it.each([1, 2, 3, 4])('游标连续翻页（limit=%i）不重不漏，同一毫秒的多张单也排得开', async (limit) => {
    const seen = await pageAll(keyA, '', limit)
    expect(seen).toEqual(expectedA)
    expect(new Set(seen).size).toBe(seen.length)
  })

  it('cursor 与 updated_since 同时给时以 cursor 为准', async () => {
    const first = await (await get('/tickets?limit=4', keyA)).json()
    const qs = new URLSearchParams({ limit: '200', cursor: first.data.nextCursor, updated_since: '2030-01-01T00:00:00Z' })
    const { data } = await (await get(`/tickets?${qs}`, keyA)).json()
    expect(data.tickets.map((t: any) => t.id)).toEqual(expectedA.slice(4))
  })

  it('updated_since 过滤（含边界）', async () => {
    const qs = new URLSearchParams({ updated_since: SAME_TS.toISOString() })
    const { data } = await (await get(`/tickets?${qs}`, keyA)).json()
    // 前 3 张在 SAME_TS 之前
    expect(data.tickets.map((t: any) => t.id)).toEqual(expectedA.slice(3))

    const qs2 = new URLSearchParams({ updated_since: '2026-01-01T08:00:05.124+08:00' })
    const r2 = await (await get(`/tickets?${qs2}`, keyA)).json()
    // 带时区偏移的写法：比 SAME_TS 晚 1ms，同一毫秒的 6 张都不该出现
    expect(r2.data.tickets.map((t: any) => t.id)).toEqual(expectedA.slice(9))
  })

  it('limit 默认 100、最大 200，超出 / 非法参数 → 400', async () => {
    expect((await get('/tickets?limit=201', keyA)).status).toBe(400)
    expect((await get('/tickets?limit=0', keyA)).status).toBe(400)
    expect((await get('/tickets?updated_since=yesterday', keyA)).status).toBe(400)
    expect((await get('/tickets?cursor=garbage!!', keyA)).status).toBe(400)
    expect((await get('/tickets?include=comments', keyA)).status).toBe(400)
    expect((await get('/tickets?limit=200', keyA)).status).toBe(200)
  })

  it('已删除的单：deleted:true，只带 id / ticketNumber / updatedAt，不带告警与评论内容', async () => {
    const res = await get('/tickets?limit=200&include=notes', keyA)
    const text = await res.text()
    expect(text).not.toContain('DELETED-TICKET-NOTE')
    const t = JSON.parse(text).data.tickets.find((x: any) => x.id === deletedA)
    expect(t).toMatchObject({
      id: deletedA,
      ticketNumber: expect.stringMatching(/^OT-/),
      updatedAt: SAME_TS.toISOString(),
      deleted: true,
      title: null,
      status: null,
      alerts: [],
      alertCount: 0,
      notes: [],
    })
    const live = JSON.parse(text).data.tickets.find((x: any) => x.id === notesTicket)
    expect(live.deleted).toBe(false)
  })

  it('include=notes：只有对外评论，按时间正序，署名按门户口径（服务台 / 报单人原名 / 系统为 null）', async () => {
    const res = await get('/tickets?include=notes', keyA)
    const text = await res.text()
    expect(text).not.toContain('INTERNAL-SECRET')
    // 分析员的真名不能出现在对外接口里
    expect(text).not.toContain('Analyst Zhang')
    const t = JSON.parse(text).data.tickets.find((x: any) => x.id === notesTicket)
    expect(t.notes.map((n: any) => [n.content, n.authorName])).toEqual([
      ['public-staff', 'Service desk'],
      ['public-reporter', 'Carol'],
      ['public-system', null],
    ])
    expect(t.notesTruncated).toBe(false)
    expect(Object.keys(t.notes[0]).sort()).toEqual(['authorName', 'content', 'contentTruncated', 'createdAt', 'id'])
    expect(t.notes.every((n: any) => n.contentTruncated === false)).toBe(true)
  })

  it('分析员自己建的单，他发的对外评论也署「服务台」（建单人不是报单人角色）', async () => {
    const res = await get('/tickets?include=notes', keyA)
    const text = await res.text()
    const t = JSON.parse(text).data.tickets.find((x: any) => x.id === manyNotesTicket)
    expect(t.notes.length).toBeGreaterThan(0)
    expect(t.notes.every((n: any) => n.authorName === 'Service desk')).toBe(true)
    expect(text).not.toContain('Analyst Zhang')
  })

  it('对外评论超过每单上限：只给最近的，标记 notesTruncated', async () => {
    const { data } = await (await get('/tickets?include=notes', keyA)).json()
    const t = data.tickets.find((x: any) => x.id === manyNotesTicket)
    expect(t.notes).toHaveLength(OPEN_TICKET_NOTES_MAX)
    expect(t.notesTruncated).toBe(true)
    // 最早那条被截掉，其余按时间正序
    expect(t.notes[0].content).toBe('many-1')
    expect(t.notes[t.notes.length - 1].content).toBe(`many-${OPEN_TICKET_NOTES_MAX}`)
  })

  it('不带 include 时没有 notes / notesTruncated 字段', async () => {
    const { data } = await (await get('/tickets', keyA)).json()
    expect(data.tickets.every((t: any) => !('notes' in t) && !('notesTruncated' in t))).toBe(true)
  })

  it('告警的 sid / sids / eventIds 正确（含老告警还原），工单字段齐全，结案说明不外发', async () => {
    await prisma.ticket.update({
      where: { id: notesTicket },
      data: { status: 'RESOLVED', closureCode: 'FALSE_POSITIVE', closureNote: '误报：扫描器', resolvedAt: new Date('2026-01-03T00:00:00Z') },
    })
    const res = await get('/tickets?updated_since=2026-01-01T00:00:09Z', keyA)
    const text = await res.text()
    expect(text).not.toContain('误报：扫描器')
    const t = JSON.parse(text).data.tickets.find((x: any) => x.id === notesTicket)
    expect('resolution' in t).toBe(false)
    expect('closureNote' in t).toBe(false)
    expect(t).toMatchObject({
      status: 'RESOLVED',
      closureCode: 'FALSE_POSITIVE',
      resolvedAt: '2026-01-03T00:00:00.000Z',
      alertCount: 3,
      alertsTruncated: false,
    })
    const splunk = t.alerts.filter((a: any) => a.sourcePlatform === 'SPLUNK')
    expect(splunk.map((a: any) => [a.sid, a.sids, a.eventIds])).toEqual([
      [`scheduler__ot${SUFFIX}`, [`scheduler__ot${SUFFIX}`, `scheduler__ot${SUFFIX}b`], ['EV1@@notable@@x', 'EV2@@notable@@x']],
      [`scheduler__old${SUFFIX}`, [`scheduler__new${SUFFIX}`], ['EV3@@notable@@y']],
    ])
    const other = t.alerts.find((a: any) => a.sourcePlatform === 'OTHER')
    expect(other).toMatchObject({ sid: null, sids: [], eventIds: [], refsTruncated: false })
    expect(Object.keys(other).sort()).toEqual(['eventIds', 'externalAlertId', 'id', 'refsTruncated', 'sid', 'sids', 'sourcePlatform'])
  })

  it('告警超过每单上限：给最新的 200 条（按时间正序），alertCount 给总数，标记 alertsTruncated', async () => {
    const { data } = await (await get('/tickets?limit=200', keyA)).json()
    const t = data.tickets.find((x: any) => x.id === bigTicket)
    expect(t.alerts.length).toBe(OPEN_TICKET_ALERTS_MAX)
    expect(t.alertCount).toBe(OPEN_TICKET_ALERTS_MAX + 1)
    expect(t.alertsTruncated).toBe(true)
    // 最早那条（i=0）被截掉，最新那条在最后
    expect(t.alerts[0].externalAlertId).toBe(`OT-BIG-EXT-${SUFFIX}-1`)
    expect(t.alerts[t.alerts.length - 1].externalAlertId).toBe(`OT-BIG-EXT-${SUFFIX}-${OPEN_TICKET_ALERTS_MAX}`)
  })

  it('按最近活动取告警：最早建的那条后来又触发（去重计数写 lastOccurrence、追加新引用），它仍在返回里', async () => {
    const oldest = await prisma.alert.findFirst({
      where: { tenantId: tenantA, externalAlertId: `OT-BIG-EXT-${SUFFIX}-0` },
      select: { id: true },
    })
    // 模拟 mergeOccurrence：计数时写 lastOccurrence，appendSiemRef 追加这次触发的 notable
    await prisma.alert.update({
      where: { id: oldest.id },
      data: {
        sourcePlatform: 'SPLUNK',
        lastOccurrence: new Date(Date.UTC(2026, 0, 2)),
        occurrenceCount: { increment: 1 },
        siemRefs: [{ sid: 'scheduler__late', eventId: 'LATE@@notable@@x', at: '2026-01-02T00:00:00.000Z' }],
      },
    })
    const { data } = await (await get('/tickets?limit=200', keyA)).json()
    const t = data.tickets.find((x: any) => x.id === bigTicket)
    expect(t.alerts).toHaveLength(OPEN_TICKET_ALERTS_MAX)
    const late = t.alerts.find((a: any) => a.id === oldest.id)
    expect(late?.eventIds).toEqual(['LATE@@notable@@x'])
    // 让出位置的是没有后续活动、建得最早的那条（i=1）
    expect(t.alerts.some((a: any) => a.externalAlertId === `OT-BIG-EXT-${SUFFIX}-1`)).toBe(false)
  })

  it('GET /tickets/:id 补上 closureCode / resolvedAt，结案说明不外发', async () => {
    const { data } = await (await get(`/tickets/${notesTicket}`, keyA)).json()
    expect(data).toMatchObject({ closureCode: 'FALSE_POSITIVE', resolvedAt: '2026-01-03T00:00:00.000Z' })
    expect('closureNote' in data).toBe(false)
  })

  it('页级告警预算：累计超过 2000 条提前收页，nextCursor 指向下一张，翻完不重不漏', async () => {
    const first = await (await get('/tickets?limit=200', keyC)).json()
    // 每张 200 条：第 11 张会让累计到 2200，收在 10 张
    expect(first.data.tickets.map((t: any) => t.id)).toEqual(ticketsC.slice(0, 10))
    expect(first.data.hasMore).toBe(true)
    const second = await (await get(`/tickets?limit=200&cursor=${first.data.nextCursor}`, keyC)).json()
    expect(second.data.tickets.map((t: any) => t.id)).toEqual(ticketsC.slice(10))
    expect(second.data.hasMore).toBe(false)
    expect(second.data.nextCursor).toBeNull()
  })

  it('页级告警预算：单张就超预算时也至少给一张，翻页不会卡死', async () => {
    const r = await listTicketsSince(tenantC, { limit: 200, includeNotes: false, alertBudget: 50 })
    expect(r.tickets.map((t: any) => t.id)).toEqual([ticketsC[0]])
    expect(r.tickets[0].alerts).toHaveLength(OPEN_TICKET_ALERTS_MAX)
    expect(r.hasMore).toBe(true)
    const next = await listTicketsSince(tenantC, { limit: 200, includeNotes: false, alertBudget: 50, cursor: decodeCursor(r.nextCursor!)! })
    expect(next.tickets.map((t: any) => t.id)).toEqual([ticketsC[1]])
  })

  it('页级预算：include=notes 时对外评论也计入（告警数 + 评论数）', async () => {
    // 第一张 200 条告警 + 10 条评论 = 210，第二张 200：预算 400 不带评论能放两张，带评论只放一张
    const plain = await listTicketsSince(tenantC, { limit: 200, includeNotes: false, alertBudget: 400 })
    expect(plain.tickets.map((t: any) => t.id)).toEqual(ticketsC.slice(0, 2))
    const withNotes = await listTicketsSince(tenantC, { limit: 200, includeNotes: true, alertBudget: 400 })
    expect(withNotes.tickets.map((t: any) => t.id)).toEqual([ticketsC[0]])
    expect(withNotes.hasMore).toBe(true)
  })

  it('单条对外评论截到上限字符，标 contentTruncated', async () => {
    const r = await listTicketsSince(tenantC, { limit: 1, includeNotes: true })
    const notes = r.tickets[0].notes as any[]
    expect(notes).toHaveLength(10)
    const long = notes[notes.length - 1]
    expect(long.content).toHaveLength(OPEN_NOTE_CONTENT_MAX)
    expect(long.contentTruncated).toBe(true)
    expect(notes.slice(0, 9).every((n) => n.contentTruncated === false)).toBe(true)
    expect(r.tickets[0].notesTruncated).toBe(false)
  })
})

describe.skipIf(!hasDb)('工单 updatedAt 刷新（增量拉取的前提）', () => {
  it('对外评论刷新工单 updatedAt，下一轮增量能拉到新备注；内部评论不刷新', async () => {
    const id = await mkTicket(tenantB, new Date('2026-01-01T00:00:00Z'))

    await createTicketComment(tenantB, { ticketId: id, content: 'internal', authorName: 'x', isInternal: true })
    const afterInternal = await prisma.ticket.findUnique({ where: { id }, select: { updatedAt: true } })
    expect(afterInternal.updatedAt.toISOString()).toBe('2026-01-01T00:00:00.000Z')

    const before = Date.now()
    await createTicketComment(tenantB, { ticketId: id, content: 'public reply', authorName: 'x', isInternal: false })
    const afterPublic = await prisma.ticket.findUnique({ where: { id }, select: { updatedAt: true } })
    expect(afterPublic.updatedAt.getTime()).toBeGreaterThanOrEqual(before - 5)

    const qs = new URLSearchParams({ updated_since: new Date(before - 1000).toISOString(), include: 'notes' })
    const { data } = await (await get(`/tickets?${qs}`, keyB)).json()
    const t = data.tickets.find((x: any) => x.id === id)
    expect(t.notes.map((n: any) => n.content)).toEqual(['public reply'])
  })

  it('真走删除接口：软删刷新 updatedAt、告警解除指向，下一轮增量拉到 deleted:true + 工单号', async () => {
    const id = await mkTicket(tenantB, new Date('2026-01-01T00:00:00Z'))
    const { ticketNumber } = await prisma.ticket.findUnique({ where: { id }, select: { ticketNumber: true } })
    const alert = await mkAlert(tenantB, id, { sourcePlatform: 'SPLUNK', siemRefs: [{ eventId: 'DEL@@notable@@z', at: '2026-01-01T00:00:00.000Z' }] })

    const token = await signJwt({
      sub: managerB,
      tenantId: tenantB,
      email: 'm@it.local',
      name: 'Manager B',
      role: 'SOC_MANAGER',
      permissions: [],
    })
    const before = Date.now()
    const res = await ticketRoutes.request(`/${id}`, {
      method: 'DELETE',
      headers: { cookie: sessionCookieString(token).split(';')[0] },
    })
    expect(res.status).toBe(200)

    const row = await prisma.ticket.findUnique({ where: { id }, select: { isDeleted: true, updatedAt: true } })
    expect(row.isDeleted).toBe(true)
    expect(row.updatedAt.getTime()).toBeGreaterThanOrEqual(before - 5)
    const a = await prisma.alert.findUnique({ where: { id: alert.id }, select: { ticketId: true } })
    expect(a.ticketId).toBeNull()

    const qs = new URLSearchParams({ updated_since: new Date(before - 1000).toISOString() })
    const { data } = await (await get(`/tickets?${qs}`, keyB)).json()
    const t = data.tickets.find((x: any) => x.id === id)
    expect(t).toMatchObject({ id, ticketNumber, deleted: true, alerts: [], alertCount: 0 })
  })

})
