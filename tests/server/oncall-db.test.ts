// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'


/**
 * 值班排班 / 呼叫 / 交接班的真库集成。
 *
 *  - 呼叫幂等、同单合并（含并发撞部分唯一索引）、并发推进只投一次（seq 乐观锁）
 *  - 投递：确定性 jobId、补投、按人聚合摘要
 *  - 超时重呼 → 升层（企业版）/ 社区版跳过二线直达值班主管 → 无人确认
 *  - 红线：到值班主管一站 / 无人确认时条件改派；二线确认时从没响应的一线改派给确认人
 *  - 确认：被呼的人在 GROUP 范围外也能确认、看摘要；看不到工单的人确认不了、看不到标题
 *  - 工单处理中 / 关闭自动结束；值班人停用同层顺延 / 跳层
 *  - 升级策略 ON_CALL 解析与回落、值班主管排班优先与回落、主管表唯一与角色限制
 *  - 版本化：改配置默认下一交接时刻生效，立即生效会改当前值班
 *  - 交接单生成幂等、按查看人过滤、权限与状态流转
 *  - 路由权限：报单人 403、分析员不能改表、顶班限制；租户隔离
 *  - 巡检 worker（真 Redis，隔离 prefix）推进到点的呼叫
 *
 * 需要可达的 Postgres（TEST_DATABASE_URL 或 DATABASE_URL），worker 与节流用例另需 REDIS_URL。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)
const hasRedis = !!process.env.REDIS_URL

const h = vi.hoisted(() => ({
  user: null as null | { userId: string; name: string; role: string; tenantId: string; assignmentGroups?: string[] },
  queued: [] as Array<{ name: string; data: any; opts: any }>,
  audits: [] as any[],
  automations: [] as any[],
}))

vi.mock('../../server/lib/queue', () => {
  const fake = { add: vi.fn(async (name: string, data: any, opts: any) => (h.queued.push({ name, data, opts }), { id: 'job' })) }
  return {
    notificationQueue: fake,
    oncallQueue: fake,
    slaAttachQueue: fake,
    slaCheckQueue: fake,
    escalationCheckQueue: fake,
    aiTriageQueue: fake,
    automationQueue: fake,
  }
})
vi.mock('../../server/lib/event-bus', () => ({ eventBus: { emit: vi.fn(), on: vi.fn() } }))
vi.mock('../../server/services/audit', () => ({ writeAuditLog: vi.fn(async (e: any) => (h.audits.push(e), true)) }))
vi.mock('../../server/services/notification', () => ({ triggerNotification: vi.fn(async () => {}) }))
vi.mock('../../server/services/automation-events', () => ({
  enqueueAutomation: vi.fn(async (ctx: any) => void h.automations.push(ctx)),
  buildTicketFacts: (t: any) => ({ id: t.id, assigneeId: t.assigneeId }),
}))
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', h.user!.tenantId)
    c.set('user', { assignmentGroups: [], ...h.user, stUserId: h.user!.userId, homeTenantId: h.user!.tenantId, email: '', permissions: [] })
    await next()
  },
  // 照抄真实实现：角色门禁本身是被测对象
  requireRoles:
    (...roles: string[]) =>
    async (c: any, next: any) => {
      const { HTTPException } = await import('hono/http-exception')
      if (!roles.includes(c.get('user')?.role)) throw new HTTPException(403, { message: '权限不足' })
      await next()
    },
}))

let prisma: any
let app: any
let paging: typeof import('../../server/services/oncall/paging')
let handover: typeof import('../../server/services/oncall/handover')
let schedule: typeof import('../../server/services/oncall/schedule')
let runner: typeof import('../../server/services/escalation-runner')
const chat: Array<{ kind: 'thread' | 'channel'; text: string; buttons?: any }> = []

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
const T = { a: '', b: '' }
const U: Record<string, string> = {}
let S1 = '' // 一线 a1 / 二线 a2
let SDM = '' // 值班主管表：l3
let seq = 0

const SGT = 'Asia/Singapore'
const EARLY = '2026-01-01T00:00:00.000Z'
const layer = (id: string, level: number, participants: string[], handoffTime = '08:00') => ({
  id,
  name: level === 1 ? '一线' : `L${level}`,
  level,
  participants,
  rotation: { type: 'DAILY', startDate: '2026-01-01', handoffTime },
})
const versions = (layers: unknown[], effectiveFrom = EARLY) => [{ effectiveFrom, timezone: SGT, layers }]
const pagingCfg = { enabled: true, priorities: ['P1', 'P2'], ackTimeoutMinutes: 5, repeats: 1, channels: { inApp: true, email: true, telegram: true } }

async function mkUser(tenantId: string, key: string, role: string, extra: Record<string, unknown> = {}) {
  const u = await prisma.user.create({
    data: { tenantId, username: `${key}-${stamp}`, email: `${key}-${stamp}@oncall.test`, password: 'x', name: key, role, status: 'ACTIVE', ...extra },
    select: { id: true },
  })
  U[key] = u.id
  return u.id
}

async function mkTicket(over: Record<string, unknown> = {}) {
  return prisma.ticket.create({
    data: {
      tenantId: T.a,
      ticketNumber: `OC-${stamp}-${++seq}`,
      title: '支付网关异常登录',
      description: 'x',
      source: 'MANUAL',
      priority: 'P1',
      status: 'NEW',
      ...over,
    },
  })
}

async function mkSchedule(name: string, layers: unknown[], extra: Record<string, unknown> = {}) {
  return prisma.onCallSchedule.create({
    data: { tenantId: T.a, name, timezone: SGT, versions: versions(layers), paging: pagingCfg, createdAt: new Date(EARLY), ...extra },
  })
}

const as = (key: string, role: string, tenantId = T.a, assignmentGroups: string[] = []) => {
  h.user = { userId: U[key], name: key, role, tenantId, assignmentGroups }
}
const req = (method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })

const pageOf = (id: string) => prisma.onCallPage.findUnique({ where: { id } })
/** 把呼叫的下一步拨到「现在已到点」，返回推进时用的 now */
async function due(id: string): Promise<Date> {
  const p = await pageOf(id)
  return new Date(p.nextActionAt.getTime() + 1000)
}

/** 跑掉假队列里的投递与摘要任务（按 jobId 去重，同 BullMQ），返回各任务结果 */
async function flush(): Promise<string[]> {
  const out: string[] = []
  const seen = new Set<string>()
  for (let guard = 0; guard < 10 && h.queued.some((q) => q.name === 'deliver' || q.name === 'digest'); guard++) {
    const jobs = h.queued.filter((q) => q.name === 'deliver' || q.name === 'digest')
    h.queued = h.queued.filter((q) => !(q.name === 'deliver' || q.name === 'digest'))
    for (const j of jobs) {
      if (seen.has(j.opts.jobId)) continue
      seen.add(j.opts.jobId)
      out.push(j.name === 'deliver' ? await paging.deliverPage(j.data) : `DIGEST:${await paging.deliverDigest(j.data)}`)
    }
  }
  return out
}

/** 节流锁按人 60 秒：用例之间清掉，免得前一个用例的通知让后一个用例走摘要 */
async function clearThrottle() {
  if (!hasRedis) return
  const { getRedisConnection } = await import('../../server/lib/redis')
  const r = getRedisConnection()
  for (const tenantId of [T.a, T.b]) {
    const keys = await r.keys(`oncall:notify:${tenantId}:*`)
    if (keys.length) await r.del(...keys)
  }
}

const notesFor = (userId: string) => prisma.notification.count({ where: { tenantId: T.a, userId, entityType: 'ONCALL_PAGE' } })

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  paging = await import('../../server/services/oncall/paging')
  handover = await import('../../server/services/oncall/handover')
  schedule = await import('../../server/services/oncall/schedule')
  runner = await import('../../server/services/escalation-runner')
  const { setChatNotifier } = await import('../../server/services/soc/registry')
  setChatNotifier({
    async postToTicketThread(_t, _id, m) {
      chat.push({ kind: 'thread', text: m.text, buttons: m.buttons })
      return false // 没有话题：呼叫应退到值班群
    },
    async closeTicketThread() {},
    async postToChannels(_t, m) {
      chat.push({ kind: 'channel', text: m.text, buttons: m.buttons })
      return true
    },
  })

  const { oncallRoutes } = await import('../../server/routes/oncall')
  const { errorHandler } = await import('../../server/middleware/error-handler')
  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/', oncallRoutes)
  app.onError(errorHandler)

  T.a = (await prisma.tenant.create({ data: { name: 'oncall-a ' + stamp }, select: { id: true } })).id
  T.b = (await prisma.tenant.create({ data: { name: 'oncall-b ' + stamp }, select: { id: true } })).id
  await mkUser(T.a, 'mgr', 'SOC_MANAGER')
  await mkUser(T.a, 'a1', 'L1_ANALYST')
  await mkUser(T.a, 'a2', 'L2_ANALYST')
  await mkUser(T.a, 'a3', 'L1_ANALYST')
  await mkUser(T.a, 'l3', 'L3_EXPERT')
  await mkUser(T.a, 'reporter', 'CUSTOMER_USER')
  await mkUser(T.a, 'gone', 'L1_ANALYST', { status: 'INACTIVE', isActive: false })
  await mkUser(T.b, 'b1', 'L1_ANALYST')
  await prisma.notificationChannel.create({
    data: { tenantId: T.a, name: 'smtp', type: 'EMAIL', enabled: true, config: { host: 'smtp.test', port: 25, secure: false, username: '', password: '', fromAddress: 'soc@test' } },
  })
  S1 = (await mkSchedule('SOC 一线', [layer('l1', 1, [U.a1]), layer('l2', 2, [U.a2])])).id
  SDM = (await mkSchedule('值班主管', [layer('dm', 1, [U.l3])], { isDutyManager: true, handoverEnabled: false })).id
})

afterAll(async () => {
  if (!hasDb || !T.a) return
  await clearThrottle()
  for (const tenantId of [T.a, T.b]) {
    await prisma.onCallPage.deleteMany({ where: { tenantId } })
    await prisma.onCallHandover.deleteMany({ where: { tenantId } })
    await prisma.onCallOverride.deleteMany({ where: { tenantId } })
    await prisma.onCallSchedule.deleteMany({ where: { tenantId } })
    await prisma.notification.deleteMany({ where: { tenantId } })
    await prisma.ticketEscalation.deleteMany({ where: { tenantId } })
    await prisma.ticket.deleteMany({ where: { tenantId } })
    await prisma.slaRule.deleteMany({ where: { tenantId } })
    await prisma.notificationChannel.deleteMany({ where: { tenantId } })
    await prisma.user.deleteMany({ where: { tenantId } })
    await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  }
  await prisma.$disconnect()
})

beforeEach(async () => {
  chat.length = 0
  h.queued.length = 0
  h.audits.length = 0
  h.automations.length = 0
  if (hasDb) await clearThrottle()
})

describe.skipIf(!hasDb)('建呼叫与投递（真库）', () => {
  it('新工单只入队（jobId 按工单定死）；worker 里按优先级选表，值班主管表不参与；重放不重复建', async () => {
    const t = await mkTicket()
    await paging.enqueueNewTicketPaging(T.a, t.id)
    expect(h.queued.map((q) => [q.name, q.opts.jobId])).toEqual([['new-ticket', `new-${t.id}`]])
    h.queued.length = 0

    expect(await paging.pageForNewTicket(T.a, t.id)).toBe(1)
    expect(await paging.pageForNewTicket(T.a, t.id)).toBe(0)
    const pages = await prisma.onCallPage.findMany({ where: { tenantId: T.a, ticketId: t.id } })
    expect(pages).toHaveLength(1)
    expect(pages[0]).toMatchObject({ status: 'OPEN', stage: 0, attempt: 1, seq: 1, enqueuedSeq: 1, notifiedSeq: 0, targetUserId: U.a1, targetUserIds: [U.a1] })
    // 推进只入队投递，jobId = deliver-<pageId>-<seq>，不含冒号
    const jobs = h.queued.filter((q) => q.name === 'deliver')
    expect(jobs.map((j) => j.opts.jobId)).toEqual([`deliver-${pages[0].id}-1`])
    expect(await prisma.ticketTimeline.count({ where: { ticketId: t.id, action: 'ONCALL_PAGED' } })).toBe(1)
  })

  it('投递：单发三路（站内 / 邮件 / 值班群带确认按钮），标记 notifiedSeq；过时的任务跳过', async () => {
    const t = await mkTicket()
    const r = await paging.createPage({ tenantId: T.a, dedupeKey: `d:${t.id}`, source: 'MANUAL', scheduleId: S1, ticketId: t.id, title: '投递测试' })
    const before = await notesFor(U.a1)
    expect(await flush()).toEqual(['SENT'])
    expect(await notesFor(U.a1)).toBe(before + 1)
    expect((await pageOf(r!.id)).notifiedSeq).toBe(1)
    const email = h.queued.find((q) => q.name === 'email-oncall-page')
    expect(email?.data.email.to).toEqual([`a1-${stamp}@oncall.test`])
    expect(email?.opts.jobId).not.toContain(':')
    expect(chat.map((m) => m.kind)).toEqual(['thread', 'channel'])
    expect(chat[1].buttons[0][0].data).toBe(`oc:ack:${r!.id}`)
    // 同一步重放：已通知过，跳过
    expect(await paging.deliverPage({ tenantId: T.a, pageId: r!.id, seq: 1 })).toBe('STALE')
  })

  it.skipIf(!hasRedis)('告警风暴：同一个人一分钟内的后续呼叫合成一条摘要，「全部确认」一次停掉全部', async () => {
    // 摘要会捎上这个人名下所有没通知到的 OPEN 呼叫：先清掉前面用例留下的，数字才对得上
    await prisma.onCallPage.updateMany({ where: { tenantId: T.a, status: 'OPEN' }, data: { status: 'CANCELLED' } })
    const tickets = [await mkTicket(), await mkTicket(), await mkTicket()]
    const pageIds: string[] = []
    for (const t of tickets) {
      const r = await paging.createPage({ tenantId: T.a, dedupeKey: `storm:${t.id}`, source: 'MANUAL', scheduleId: S1, ticketId: t.id, title: `风暴 ${t.ticketNumber}` })
      pageIds.push(r!.id)
    }
    const before = await notesFor(U.a1)
    const results = await flush()
    // 第一条单发，后两条进同一个分钟桶的摘要（jobId 去重只跑一次）
    expect(results).toEqual(['SENT', 'DIGEST', 'DIGEST', 'DIGEST:2'])
    expect(await notesFor(U.a1)).toBe(before + 2)
    const digestMsg = chat.filter((m) => m.kind === 'channel').at(-1)!
    expect(digestMsg.text).toContain('有 2 个呼叫待你确认')
    expect(digestMsg.buttons[0][0].data).toBe('oc:mine')
    for (const id of pageIds) expect((await pageOf(id)).notifiedSeq).toBe(1)
    // 摘要比抢步晚发：确认窗口从实际发出时刻重新算（确认超时 5 分钟）
    const last = await pageOf(pageIds[2])
    expect(last.nextActionAt.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000)

    expect(await paging.ackMyPages(T.a, { userId: U.a1, name: 'a1' }, 'WEB')).toBe(3)
    for (const id of pageIds) expect((await pageOf(id)).status).toBe('ACKED')
  })

  it('同一张单只有一条 OPEN 呼叫：不同来源的第二次呼叫合并进来（含并发撞部分唯一索引）', async () => {
    const t = await mkTicket()
    const base = { tenantId: T.a, source: 'MANUAL' as const, scheduleId: S1, ticketId: t.id, title: 'x' }
    const rs = await Promise.all([1, 2, 3].map((i) => paging.createPage({ ...base, dedupeKey: `m${i}:${t.id}` })))
    expect(rs.filter((r) => r?.created)).toHaveLength(1)
    expect(new Set(rs.map((r) => r?.id)).size).toBe(1)
    expect(await prisma.onCallPage.count({ where: { tenantId: T.a, ticketId: t.id } })).toBe(1)
    // 顺序再来一个新来源：合并进同一条，history 记一笔（并发时这一笔是尽力而为，撞上推进就不记）
    expect(await paging.createPage({ ...base, dedupeKey: 'm9:' + t.id, source: 'ESCALATION_POLICY' })).toMatchObject({ id: rs[0]!.id, created: false, merged: true })
    expect((await pageOf(rs[0]!.id)).history.some((x: any) => x.event === 'MERGED' && x.note === 'ESCALATION_POLICY')).toBe(true)
    // 同一个 dedupeKey 再来：认出是同一条
    expect(await paging.createPage({ ...base, dedupeKey: 'm1:' + t.id })).toMatchObject({ id: rs[0]!.id, created: false })
  })

  it('同一步并发推进只有一个实例抢到、只入队一次投递', async () => {
    const t = await mkTicket()
    const r = await paging.createPage({ tenantId: T.a, dedupeKey: `race:${t.id}`, source: 'MANUAL', scheduleId: S1, ticketId: t.id, title: 'race' })
    h.queued.length = 0
    const now = await due(r!.id)
    const outs = await Promise.all([paging.advancePage(r!.id, now), paging.advancePage(r!.id, now), paging.advancePage(r!.id, now)])
    expect(outs.filter((o) => o === 'NOTIFIED')).toHaveLength(1)
    expect(h.queued.filter((q) => q.name === 'deliver').map((q) => q.opts.jobId)).toEqual([`deliver-${r!.id}-2`])
  })

  it('到期容差：巡检比 nextActionAt 早不到 2 秒也算到点（不多等一轮），早 2 秒以上不推进', async () => {
    const t = await mkTicket()
    const r = await paging.createPage({ tenantId: T.a, dedupeKey: `grace:${t.id}`, source: 'MANUAL', scheduleId: S1, ticketId: t.id, title: 'grace' })
    const at = new Date(Date.now() + 10 * 60_000)
    await prisma.onCallPage.update({ where: { id: r!.id }, data: { nextActionAt: at } })
    expect(await paging.advancePage(r!.id, new Date(at.getTime() - paging.DUE_GRACE_MS - 500))).toBe('NOT_DUE')
    // tick 的扫描条件同一口径：早 1.5 秒的这一轮就能捞到并推进
    const s = await paging.runDuePages(new Date(at.getTime() - 1500))
    expect(s.checked).toBeGreaterThanOrEqual(1)
    expect(await pageOf(r!.id)).toMatchObject({ attempt: 2 })
  })

  it('补投：抢步后没来得及入队（enqueuedSeq < seq）的，tick 用同一个 jobId 补投', async () => {
    const t = await mkTicket()
    const r = await paging.createPage({ tenantId: T.a, dedupeKey: `re:${t.id}`, source: 'MANUAL', scheduleId: S1, ticketId: t.id, title: 're' })
    await prisma.$executeRawUnsafe(`UPDATE "OnCallPage" SET "enqueuedSeq" = 0, "updatedAt" = NOW() - INTERVAL '5 minutes' WHERE "id" = $1`, r!.id)
    h.queued.length = 0
    const s = await paging.runDuePages(new Date())
    expect(s.redelivered).toBeGreaterThanOrEqual(1)
    expect(h.queued.some((q) => q.name === 'deliver' && q.opts.jobId === `deliver-${r!.id}-1`)).toBe(true)
    expect((await pageOf(r!.id)).enqueuedSeq).toBe(1)
  })
})

describe.skipIf(!hasDb)('推进、红线兜底与结束（真库）', () => {
  it('企业版：一线重呼 → 二线 → 值班主管（无人负责的单改派给主管）→ 无人确认', async () => {
    const t = await mkTicket()
    const r = await paging.createPage({ tenantId: T.a, dedupeKey: `ladder:${t.id}`, source: 'MANUAL', scheduleId: S1, ticketId: t.id, title: 'ladder' })
    const id = r!.id
    const steps: Array<[number, number, string]> = []
    for (let i = 0; i < 4; i++) {
      expect(await paging.advancePage(id, await due(id))).toBe('NOTIFIED')
      const p = await pageOf(id)
      steps.push([p.stage, p.attempt, p.targetUserId])
    }
    expect(steps).toEqual([
      [0, 2, U.a1],
      [1, 1, U.a2],
      [1, 2, U.a2],
      [paging.MANAGER_STAGE, 1, U.l3],
    ])
    expect((await pageOf(id)).targetUserIds.sort()).toEqual([U.a1, U.a2, U.l3].sort())
    // 到主管这一站：工单没人负责 → 条件改派给值班主管
    expect((await prisma.ticket.findUnique({ where: { id: t.id } })).assigneeId).toBe(U.l3)
    // 转派时间线走统一口径（ownership-change.ts）：「负责人 未指派 → l3」+ 六个字段的 metadata
    const assigned = await prisma.ticketTimeline.findFirst({ where: { ticketId: t.id, action: 'ASSIGNED' } })
    expect(assigned.description).toContain('负责人 未指派 → l3')
    expect(assigned.metadata).toMatchObject({ fromAssigneeId: null, toAssigneeId: U.l3, toAssigneeName: 'l3', via: 'ONCALL' })
    // 与人工指派同一条链路：新负责人收分配通知、报自动化事件
    const { triggerNotification } = await import('../../server/services/notification')
    expect(vi.mocked(triggerNotification)).toHaveBeenCalledWith('TICKET_ASSIGNED', expect.objectContaining({ id: t.id, assigneeId: U.l3 }))
    expect(h.automations).toContainEqual(expect.objectContaining({ trigger: 'TICKET_UPDATED', entityId: t.id, facts: expect.objectContaining({ assigneeId: U.l3 }) }))

    expect(await paging.advancePage(id, await due(id))).toBe('EXHAUSTED')
    expect(await pageOf(id)).toMatchObject({ status: 'EXHAUSTED', nextActionAt: null })
    expect(await prisma.ticketTimeline.count({ where: { ticketId: t.id, action: 'ONCALL_EXHAUSTED' } })).toBe(1)
    expect(h.audits.map((a) => a.type)).toContain('ONCALL_PAGE_EXHAUSTED')
    expect(await paging.advancePage(id, new Date(Date.now() + 86_400_000))).toBe('NOT_DUE')
  })

  it('红线：ON_CALL 把单交给一线、一线始终不确认 → 到主管一站时从一线改派给主管；期间人工改派过就不动', async () => {
    const t = await mkTicket({ assigneeId: U.a1 })
    const r = await paging.createPage({ tenantId: T.a, dedupeKey: `own:${t.id}`, source: 'ESCALATION_POLICY', scheduleId: S1, ticketId: t.id, title: 'own' })
    for (let i = 0; i < 4; i++) await paging.advancePage(r!.id, await due(r!.id))
    expect((await pageOf(r!.id)).stage).toBe(paging.MANAGER_STAGE)
    expect((await prisma.ticket.findUnique({ where: { id: t.id } })).assigneeId).toBe(U.l3)

    // 人工改派给了不在呼叫里的人：主管那一站 / 无人确认都不覆盖
    const t2 = await mkTicket({ assigneeId: U.a1 })
    const r2 = await paging.createPage({ tenantId: T.a, dedupeKey: `own2:${t2.id}`, source: 'MANUAL', scheduleId: S1, ticketId: t2.id, title: 'own2' })
    await prisma.ticket.update({ where: { id: t2.id }, data: { assigneeId: U.mgr } })
    for (let i = 0; i < 5; i++) await paging.advancePage(r2!.id, await due(r2!.id))
    expect((await pageOf(r2!.id)).status).toBe('EXHAUSTED')
    expect((await prisma.ticket.findUnique({ where: { id: t2.id } })).assigneeId).toBe(U.mgr)
  })

  it('值班人停用：同层顺延到下一位在职参与者；整层都不在职才跳层', async () => {
    const s = await mkSchedule('停用测试', [layer('x1', 1, [U.gone, U.a3]), layer('x2', 2, [U.a2])], { paging: { repeats: 0 } })
    // 2026-01-01 起每天一班：今天轮到谁取决于日期，两个人都排在同一层，停用的那个一定被跳过
    const t = await mkTicket()
    const r = await paging.createPage({ tenantId: T.a, dedupeKey: `gone:${t.id}`, source: 'MANUAL', scheduleId: s.id, ticketId: t.id, title: 'gone' })
    const p = await pageOf(r!.id)
    expect([p.stage, p.targetUserId]).toEqual([0, U.a3])

    const s2 = await mkSchedule('整层停用', [layer('y1', 1, [U.gone]), layer('y2', 2, [U.a2])], { paging: { repeats: 0 } })
    const t2 = await mkTicket()
    const r2 = await paging.createPage({ tenantId: T.a, dedupeKey: `gone2:${t2.id}`, source: 'MANUAL', scheduleId: s2.id, ticketId: t2.id, title: 'gone2' })
    const p2 = await pageOf(r2!.id)
    expect([p2.stage, p2.targetUserId]).toEqual([1, U.a2])
    expect(p2.history[0]).toMatchObject({ event: 'SKIPPED_NO_ONCALL', userId: U.gone })
    await prisma.onCallSchedule.updateMany({ where: { id: { in: [s.id, s2.id] } }, data: { isDeleted: true, isActive: false } })
  })

  it('工单关闭 → RESOLVED；新工单呼叫的单进入处理中 → 呼叫结束（HANDLED，不计 MTTA），不等确认超时', async () => {
    const t = await mkTicket()
    const r = await paging.createPage({ tenantId: T.a, dedupeKey: `closed:${t.id}`, source: 'MANUAL', scheduleId: S1, ticketId: t.id, title: 'closed' })
    const t2 = await mkTicket({ assigneeId: U.a1 })
    const r2 = await paging.createPage({ tenantId: T.a, dedupeKey: `handled:${t2.id}`, source: 'NEW_TICKET', scheduleId: S1, ticketId: t2.id, title: 'handled' })
    await prisma.ticket.update({ where: { id: t.id }, data: { status: 'RESOLVED' } })
    await prisma.ticket.update({ where: { id: t2.id }, data: { status: 'IN_PROGRESS' } })
    const s = await paging.runDuePages(new Date())
    expect(s.settled).toBeGreaterThanOrEqual(2)
    expect((await pageOf(r!.id)).status).toBe('RESOLVED')
    expect(await pageOf(r2!.id)).toMatchObject({ status: 'ACKED', ackVia: 'HANDLED', ackedById: U.a1, mttaSeconds: null })
  })
})

describe.skipIf(!hasDb)('二轮评审 M1：升级策略呼叫碰上处理中的单', () => {
  it('IN_PROGRESS 的单触发 ON_CALL 升级：值班人照样被呼到、要显式确认，不会被当成 HANDLED 直接结束', async () => {
    const rule = await prisma.slaRule.create({
      data: {
        tenantId: T.a, name: 'm1-rule', ticketPriority: 'P1',
        businessHours: { mode: '24x7', workDays: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00', timezone: 'UTC', holidays: [] },
        businessHoursConfig: {}, nonBusinessHoursConfig: {}, escalations: [],
      },
    })
    const policy = await import('../../server/services/escalation-policy')
    const step = policy.parsePolicySteps([{ id: 'm1', trigger: 'UNRESOLVED', afterMinutes: 60, reassign: { type: 'ON_CALL' } }])[0]
    // 处理中但拖太久：负责人是旁人（mgr），升级把它交给一线值班人 a1
    const t = await mkTicket({ status: 'IN_PROGRESS', assigneeId: U.mgr, slaRuleId: rule.id, createdAt: new Date(Date.now() - 5 * 3600_000) })
    const fired = await runner.fireStep({ ...t }, rule.id, step)
    expect(fired.fired).toBe(true)
    const page = await prisma.onCallPage.findFirst({ where: { tenantId: T.a, ticketId: t.id } })
    expect(page).toMatchObject({ status: 'OPEN', source: 'ESCALATION_POLICY', targetUserId: U.a1, attempt: 1 })
    expect(await flush()).toEqual(['SENT'])
    await paging.runDuePages(new Date())
    expect((await pageOf(page.id)).status).toBe('OPEN')
    // 到点照常重呼，直到有人显式确认
    expect(await paging.advancePage(page.id, await due(page.id))).toBe('NOTIFIED')
    expect(await paging.ackPage(T.a, page.id, { userId: U.a1, name: 'a1' }, 'WEB')).toMatchObject({ ok: true })
    expect(await pageOf(page.id)).toMatchObject({ status: 'ACKED', ackVia: 'WEB', ackedById: U.a1 })
  })
})

describe.skipIf(!hasDb)('确认与可见范围（真库）', () => {
  it('别的租户、报单人确认不了；确认停止推进、记 MTTA、补负责人', async () => {
    const t = await mkTicket()
    const r = await paging.createPage({ tenantId: T.a, dedupeKey: `ack:${t.id}`, source: 'MANUAL', scheduleId: S1, ticketId: t.id, title: 'ack' })
    expect(await paging.ackPage(T.a, r!.id, { userId: U.b1, name: 'b1' }, 'WEB')).toMatchObject({ ok: false, code: 'FORBIDDEN' })
    expect(await paging.ackPage(T.b, r!.id, { userId: U.b1, name: 'b1' }, 'WEB')).toMatchObject({ ok: false, code: 'NOT_FOUND' })
    expect(await paging.ackPage(T.a, r!.id, { userId: U.reporter, name: 'reporter' }, 'WEB')).toMatchObject({ ok: false, code: 'FORBIDDEN' })

    const created = (await pageOf(r!.id)).createdAt as Date
    const res = await paging.ackPage(T.a, r!.id, { userId: U.a2, name: 'a2' }, 'WEB', new Date(created.getTime() + 95_000))
    expect(res).toMatchObject({ ok: true, mttaSeconds: 95, assigned: true })
    expect(await pageOf(r!.id)).toMatchObject({ status: 'ACKED', ackedById: U.a2, ackVia: 'WEB', mttaSeconds: 95, nextActionAt: null })
    expect((await prisma.ticket.findUnique({ where: { id: t.id } })).assigneeId).toBe(U.a2)
    expect(await prisma.ticketTimeline.count({ where: { ticketId: t.id, action: 'ONCALL_ACKED' } })).toBe(1)
    const audit = h.audits.find((a) => a.type === 'ONCALL_PAGE_ACK')
    expect(audit.metadata).toMatchObject({ ackVia: 'WEB', mttaSeconds: 95 })

    expect(await paging.ackPage(T.a, r!.id, { userId: U.a1, name: 'a1' }, 'WEB')).toMatchObject({ ok: false, code: 'ALREADY_ACKED', ackedByName: 'a2' })
    expect(await paging.advancePage(r!.id, new Date(Date.now() + 86_400_000))).toBe('NOT_DUE')
  })

  it('二线确认、负责人是没响应的一线 → 改派给确认人；负责人是旁人 → 不动', async () => {
    const t = await mkTicket({ assigneeId: U.a1 })
    const r = await paging.createPage({ tenantId: T.a, dedupeKey: `l2ack:${t.id}`, source: 'ESCALATION_POLICY', scheduleId: S1, ticketId: t.id, title: 'l2ack' })
    await paging.advancePage(r!.id, await due(r!.id)) // 一线第 2 次
    await paging.advancePage(r!.id, await due(r!.id)) // 二线
    expect(await paging.ackPage(T.a, r!.id, { userId: U.a2, name: 'a2' }, 'WEB')).toMatchObject({ ok: true, assigned: true })
    expect((await prisma.ticket.findUnique({ where: { id: t.id } })).assigneeId).toBe(U.a2)

    const t2 = await mkTicket({ assigneeId: U.mgr })
    const r2 = await paging.createPage({ tenantId: T.a, dedupeKey: `l2ack2:${t2.id}`, source: 'MANUAL', scheduleId: S1, ticketId: t2.id, title: 'l2ack2' })
    expect(await paging.ackPage(T.a, r2!.id, { userId: U.a1, name: 'a1' }, 'TELEGRAM')).toMatchObject({ ok: true, assigned: false })
    expect((await prisma.ticket.findUnique({ where: { id: t2.id } })).assigneeId).toBe(U.mgr)
  })

  it('GROUP 可见范围：被呼的人不在负责组里也能确认、能看摘要；没被呼也看不到的人确认不了、标题被隐去', async () => {
    await prisma.tenant.update({ where: { id: T.a }, data: { ticketVisibility: 'GROUP' } })
    try {
      const t = await mkTicket({ assignmentGroup: 'grp-secret', title: '机密单' })
      const r = await paging.createPage({ tenantId: T.a, dedupeKey: `grp:${t.id}`, source: 'MANUAL', scheduleId: S1, ticketId: t.id, title: `${t.ticketNumber} 机密单` })
      // a1 被呼了（一线），a3 没被呼、不在组里
      as('a3', 'L1_ANALYST')
      const list = (await (await req('GET', '/pages?status=ALL')).json()).data
      const hidden = list.find((p: any) => p.id === r!.id)
      expect(hidden).toMatchObject({ title: null, visible: false, mine: false })
      expect((await req('GET', `/pages/${r!.id}`)).status).toBe(403)
      expect((await req('POST', `/pages/${r!.id}/ack`)).status).toBe(403)

      as('a1', 'L1_ANALYST')
      const mine = (await (await req('GET', '/pages?status=ALL')).json()).data.find((p: any) => p.id === r!.id)
      expect(mine).toMatchObject({ visible: true, mine: true })
      expect(mine.title).toContain('机密单')
      const detail = (await (await req('GET', `/pages/${r!.id}`)).json()).data
      expect(detail.ticket).toMatchObject({ id: t.id, title: '机密单' })
      expect((await (await req('POST', `/pages/${r!.id}/ack`)).json()).data).toMatchObject({ ok: true })
    } finally {
      await prisma.tenant.update({ where: { id: T.a }, data: { ticketVisibility: 'TENANT' } })
    }
  })

  it('Telegram：按钮确认走同一路径；别的租户的群点不动', async () => {
    const t = await mkTicket()
    const r = await paging.createPage({ tenantId: T.a, dedupeKey: `tg:${t.id}`, source: 'MANUAL', scheduleId: S1, ticketId: t.id, title: 'tg' })
    expect((await paging.ackPageFromChat(T.b, r!.id, { userId: U.b1, name: 'b1' })).ok).toBe(false)
    expect((await paging.ackPageFromChat(T.a, r!.id, { userId: U.l3, name: 'l3' })).ok).toBe(true)
    expect((await pageOf(r!.id)).ackVia).toBe('TELEGRAM')
    expect((await paging.ackPageFromChat(T.a, r!.id, { userId: U.a2, name: 'a2' })).message).toContain('l3')
  })

  it('MTTA 统计只算人工确认', async () => {
    const s = await paging.pageStats(T.a, new Date(Date.now() - 3600_000))
    expect(s.acked).toBeGreaterThanOrEqual(2)
    expect(s.mttaMedianSeconds).not.toBeNull()
  })
})

describe.skipIf(!hasDb)('排班解析、版本化与升级策略（真库）', () => {
  it('值班主管：排班优先；主管表停用后回落到原逻辑（SOC_MANAGER）', async () => {
    expect((await schedule.dutyManagerFor(T.a, new Date()))?.id).toBe(U.l3)
    await prisma.onCallSchedule.update({ where: { id: SDM }, data: { isActive: false } })
    try {
      expect((await schedule.dutyManagerFor(T.a, new Date()))?.id).toBe(U.mgr)
    } finally {
      await prisma.onCallSchedule.update({ where: { id: SDM }, data: { isActive: true } })
    }
  })

  it('每租户只能一张启用中的值班主管表（部分唯一索引）；主管表不能排 L1 / L2', async () => {
    as('mgr', 'SOC_MANAGER')
    const dup = await req('POST', '/schedules', { name: '第二张主管表', timezone: SGT, isDutyManager: true, layers: [layer('d2', 1, [U.l3])] })
    expect(dup.status).toBe(409)
    await prisma.onCallSchedule.update({ where: { id: SDM }, data: { isActive: false } })
    try {
      const l1 = await req('POST', '/schedules', { name: '主管表排 L1', timezone: SGT, isDutyManager: true, layers: [layer('d3', 1, [U.a1])] })
      expect(l1.status).toBe(400)
    } finally {
      await prisma.onCallSchedule.update({ where: { id: SDM }, data: { isActive: true } })
    }
  })

  it('ON_CALL：逐层找在职的值班人；指定的表不可用 / 属于别的租户时按值班主管兜底', async () => {
    const lk = runner.dbOwnerLookups(T.a, new Date())
    const cur = { assigneeId: null, assignmentGroup: null }
    expect(await runner.resolveOwnership({ type: 'ON_CALL' }, cur, lk)).toMatchObject({ assigneeId: U.a1, fallbackReason: null, onCallScheduleId: S1 })
    const s = await mkSchedule('一线全停用', [layer('z1', 1, [U.gone]), layer('z2', 2, [U.a2])])
    expect(await runner.resolveOwnership({ type: 'ON_CALL', scheduleId: s.id }, cur, lk)).toMatchObject({ assigneeId: U.a2, onCallScheduleId: s.id })
    await prisma.onCallSchedule.update({ where: { id: s.id }, data: { isDeleted: true, isActive: false } })
    expect(await runner.resolveOwnership({ type: 'ON_CALL', scheduleId: SDM }, cur, lk)).toMatchObject({ assigneeId: U.l3, fallbackReason: 'ON_CALL_NOT_AVAILABLE' })
    const lkB = runner.dbOwnerLookups(T.b, new Date())
    expect(await runner.resolveOwnership({ type: 'ON_CALL', scheduleId: S1 }, cur, lkB)).toMatchObject({ fallbackReason: 'NO_SUPERVISOR' })
  })

  it('升级策略 ON_CALL 触发后发起呼叫（esc:<升级记录>）；同单已有呼叫则合并', async () => {
    const rule = await prisma.slaRule.create({
      data: {
        tenantId: T.a, name: 'oc-rule', ticketPriority: 'P1',
        businessHours: { mode: '24x7', workDays: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00', timezone: 'UTC', holidays: [] },
        businessHoursConfig: {}, nonBusinessHoursConfig: {}, escalations: [],
      },
    })
    const policy = await import('../../server/services/escalation-policy')
    const step = policy.parsePolicySteps([{ id: 'oc', trigger: 'UNASSIGNED', afterMinutes: 30, reassign: { type: 'ON_CALL' } }])[0]
    const t = await mkTicket({ slaRuleId: rule.id, createdAt: new Date(Date.now() - 3 * 3600_000) })
    const r = await runner.fireStep({ ...t }, rule.id, step)
    expect(r.fired).toBe(true)
    expect((await prisma.ticket.findUnique({ where: { id: t.id } })).assigneeId).toBe(U.a1)
    const pages = await prisma.onCallPage.findMany({ where: { tenantId: T.a, ticketId: t.id } })
    expect(pages).toHaveLength(1)
    expect(pages[0]).toMatchObject({ source: 'ESCALATION_POLICY', dedupeKey: `esc:${(r as any).escalationId}`, targetUserId: U.a1 })

    // 先有新工单呼叫、再触发 ON_CALL：合并，不会同一个人被呼两遍
    const t2 = await mkTicket({ slaRuleId: rule.id, createdAt: new Date(Date.now() - 3 * 3600_000) })
    await paging.pageForNewTicket(T.a, t2.id)
    await runner.fireStep({ ...t2 }, rule.id, step)
    expect(await prisma.onCallPage.count({ where: { tenantId: T.a, ticketId: t2.id } })).toBe(1)
  })

  it('版本化：改参与者默认下一交接时刻生效（此刻不换人，upcoming 可见）；立即生效当场换人；审计记生效时刻', async () => {
    as('mgr', 'SOC_MANAGER')
    const created = (await (await req('POST', '/schedules', { name: '版本测试', timezone: SGT, layers: [layer('v1', 1, [U.a1])] })).json()).data
    const patch = await req('PATCH', `/schedules/${created.id}`, { layers: [layer('v1', 1, [U.a2])] })
    expect(patch.status).toBe(200)
    const body = (await patch.json()).data
    expect(new Date(body.effectiveFrom).getTime()).toBeGreaterThan(Date.now())
    expect(body.upcoming.layers[0].participants).toEqual([U.a2])
    const now1 = (await (await req('GET', `/schedules/${created.id}`)).json()).data
    expect(now1.current[0].userId).toBe(U.a1)
    expect(h.audits.at(-1).metadata).toMatchObject({ effective: 'NEXT_HANDOFF' })

    await req('PATCH', `/schedules/${created.id}`, { layers: [layer('v1', 1, [U.a3])], effective: 'NOW' })
    const now2 = (await (await req('GET', `/schedules/${created.id}`)).json()).data
    expect(now2.current[0].userId).toBe(U.a3)
    expect(now2.upcoming).toBeNull() // 立即生效的新版取代了未生效的那版
    expect(h.audits.at(-1).metadata).toMatchObject({ effective: 'NOW' })
    await req('DELETE', `/schedules/${created.id}`)
  })
})

describe.skipIf(!hasDb)('交接班（真库）', () => {
  // 新加坡每天 08:00 交接；10-20 08:01 生成 10-19 08:00 → 10-20 08:00 那一班的交接单
  const now = new Date('2026-10-20T00:01:00Z')

  it('到点生成一次（并发也只一份）；交接双方取覆盖后的值班人；停机很久后补建的打标', async () => {
    await mkTicket({ createdAt: new Date('2026-10-19T05:00:00Z'), title: '交接测试 P1' })
    await mkTicket({ createdAt: new Date('2026-10-19T06:00:00Z'), title: '别组机密', assignmentGroup: 'grp-secret' })
    await prisma.onCallOverride.create({
      data: { tenantId: T.a, scheduleId: S1, layerId: 'l1', userId: U.a2, startsAt: new Date('2026-10-19T23:00:00Z'), endsAt: new Date('2026-10-20T00:00:00Z') },
    })
    const s = await prisma.onCallSchedule.findUnique({ where: { id: S1 }, select: schedule.SCHEDULE_SELECT })
    const ids = await Promise.all([handover.generateHandoverFor(s, now), handover.generateHandoverFor(s, now)])
    expect(ids.filter(Boolean)).toHaveLength(1)
    expect(await handover.generateHandoverFor(s, now)).toBeNull()

    const hv = await prisma.onCallHandover.findFirst({ where: { tenantId: T.a, scheduleId: S1, shiftEnd: new Date('2026-10-20T00:00:00Z') } })
    expect(hv).toMatchObject({ fromUserId: U.a2, toUserId: U.a1, status: 'OPEN', backfilled: false })
    expect(hv.shiftStart.toISOString()).toBe('2026-10-19T00:00:00.000Z')
    expect(hv.snapshot.newTickets.items.map((x: any) => x.title)).toEqual(expect.arrayContaining(['交接测试 P1', '别组机密']))
    expect(chat.some((m) => m.kind === 'channel' && m.text.startsWith('[交接班]'))).toBe(true)

    // 10-21 03:00 才跑到：只补最近一班（10-20 08:00 → 10-21 08:00 还没结束，最近的交接是 10-21 00:00Z 那次），标补建
    const late = await handover.generateHandoverFor(s, new Date('2026-10-21T03:00:00Z'))
    expect(late).not.toBeNull()
    expect((await prisma.onCallHandover.findUnique({ where: { id: late } })).backfilled).toBe(true)
  })

  it('按查看人过滤：GROUP 范围下看不到的工单不出现，计入 hiddenCount，且不能生成 AI 摘要', async () => {
    const hv = await prisma.onCallHandover.findFirst({ where: { tenantId: T.a, scheduleId: S1, shiftEnd: new Date('2026-10-20T00:00:00Z') } })
    await prisma.onCallHandover.update({ where: { id: hv.id }, data: { aiSummary: '提到了别组机密' } })
    await prisma.tenant.update({ where: { id: T.a }, data: { ticketVisibility: 'GROUP' } })
    try {
      as('a1', 'L1_ANALYST')
      const view = (await (await req('GET', `/handovers/${hv.id}`)).json()).data
      expect(view.snapshot.newTickets.items.map((x: any) => x.title)).not.toContain('别组机密')
      expect(view.hiddenCount).toBeGreaterThan(0)
      // total 也是过滤后的条数，不透露全组 / 全租户的总量
      expect(view.snapshot.newTickets.total).toBe(view.snapshot.newTickets.items.length)
      expect(view.snapshot.openTickets.total).toBe(view.snapshot.openTickets.items.length)
      expect(view.aiSummary).toBeNull()
      expect((await req('POST', `/handovers/${hv.id}/ai-summary`)).status).toBe(403)

      as('mgr', 'SOC_MANAGER')
      const full = (await (await req('GET', `/handovers/${hv.id}`)).json()).data
      expect(full.snapshot.newTickets.items.map((x: any) => x.title)).toContain('别组机密')
      expect(full.aiSummary).toBe('提到了别组机密')
      expect(full.snapshot.openTickets.total).toBe(hv.snapshot.openTickets.total)
    } finally {
      await prisma.tenant.update({ where: { id: T.a }, data: { ticketVisibility: 'TENANT' } })
    }
  })

  it('备注只有交班人 / 管理层能写；提交后接班人确认；确认后不能再改', async () => {
    const hv = await prisma.onCallHandover.findFirst({ where: { tenantId: T.a, scheduleId: S1, shiftEnd: new Date('2026-10-20T00:00:00Z') } })
    const actor = (key: string, role: string) => ({ userId: U[key], name: key, role })
    expect(await handover.updateNotes(T.a, hv.id, actor('l3', 'L3_EXPERT'), 'x', false)).toEqual({ ok: false, code: 'FORBIDDEN' })
    expect(await handover.updateNotes(T.b, hv.id, actor('a2', 'L2_ANALYST'), 'x', false)).toEqual({ ok: false, code: 'NOT_FOUND' })
    expect(await handover.updateNotes(T.a, hv.id, actor('a2', 'L2_ANALYST'), 'TKT-1 还在等客户回复', true)).toEqual({ ok: true })
    expect((await prisma.onCallHandover.findUnique({ where: { id: hv.id } })).status).toBe('SUBMITTED')
    expect(await handover.acceptHandover(T.a, hv.id, actor('l3', 'L3_EXPERT'), null)).toEqual({ ok: false, code: 'FORBIDDEN' })
    expect(await handover.acceptHandover(T.a, hv.id, actor('a1', 'L1_ANALYST'), '收到')).toEqual({ ok: true })
    expect(await handover.updateNotes(T.a, hv.id, actor('mgr', 'SOC_MANAGER'), 'y', false)).toEqual({ ok: false, code: 'BAD_STATE' })
    expect(h.audits.filter((a) => a.type === 'ONCALL_HANDOVER').map((a) => a.action)).toEqual(['提交交接单', '确认接班'])
  })

  it('管理层可代确认，但交班人本人不能自己确认接班；交接双方同一人时按接班人放行', async () => {
    const actor = (key: string, role: string) => ({ userId: U[key], name: key, role })
    const mk = (day: string, fromKey: string, toKey: string) =>
      prisma.onCallHandover.create({
        data: {
          tenantId: T.a, scheduleId: S1, layerId: 'l1', status: 'SUBMITTED',
          shiftStart: new Date(`${day}T00:00:00Z`), shiftEnd: new Date(`${day}T23:00:00Z`),
          fromUserId: U[fromKey], fromUserName: fromKey, toUserId: U[toKey], toUserName: toKey,
        },
      })
    const self = await mk('2026-09-01', 'mgr', 'a1')
    expect(await handover.acceptHandover(T.a, self.id, actor('mgr', 'SOC_MANAGER'), null)).toEqual({ ok: false, code: 'SELF_ACCEPT' })
    as('mgr', 'SOC_MANAGER')
    const res = await req('POST', `/handovers/${self.id}/accept`, {})
    expect(res.status).toBe(403)
    expect((await res.json()).error.message).toBe('交班人不能自己确认接班')
    expect((await prisma.onCallHandover.findUnique({ where: { id: self.id } })).status).toBe('SUBMITTED')
    // 接班人本人照常确认
    expect(await handover.acceptHandover(T.a, self.id, actor('a1', 'L1_ANALYST'), null)).toEqual({ ok: true })

    const proxy = await mk('2026-09-02', 'a2', 'a1')
    expect(await handover.acceptHandover(T.a, proxy.id, actor('mgr', 'SOC_MANAGER'), '代确认')).toEqual({ ok: true })

    const same = await mk('2026-09-03', 'mgr', 'mgr')
    expect(await handover.acceptHandover(T.a, same.id, actor('mgr', 'SOC_MANAGER'), null)).toEqual({ ok: true })
  })

  it('值班表删了：交接单列表与详情照样带值班表名，并标出已删除', async () => {
    const gone = await mkSchedule('已删的表', [layer('g1', 1, [U.a1])], { isDeleted: true, deletedAt: new Date(), isActive: false })
    const hv = await prisma.onCallHandover.create({
      data: {
        tenantId: T.a, scheduleId: gone.id, layerId: 'g1', status: 'OPEN',
        shiftStart: new Date('2026-09-10T00:00:00Z'), shiftEnd: new Date('2026-09-11T00:00:00Z'),
        fromUserId: U.a1, fromUserName: 'a1', toUserId: U.a1, toUserName: 'a1',
      },
    })
    as('mgr', 'SOC_MANAGER')
    const list = (await (await req('GET', '/handovers?limit=100')).json()).data
    expect(list.find((x: any) => x.id === hv.id)).toMatchObject({ scheduleName: '已删的表', scheduleDeleted: true })
    expect(list.find((x: any) => x.scheduleId === S1)).toMatchObject({ scheduleName: 'SOC 一线', scheduleDeleted: false })
    const detail = (await (await req('GET', `/handovers/${hv.id}`)).json()).data
    expect(detail).toMatchObject({ scheduleName: '已删的表', scheduleDeleted: true })
  })

  it('AI 摘要的提示词只带编号 / 标题 / 状态与备注', () => {
    const p = handover.buildSummaryPrompt({
      notes: '交班备注',
      snapshot: {
        newTickets: { total: 1, items: [{ id: 'x', ticketNumber: 'TKT-1', title: '标题', priority: 'P1', status: 'NEW', assigneeName: null }] },
        openTickets: { total: 0, items: [] },
        slaRisk: { total: 0, items: [] },
        pendingApprovals: { total: 0, items: [] },
        activeActions: { total: 0, items: [] },
        pages: { total: 0, acked: 0, unacked: 0, mttaAvgSeconds: null },
      },
    })
    expect(p).toContain('TKT-1 [P1/NEW] 标题')
    expect(p).toContain('交班备注')
  })
})

describe.skipIf(!hasDb)('路由：权限与租户隔离（真库）', () => {
  const body = (over: Record<string, unknown> = {}) => ({
    name: '路由测试',
    timezone: SGT,
    layers: [layer('r1', 1, [U.a1, U.a2])],
    ...over,
  })

  it('报单人一律 403；分析员能看不能改；管理层可建表并写审计；PATCH 只改名不重置别的字段', async () => {
    as('reporter', 'CUSTOMER_USER')
    expect((await req('GET', '/schedules')).status).toBe(403)
    expect((await req('GET', '/now')).status).toBe(403)
    as('a1', 'L1_ANALYST')
    const now = await req('GET', '/now')
    expect(now.status).toBe(200)
    expect(typeof (await now.json()).data.overduePages).toBe('number')
    expect((await req('POST', '/schedules', body())).status).toBe(403)
    as('mgr', 'SOC_MANAGER')
    const res = await req('POST', '/schedules', body())
    expect(res.status).toBe(201)
    const created = (await res.json()).data
    expect(h.audits.map((a) => a.type)).toEqual(['ONCALL_SCHEDULE_CREATE'])
    await prisma.onCallSchedule.update({ where: { id: created.id }, data: { handoverEnabled: false } })
    expect((await req('PATCH', `/schedules/${created.id}`, { name: '改名' })).status).toBe(200)
    const after = await prisma.onCallSchedule.findUnique({ where: { id: created.id } })
    expect([after.name, after.handoverEnabled, after.isActive, after.versions.length]).toEqual(['改名', false, true, 1])
    expect((await req('DELETE', `/schedules/${created.id}`)).status).toBe(200)
  })

  it('参与者必须是本租户在职内部人员；层配置的语义错误、过短的班长与非法时区都拦下', async () => {
    as('mgr', 'SOC_MANAGER')
    for (const bad of [U.reporter, U.gone, U.b1]) {
      expect((await req('POST', '/schedules', body({ layers: [layer('r1', 1, [bad])] }))).status).toBe(400)
    }
    expect((await req('POST', '/schedules', body({ layers: [layer('r1', 1, [U.a1]), layer('r1', 2, [U.a2])] }))).status).toBe(400)
    const oneHour = { ...layer('r1', 1, [U.a1]), rotation: { type: 'CUSTOM', startDate: '2026-01-01', handoffTime: '00:00', shiftHours: 1 } }
    expect((await req('POST', '/schedules', body({ layers: [oneHour] }))).status).toBe(400)
    expect((await req('POST', '/schedules', body({ timezone: 'Mars/Base' }))).status).toBe(400)
  })

  it('覆盖：分析员只能在自己参与的层里建自己顶班、不能建已结束的、最长 7 天；被顶掉的人收到通知', async () => {
    const startsAt = new Date(Date.now() - 60_000).toISOString()
    const endsAt = new Date(Date.now() + 3600_000).toISOString()
    as('a1', 'L1_ANALYST')
    expect((await req('POST', `/schedules/${S1}/overrides`, { layerId: 'l1', userId: U.a2, startsAt, endsAt })).status).toBe(403)
    as('a3', 'L1_ANALYST')
    expect((await req('POST', `/schedules/${S1}/overrides`, { layerId: 'l1', userId: U.a3, startsAt, endsAt })).status).toBe(403)
    as('a2', 'L2_ANALYST')
    expect((await req('POST', `/schedules/${S1}/overrides`, { layerId: 'l2', userId: U.a2, startsAt: '2026-01-01T00:00:00Z', endsAt: '2026-01-02T00:00:00Z' })).status).toBe(400)
    expect((await req('POST', `/schedules/${S1}/overrides`, { layerId: 'l2', userId: U.a2, startsAt, endsAt: new Date(Date.now() + 8 * 86_400_000).toISOString() })).status).toBe(400)

    // 管理层让 a2 顶 a1 的一线：a1 收到「被顶替」通知
    as('mgr', 'SOC_MANAGER')
    const before = await prisma.notification.count({ where: { tenantId: T.a, userId: U.a1, entityType: 'ONCALL_SCHEDULE' } })
    const ok = await req('POST', `/schedules/${S1}/overrides`, { layerId: 'l1', userId: U.a2, startsAt, endsAt })
    expect(ok.status).toBe(201)
    const ov = (await ok.json()).data
    expect(await prisma.notification.count({ where: { tenantId: T.a, userId: U.a1, entityType: 'ONCALL_SCHEDULE' } })).toBe(before + 1)

    const now = (await (await req('GET', '/now')).json()).data
    expect(now.schedules.find((s: any) => s.id === S1).current[0]).toMatchObject({ userId: U.a2, source: 'OVERRIDE', available: true })

    as('a1', 'L1_ANALYST')
    expect((await req('DELETE', `/overrides/${ov.id}`)).status).toBe(403)
    as('mgr', 'SOC_MANAGER')
    expect((await req('DELETE', `/overrides/${ov.id}`)).status).toBe(200)
  })

  it('租户隔离：另一租户看不到、改不了、确认不了', async () => {
    const t = await mkTicket()
    const r = await paging.createPage({ tenantId: T.a, dedupeKey: `iso:${t.id}`, source: 'MANUAL', scheduleId: S1, ticketId: t.id, title: 'iso' })
    as('b1', 'L1_ANALYST', T.b)
    const list = (await (await req('GET', '/schedules')).json()).data
    expect(list.map((s: any) => s.id)).not.toContain(S1)
    expect((await req('GET', `/schedules/${S1}`)).status).toBe(404)
    expect((await req('GET', `/schedules/${S1}/calendar`)).status).toBe(404)
    expect((await req('PATCH', `/schedules/${S1}`, { name: 'x' })).status).toBe(403)
    expect((await req('POST', `/pages/${r!.id}/ack`)).status).toBe(404)
    expect((await req('GET', `/pages/${r!.id}`)).status).toBe(404)
    expect((await (await req('GET', '/pages?status=ALL')).json()).data).toEqual([])
    expect((await pageOf(r!.id)).status).toBe('OPEN')
  })

  it('日历：最多 31 天，段带人名', async () => {
    as('a1', 'L1_ANALYST')
    expect((await req('GET', `/schedules/${S1}/calendar?from=2026-10-01T00:00:00Z&to=2026-12-01T00:00:00Z`)).status).toBe(400)
    const data = (await (await req('GET', `/schedules/${S1}/calendar?from=2026-10-01T00:00:00Z&to=2026-10-03T00:00:00Z`)).json()).data
    expect(data.segments.length).toBeGreaterThan(0)
    expect(data.segments[0].userName).toBe('a1')
    expect(data.layers.map((l: any) => l.id)).toEqual(['l1', 'l2'])
  })
})

describe.skipIf(!hasDb || !hasRedis)('巡检 worker（真 Redis，隔离 prefix）', () => {
  it('两个 worker 实例共用一份排期：到点的呼叫被推进且只入队一次投递', async () => {
    const { startOnCallWorker } = await import('../../server/workers/oncall.worker')
    const prefix = `bull-oncall-test-${stamp}`
    const t = await mkTicket()
    // 直接造一条已到点、还没呼过的呼叫：等 worker 来推
    const p = await prisma.onCallPage.create({
      data: { tenantId: T.a, dedupeKey: `worker:${t.id}`, source: 'MANUAL', scheduleId: S1, ticketId: t.id, title: 'worker', nextActionAt: new Date(Date.now() - 1000) },
    })
    const a = await startOnCallWorker({ prefix, every: 200 })
    const b = await startOnCallWorker({ prefix, every: 200 })
    try {
      const deadline = Date.now() + 10_000
      while ((await pageOf(p.id)).attempt === 0) {
        if (Date.now() > deadline) throw new Error('worker 没有推进呼叫')
        await new Promise((r) => setTimeout(r, 100))
      }
      // 多跑几个 tick：下一步要等确认超时（5 分钟），不该再推进
      await new Promise((r) => setTimeout(r, 1000))
      const after = await pageOf(p.id)
      expect([after.stage, after.attempt, after.targetUserId, after.seq]).toEqual([0, 1, U.a1, 1])
      expect(h.queued.filter((q) => q.name === 'deliver' && q.data.pageId === p.id)).toHaveLength(1)
    } finally {
      await a.worker.close()
      await b.worker.close()
      await a.queue.obliterate({ force: true })
      await a.queue.close()
      await b.queue.close()
    }
  })
})
