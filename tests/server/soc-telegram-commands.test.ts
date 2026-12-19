// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'

/**
 * Telegram 群里在工单卡片下的操作（services/soc/telegram/commands.ts），真库 + 真 Redis + 假 Bot API。
 *
 *  - 定位：回复卡片根消息 / 独占话题里的消息才算；回复别的消息、别的渠道的卡片都不算；
 *    普通文本不回应，命令回「请在工单卡片下回复」；发给别的 bot 的命令忽略
 *  - 每条命令的成功与失败：普通回复（内部备注）、/public、/ack、/resolve、/close、/reopen、/ask
 *  - 身份：未绑定、报单人；权限：GROUP 可见范围外的工单
 *  - 重放幂等（同一条 update 处理两遍只写一次）、限流、/ask 的 PENDING 上限
 *  - 审计来源：时间线与审计日志记真实用户 + source=telegram、chat_id、message_id
 *
 * 需要可达的 Postgres（TEST_DATABASE_URL 或 DATABASE_URL）与 REDIS_URL，否则跳过。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL) && !!process.env.REDIS_URL
if (hasDb) process.env.DATABASE_URL = DB_URL

const h = vi.hoisted(() => ({
  audits: [] as any[],
  notifications: [] as any[],
  /** 置 true 时 changeTicketStatus 直接回乐观锁冲突（模拟读写之间被别人改了状态） */
  forceConflict: false,
}))

vi.mock('../../server/services/ticket-lifecycle', async (importOriginal) => {
  const actual = (await importOriginal()) as any
  return {
    ...actual,
    changeTicketStatus: (...args: any[]) =>
      h.forceConflict
        ? Promise.resolve({ ok: false, code: 'CONFLICT', reason: '工单状态已被其他人变更，请刷新后重试' })
        : actual.changeTicketStatus(...args),
  }
})

vi.mock('../../server/lib/queue', () => {
  const fake = { add: vi.fn(async () => ({ id: 'job' })) }
  const names = ['slaAttachQueue', 'slaCheckQueue', 'escalationCheckQueue', 'notificationQueue', 'aiTriageQueue', 'ldapSyncQueue', 'retentionQueue', 'automationQueue', 'reportQueue', 'inboundMailQueue', 'recurringTicketQueue', 'oncallQueue']
  return Object.fromEntries(names.map((n) => [n, fake]))
})
vi.mock('../../server/lib/event-bus', () => ({ eventBus: { emit: vi.fn(), on: vi.fn() } }))
vi.mock('../../server/services/audit', () => ({ writeAuditLog: vi.fn(async (e: any) => (h.audits.push(e), true)) }))
vi.mock('../../server/services/notification', () => ({
  triggerNotification: vi.fn(async (...args: any[]) => void h.notifications.push(args)),
}))
vi.mock('../../server/services/automation-events', () => ({
  enqueueAutomation: vi.fn(async () => {}),
  buildTicketFacts: (t: any) => ({ id: t.id }),
}))
// 状态钩子会往话题里发「状态：…」并跑别的 SOC 模块；这里只测命令本身，钩子置空
vi.mock('../../server/services/soc', () => ({
  socAfterTicketStatusChanged: vi.fn(async () => {}),
  socAfterTicketCreated: vi.fn(async () => {}),
  socAfterAlertLinked: vi.fn(async () => {}),
}))

const { tg, fakeFetch, TOKEN } = await import('./soc-telegram-fakes')

let prisma: any
let redis: any
let handleUpdate: any
let listTenantTelegramChannels: any
let CMD_MSG: any
let MSG: any
let RATE_LIMIT_PER_MIN = 0

const SUFFIX = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
const rnd10 = () => String(1_000_000_000 + Math.floor(Math.random() * 8_999_999_999))
const CHAT = `-100${rnd10()}`
const CHAT_FORUM = `-100${rnd10()}`
const CHAT_B = `-100${rnd10()}`

const T = { a: '', b: '' }
const U = { mgr: '', l1: '', l1Other: '', l2: '', reporter: '', unboundTg: 0, mgrTg: 0, l1Tg: 0, l1OtherTg: 0, l2Tg: 0, reporterTg: 0 }
let chA = ''
let chForum = ''
let chB = ''
let msgSeq = 10_000 + Math.floor(Math.random() * 100_000)
let updSeq = 1
let tkSeq = 0

async function mkUser(tenantId: string, role: string, name: string, groups: string[] = []) {
  const tag = `${SUFFIX}-${Math.random().toString(36).slice(2, 8)}`
  const u = await prisma.user.create({
    data: { tenantId, username: `tgc-${tag}`, email: `tgc-${tag}@it.local`, password: 'x', name, role, assignmentGroups: groups },
    select: { id: true },
  })
  return u.id
}

async function bind(tenantId: string, userId: string, tgId: number) {
  await prisma.chatIdentity.create({ data: { tenantId, channelType: 'TELEGRAM', externalUserId: String(tgId), userId } })
}

async function mkChannel(tenantId: string, chatId: string, forumTopics: boolean) {
  const { encryptSecret } = await import('../../server/lib/secret-box')
  const ch = await prisma.notificationChannel.create({
    data: {
      tenantId,
      name: `tg-${chatId}`,
      type: 'TELEGRAM',
      webhookUrl: `telegram:${chatId}`,
      config: { chatId, forumTopics, secret: encryptSecret(TOKEN) },
    },
    select: { id: true },
  })
  return ch.id
}

/** 一张单 + 它在群里的卡片。普通群：根消息；话题模式：独占话题（rootMessageId 也记） */
async function mkTicket(opts: { status?: string; group?: string | null; tenantId?: string; channelId?: string; chatId?: string; forum?: boolean } = {}) {
  tkSeq += 1
  const tenantId = opts.tenantId ?? T.a
  const t = await prisma.ticket.create({
    data: {
      tenantId,
      ticketNumber: `TGC-${SUFFIX}-${tkSeq}`,
      title: `tg cmd ${tkSeq}`,
      description: 'x',
      priority: 'P2',
      source: 'API',
      status: opts.status ?? 'NEW',
      assignmentGroup: opts.group ?? null,
    },
    select: { id: true, ticketNumber: true },
  })
  const root = ++msgSeq
  const thread = opts.forum ? 7000 + tkSeq : null
  await prisma.chatThread.create({
    data: {
      tenantId,
      ticketId: t.id,
      channelId: opts.channelId ?? chA,
      externalChatId: opts.chatId ?? CHAT,
      externalThreadId: thread !== null ? String(thread) : null,
      rootMessageId: String(root),
    },
  })
  return { ...t, root, thread }
}

function upd(fromId: number, text: string, opts: { chat?: string; replyTo?: number; thread?: number; messageId?: number } = {}) {
  const message: any = {
    message_id: opts.messageId ?? ++msgSeq,
    chat: { id: Number(opts.chat ?? CHAT), type: 'supergroup' },
    from: { id: fromId, first_name: 'Tg' },
    text,
  }
  if (opts.replyTo) message.reply_to_message = { message_id: opts.replyTo, chat: message.chat }
  if (opts.thread) {
    message.is_topic_message = true
    message.message_thread_id = opts.thread
  }
  return { update_id: updSeq++, message }
}

async function ctx() {
  const channels = [
    ...(await listTenantTelegramChannels(T.a)),
    ...(await listTenantTelegramChannels(T.b)),
  ]
  return { token: TOKEN, botUsername: 'SignalDeskBot', channels }
}

async function send(update: any) {
  await handleUpdate(await ctx(), update)
}

const replies = () => tg.of('sendMessage').map((c) => c.params)
const lastReply = () => replies().at(-1)

async function comments(ticketId: string) {
  return prisma.ticketComment.findMany({ where: { ticketId }, orderBy: { createdAt: 'asc' } })
}

async function timeline(ticketId: string, action?: string) {
  return prisma.ticketTimeline.findMany({ where: { ticketId, ...(action ? { action } : {}) }, orderBy: { createdAt: 'asc' } })
}

async function clearRate() {
  const keys = [
    ...(await redis.keys(`soc:tg:cmd-rate:${T.a}:*`)),
    ...(await redis.keys(`soc:tg:hint:*:${T.a}:*`)),
    ...(await redis.keys(`soc:tg:status:${T.a}:*`)),
    ...(await redis.keys(`soc:tg:chat-reply:*`)),
    ...(await redis.keys(`soc:tg:user-reply:*`)),
  ]
  if (keys.length) await redis.del(...keys)
}

beforeAll(async () => {
  if (!hasDb) return
  ;({ prisma } = await import('../../server/lib/prisma'))
  redis = (await import('../../server/lib/redis')).getRedisConnection()
  const api = await import('../../server/services/soc/telegram/api')
  api.tgDeps.fetch = fakeFetch as unknown as typeof fetch
  api.tgDeps.sleep = async () => {}
  ;({ handleUpdate, MSG } = await import('../../server/services/soc/telegram/inbound'))
  ;({ listTenantTelegramChannels } = await import('../../server/services/soc/telegram/channels'))
  ;({ CMD_MSG, RATE_LIMIT_PER_MIN } = await import('../../server/services/soc/telegram/commands'))

  T.a = (await prisma.tenant.create({ data: { name: 'tgc-A ' + SUFFIX }, select: { id: true } })).id
  T.b = (await prisma.tenant.create({ data: { name: 'tgc-B ' + SUFFIX }, select: { id: true } })).id
  chA = await mkChannel(T.a, CHAT, false)
  chForum = await mkChannel(T.a, CHAT_FORUM, true)
  chB = await mkChannel(T.b, CHAT_B, false)

  U.mgr = await mkUser(T.a, 'SOC_MANAGER', '王主管')
  U.l1 = await mkUser(T.a, 'L1_ANALYST', '小李', ['L1-组'])
  U.l1Other = await mkUser(T.a, 'L1_ANALYST', '小赵', ['别的组'])
  U.reporter = await mkUser(T.a, 'CUSTOMER_USER', '客户 Carol')
  const base = 500_000 + Math.floor(Math.random() * 1_000_000)
  U.mgrTg = base + 1
  U.l1Tg = base + 2
  U.l1OtherTg = base + 3
  U.reporterTg = base + 4
  U.unboundTg = base + 5
  U.l2 = await mkUser(T.a, 'L2_ANALYST', '老周')
  U.l2Tg = base + 6
  await bind(T.a, U.l2, U.l2Tg)
  await bind(T.a, U.mgr, U.mgrTg)
  await bind(T.a, U.l1, U.l1Tg)
  await bind(T.a, U.l1Other, U.l1OtherTg)
  await bind(T.a, U.reporter, U.reporterTg)
}, 60000)

afterAll(async () => {
  if (!hasDb || !T.a) return
  await clearRate()
  for (const tenantId of [T.a, T.b]) {
    await prisma.chatInboundMessage.deleteMany({ where: { tenantId } })
    await prisma.chatBotMessage.deleteMany({ where: { tenantId } })
    await prisma.chatThread.deleteMany({ where: { tenantId } })
    await prisma.chatIdentity.deleteMany({ where: { tenantId } })
    await prisma.ticket.deleteMany({ where: { tenantId } })
    await prisma.notificationChannel.deleteMany({ where: { tenantId } })
    await prisma.user.deleteMany({ where: { tenantId } })
    await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  }
})

beforeEach(async () => {
  if (!hasDb) return
  tg.reset()
  h.audits.length = 0
  h.notifications.length = 0
  await clearRate()
  await prisma.tenant.update({ where: { id: T.a }, data: { ticketVisibility: 'TENANT' } })
})

const { commandRest, parseClosureCode, splitText } = await import('../../server/services/soc/telegram/format')

describe('纯函数：命令文本、结案码、分段', () => {
  it('commandRest 保留命令之后的全部文本（含换行）', () => {
    expect(commandRest('/public@SignalDeskBot  第一行\n第二行 ')).toBe('第一行\n第二行')
    expect(commandRest('/ack')).toBe('')
  })

  it('结案码：六个人工码大小写不敏感 + 中文别名；系统码与乱写的不收', () => {
    expect(parseClosureCode('false_positive')).toBe('FALSE_POSITIVE')
    expect(parseClosureCode('No_Action_Needed')).toBe('NO_ACTION_NEEDED')
    expect(parseClosureCode('误报')).toBe('FALSE_POSITIVE')
    expect(parseClosureCode('重复')).toBe('DUPLICATE')
    expect(parseClosureCode('AUTO_CLOSED')).toBeNull()
    expect(parseClosureCode('AUTO_RECOVERED')).toBeNull()
    expect(parseClosureCode('已处理')).toBeNull()
  })

  it('splitText：不超限不切；优先在后半段的换行处断；不劈开代理对', () => {
    expect(splitText('abc', 10)).toEqual(['abc'])
    expect(splitText('aaaaaaa\nbbbbbbbbb', 10)).toEqual(['aaaaaaa', 'bbbbbbbbb'])
    // 换行在前一半：硬切
    expect(splitText('a\nbbbbbbbbbbbbb', 10)).toEqual(['a\nbbbbbbbb', 'bbbbb'])
    // 第 10 个码元是 emoji 的高位代理：整个 emoji 留到下一段
    const parts = splitText('aaaaaaaaa\u{1F600}bb', 10)
    expect(parts).toEqual(['aaaaaaaaa', '\u{1F600}bb'])
    expect(parts.every((p) => p.length <= 10)).toBe(true)
  })
})

describe.skipIf(!hasDb)('定位工单卡片', () => {
  it('回复的不是卡片：普通文本不回应，命令回「请在工单卡片下回复」', async () => {
    const t = await mkTicket()
    await send(upd(U.mgrTg, '随便聊聊', { replyTo: 999_999_999 }))
    await send(upd(U.mgrTg, '没回复任何消息'))
    expect(tg.calls).toHaveLength(0)
    await send(upd(U.mgrTg, '/ack', { replyTo: 999_999_999 }))
    expect(lastReply()).toMatchObject({ chat_id: CHAT, text: CMD_MSG.notOnCard })
    expect(await comments(t.id)).toHaveLength(0)
  })

  it('别的租户 / 别的渠道的卡片不认：在 A 群里回复 B 群卡片的 message_id', async () => {
    const tb = await mkTicket({ tenantId: T.b, channelId: chB, chatId: CHAT_B })
    await send(upd(U.mgrTg, '/ack', { replyTo: tb.root }))
    expect(lastReply().text).toBe(CMD_MSG.notOnCard)
    const row = await prisma.ticket.findUnique({ where: { id: tb.id } })
    expect(row.status).toBe('NEW')
  })

  it('发给群里另一个 bot 的命令回复在卡片下：忽略，不当备注', async () => {
    const t = await mkTicket()
    await send(upd(U.mgrTg, '/ack@OtherBot', { replyTo: t.root }))
    await send(upd(U.mgrTg, '/unknowncmd 123', { replyTo: t.root }))
    expect(tg.calls).toHaveLength(0)
    expect(await comments(t.id)).toHaveLength(0)
  })

  it('独占话题模式：话题里不回复任何消息的文本也记到这张单上', async () => {
    const t = await mkTicket({ channelId: chForum, chatId: CHAT_FORUM, forum: true })
    await send(upd(U.mgrTg, '话题里的分析', { chat: CHAT_FORUM, thread: t.thread! }))
    const cs = await comments(t.id)
    expect(cs).toHaveLength(1)
    expect(cs[0]).toMatchObject({ content: '话题里的分析', isInternal: true, authorId: U.mgr })
    // 确认是对原消息打表情
    expect(tg.of('setMessageReaction')[0].params).toMatchObject({ chat_id: CHAT_FORUM })
    // 命令的文字回复发回同一个话题
    await send(upd(U.mgrTg, '/ack', { chat: CHAT_FORUM, thread: t.thread! }))
    expect(lastReply()).toMatchObject({ chat_id: CHAT_FORUM, message_thread_id: t.thread })
  })
})

describe.skipIf(!hasDb)('身份与权限', () => {
  it('未绑定：回 unbound 提示，不写任何东西；同一个人 10 分钟内只提示一次', async () => {
    const t = await mkTicket()
    await send(upd(U.unboundTg, '/ack', { replyTo: t.root }))
    expect(lastReply().text).toBe(MSG.unbound)
    await send(upd(U.unboundTg, '我想写备注', { replyTo: t.root }))
    await send(upd(U.unboundTg, '/ask 再试一次', { replyTo: t.root }))
    expect(replies()).toHaveLength(1)
    // 节流过期（删掉 Redis 键模拟 10 分钟后）又会提示
    await clearRate()
    await send(upd(U.unboundTg, '十分钟后', { replyTo: t.root }))
    expect(replies()).toHaveLength(2)
    expect(await comments(t.id)).toHaveLength(0)
    expect((await prisma.ticket.findUnique({ where: { id: t.id } })).status).toBe('NEW')
  })

  it('报单人（CUSTOMER_USER）绑定过也不能操作', async () => {
    const t = await mkTicket()
    await send(upd(U.reporterTg, '/public 我是客户', { replyTo: t.root }))
    await send(upd(U.reporterTg, '/resolve 误报 客户自己关', { replyTo: t.root }))
    expect(replies().map((r) => r.text)).toEqual([CMD_MSG.reporter, CMD_MSG.reporter])
    expect(await comments(t.id)).toHaveLength(0)
    expect((await prisma.ticket.findUnique({ where: { id: t.id } })).status).toBe('NEW')
  })

  it('与网页端同一套可见范围：GROUP 模式下组外的单子动不了，组内的可以', async () => {
    await prisma.tenant.update({ where: { id: T.a }, data: { ticketVisibility: 'GROUP' } })
    const t = await mkTicket({ group: 'L1-组' })
    await send(upd(U.l1OtherTg, '/ack', { replyTo: t.root }))
    expect(lastReply().text).toBe(CMD_MSG.noTicket)
    await send(upd(U.l1OtherTg, '组外备注', { replyTo: t.root }))
    expect(await comments(t.id)).toHaveLength(0)

    await send(upd(U.l1Tg, '/ack', { replyTo: t.root }))
    const row = await prisma.ticket.findUnique({ where: { id: t.id } })
    expect(row).toMatchObject({ status: 'IN_PROGRESS', assigneeId: U.l1 })
  })

  it('已删除的工单：回「无权限或已删除」', async () => {
    const t = await mkTicket()
    await prisma.ticket.update({ where: { id: t.id }, data: { isDeleted: true } })
    await send(upd(U.mgrTg, '/ack', { replyTo: t.root }))
    expect(lastReply().text).toBe(CMD_MSG.noTicket)
  })
})

describe.skipIf(!hasDb)('备注与对外回复', () => {
  it('普通回复 → 内部备注；时间线与审计记真实用户 + 来源', async () => {
    const t = await mkTicket()
    const u = upd(U.mgrTg, '  已经查过防火墙日志  ', { replyTo: t.root })
    await send(u)
    const cs = await comments(t.id)
    expect(cs).toHaveLength(1)
    expect(cs[0]).toMatchObject({ content: '已经查过防火墙日志', isInternal: true, authorId: U.mgr, authorName: '王主管' })
    const origin = { source: 'telegram', chatId: CHAT, messageId: String(u.message.message_id) }
    const [tl] = await timeline(t.id, 'COMMENTED')
    expect(tl).toMatchObject({ performedById: U.mgr, performedByName: '王主管', metadata: origin })
    expect(h.audits).toEqual([
      expect.objectContaining({ tenantId: T.a, userId: U.mgr, userName: '王主管', resourceId: t.id, metadata: origin }),
    ])
    // 内部备注不发评论通知
    expect(h.notifications.filter((n) => n[0] === 'TICKET_COMMENTED')).toHaveLength(0)
    // 不回文字确认，给原消息打 ✍ 表情（省群消息配额，见 throttle.ts）
    expect(replies()).toHaveLength(0)
    expect(tg.of('setMessageReaction').map((c) => c.params)).toEqual([
      { chat_id: CHAT, message_id: u.message.message_id, reaction: [{ type: 'emoji', emoji: '\u270D' }] },
    ])
  })

  it('/public → 对外回复，走网页端同一链路：发评论通知、刷新 updatedAt', async () => {
    const t = await mkTicket()
    await prisma.$executeRaw`UPDATE "Ticket" SET "updatedAt" = '2020-01-01' WHERE id = ${t.id}`
    await send(upd(U.mgrTg, '/public 已封禁来源 IP\n请观察', { replyTo: t.root }))
    const cs = await comments(t.id)
    expect(cs).toHaveLength(1)
    expect(cs[0]).toMatchObject({ content: '已封禁来源 IP\n请观察', isInternal: false, authorId: U.mgr })
    expect(h.notifications.filter((n) => n[0] === 'TICKET_COMMENTED')).toHaveLength(1)
    const row = await prisma.ticket.findUnique({ where: { id: t.id } })
    expect(row.updatedAt.getTime()).toBeGreaterThan(new Date('2021-01-01').getTime())
    expect(lastReply().text).toBe(`王主管 已对外回复 ${t.ticketNumber}`)
  })

  it('/public 没有内容：回用法', async () => {
    const t = await mkTicket()
    await send(upd(U.mgrTg, '/public', { replyTo: t.root }))
    expect(lastReply().text).toBe(CMD_MSG.publicUsage)
    expect(await comments(t.id)).toHaveLength(0)
  })
})

describe.skipIf(!hasDb)('状态命令', () => {
  it('/ack：处理人设为自己 + 转处理中，两条时间线都带来源', async () => {
    const t = await mkTicket({ status: 'TRIAGE' })
    const u = upd(U.l1Tg, '/ack', { replyTo: t.root })
    await send(u)
    const row = await prisma.ticket.findUnique({ where: { id: t.id } })
    expect(row).toMatchObject({ status: 'IN_PROGRESS', assigneeId: U.l1 })
    const origin = { source: 'telegram', chatId: CHAT, messageId: String(u.message.message_id) }
    const [assigned] = await timeline(t.id, 'ASSIGNED')
    expect(assigned).toMatchObject({ performedById: U.l1, metadata: expect.objectContaining({ ...origin, toAssigneeId: U.l1 }) })
    const [changed] = await timeline(t.id, 'STATUS_CHANGED')
    expect(changed).toMatchObject({ performedById: U.l1, performedByName: '小李', metadata: expect.objectContaining({ ...origin, from: 'TRIAGE', to: 'IN_PROGRESS' }) })
    // 审计：认领一条、状态变更一条（changeTicketStatus 写的），都带来源
    expect(h.audits.map((a) => [a.type, a.userId, a.metadata])).toEqual([
      ['TICKET_UPDATE', U.l1, origin],
      ['TICKET_STATUS', U.l1, origin],
    ])
    expect(h.notifications.some((n) => n[0] === 'TICKET_ASSIGNED' && n[1].assigneeId === U.l1)).toBe(true)
    expect(lastReply().text).toBe(`小李 已认领 ${t.ticketNumber}，状态：处理中`)
  })

  it('/ack 状态机不允许（已解决）：回原因，负责人也不动', async () => {
    const t = await mkTicket({ status: 'RESOLVED' })
    await send(upd(U.l1Tg, '/ack', { replyTo: t.root }))
    expect(lastReply().text).toBe('操作未执行：不能从「已解决」转为「处理中」')
    const row = await prisma.ticket.findUnique({ where: { id: t.id } })
    expect(row).toMatchObject({ status: 'RESOLVED', assigneeId: null })
  })

  it('/resolve 中文别名与大小写不敏感的码；确认消息带结案码中文名', async () => {
    const t1 = await mkTicket({ status: 'IN_PROGRESS' })
    await send(upd(U.mgrTg, '/resolve 误报 扫描器触发，已加白', { replyTo: t1.root }))
    expect(await prisma.ticket.findUnique({ where: { id: t1.id } })).toMatchObject({
      status: 'RESOLVED',
      closureCode: 'FALSE_POSITIVE',
      closureNote: '扫描器触发，已加白',
    })
    expect(lastReply().text).toBe(`王主管 已将 ${t1.ticketNumber} 标记为已解决（误报）`)
    // 状态通报钩子拿到操作人与结案信息
    const soc = await import('../../server/services/soc')
    await vi.waitFor(() =>
      expect(soc.socAfterTicketStatusChanged).toHaveBeenCalledWith(T.a, t1.id, 'IN_PROGRESS', 'RESOLVED', {
        actorUserId: U.mgr,
        actorName: '王主管',
        actorSource: 'telegram',
        reason: null,
        closureCode: 'FALSE_POSITIVE',
        closureNote: '扫描器触发，已加白',
        // 群里分析员写的结案说明：来源 user（客户群闭环通知据此不清洗）
        closureNoteSource: 'user',
      })
    )
    const [changed] = await timeline(t1.id, 'STATUS_CHANGED')
    expect(changed.metadata).toMatchObject({ source: 'telegram', closureCode: 'FALSE_POSITIVE' })

    const t2 = await mkTicket({ status: 'IN_PROGRESS' })
    await send(upd(U.mgrTg, '/resolve@SignalDeskBot benign_true_positive 授权渗透测试', { replyTo: t2.root }))
    expect((await prisma.ticket.findUnique({ where: { id: t2.id } })).closureCode).toBe('BENIGN_TRUE_POSITIVE')
  })

  it('/resolve 失败：结案码不对、系统码、缺说明、非法流转', async () => {
    const t = await mkTicket({ status: 'IN_PROGRESS' })
    await send(upd(U.mgrTg, '/resolve 胡说 xx', { replyTo: t.root }))
    expect(lastReply().text).toBe('操作未执行：' + CMD_MSG.badClosureCode)
    await send(upd(U.mgrTg, '/resolve AUTO_CLOSED xx', { replyTo: t.root }))
    expect(lastReply().text).toBe('操作未执行：' + CMD_MSG.badClosureCode)
    await send(upd(U.mgrTg, '/resolve FALSE_POSITIVE', { replyTo: t.root }))
    expect(lastReply().text).toBe(CMD_MSG.resolveUsage)
    await send(upd(U.mgrTg, '/resolve', { replyTo: t.root }))
    expect(lastReply().text).toBe(CMD_MSG.resolveUsage)
    expect((await prisma.ticket.findUnique({ where: { id: t.id } })).status).toBe('IN_PROGRESS')

    const closed = await mkTicket({ status: 'CLOSED' })
    await send(upd(U.mgrTg, '/resolve 误报 再结一次', { replyTo: closed.root }))
    expect(lastReply().text).toBe('操作未执行：不能从「已关闭」转为「已解决」')
  })

  it('/close：从处理中直接关闭', async () => {
    const t = await mkTicket({ status: 'IN_PROGRESS' })
    await send(upd(U.mgrTg, '/close DUPLICATE 与 TKT-1 重复', { replyTo: t.root }))
    expect(await prisma.ticket.findUnique({ where: { id: t.id } })).toMatchObject({ status: 'CLOSED', closureCode: 'DUPLICATE' })
    expect(lastReply().text).toBe(`王主管 已将 ${t.ticketNumber} 标记为已关闭（重复）`)
    await send(upd(U.mgrTg, '/close 重复', { replyTo: t.root }))
    expect(lastReply().text).toBe(CMD_MSG.closeUsage)
  })

  it('/reopen <原因>：已关闭 → 重新打开；缺原因回用法；非法流转回原因', async () => {
    const t = await mkTicket({ status: 'CLOSED' })
    await send(upd(U.mgrTg, '/reopen', { replyTo: t.root }))
    expect(lastReply().text).toBe(CMD_MSG.reopenUsage)
    await send(upd(U.mgrTg, '/reopen 同一主机又出现外联', { replyTo: t.root }))
    expect((await prisma.ticket.findUnique({ where: { id: t.id } })).status).toBe('REOPENED')
    expect(lastReply().text).toBe(`王主管 已重新打开 ${t.ticketNumber}`)
    const [changed] = await timeline(t.id, 'STATUS_CHANGED')
    expect(changed.metadata).toMatchObject({ source: 'telegram', reason: '同一主机又出现外联', to: 'REOPENED' })

    const fresh = await mkTicket({ status: 'NEW' })
    await send(upd(U.mgrTg, '/reopen 想重开', { replyTo: fresh.root }))
    expect(lastReply().text).toBe('操作未执行：不能从「新建」转为「重新打开」')
  })
})

describe.skipIf(!hasDb)('幂等与限流', () => {
  it('同一条 update 处理两遍（重投 / 换实例）：只写一次、只回一次', async () => {
    const t = await mkTicket()
    const u = upd(U.mgrTg, '只该出现一次', { replyTo: t.root })
    await send(u)
    await send(u)
    // 换一个 update_id 重投同一条消息（chat_id + message_id 不变）也一样
    await send({ ...u, update_id: updSeq++ })
    expect(await comments(t.id)).toHaveLength(1)
    expect(tg.of('setMessageReaction')).toHaveLength(1)

    const s = await mkTicket({ status: 'IN_PROGRESS' })
    const r = upd(U.mgrTg, '/resolve 误报 一次', { replyTo: s.root })
    await send(r)
    await send(r)
    expect(await timeline(s.id, 'STATUS_CHANGED')).toHaveLength(1)
  })

  it(`每人每分钟最多 N 条：超出只提示一次，之后静默`, async () => {
    const t = await mkTicket()
    // 钉住「这一分钟」，理由同下面的单群节流用例
    const now = vi.spyOn(Date, 'now').mockReturnValue(Math.floor(Date.now() / 60_000) * 60_000 + 1_000)
    try {
      for (let i = 0; i < RATE_LIMIT_PER_MIN + 3; i++) {
        await send(upd(U.l1Tg, `备注 ${i}`, { replyTo: t.root }))
      }
    } finally {
      now.mockRestore()
    }
    expect(await comments(t.id)).toHaveLength(RATE_LIMIT_PER_MIN)
    // 备注只打表情；文字回复只有那一句超限提示
    expect(tg.of('setMessageReaction')).toHaveLength(RATE_LIMIT_PER_MIN)
    expect(replies().map((r) => r.text)).toEqual([CMD_MSG.rateLimited])
    // 别人不受影响
    await send(upd(U.mgrTg, '主管的备注', { replyTo: t.root }))
    expect(await comments(t.id)).toHaveLength(RATE_LIMIT_PER_MIN + 1)
  })
})

describe.skipIf(!hasDb)('回复 bot 的任何一条消息都能定位工单', () => {
  it('回复状态进展（postToTicketThread 发的）与 bot 的确认消息', async () => {
    const t = await mkTicket()
    const registry = await import('../../server/services/soc/registry')
    const { telegramChatNotifier } = await import('../../server/services/soc/telegram/notifier')
    registry.setChatNotifier(telegramChatNotifier)
    await registry.getChatNotifier().postToTicketThread(T.a, t.id, { kind: 'process', text: '状态：新建 → 处理中' })
    const statusMsgId = tg.of('sendMessage')[0].params && (await prisma.chatBotMessage.findFirst({ where: { ticketId: t.id } })).messageId
    expect(statusMsgId).toBeTruthy()

    await send(upd(U.mgrTg, '/public 回复状态行的备注', { replyTo: Number(statusMsgId) }))
    expect((await comments(t.id)).map((c: any) => c.content)).toEqual(['回复状态行的备注'])

    // bot 回的确认也记下了：回复确认接着操作
    const rows = await prisma.chatBotMessage.findMany({ where: { ticketId: t.id }, orderBy: { createdAt: 'asc' } })
    expect(rows).toHaveLength(2)
    expect(rows[1]).toMatchObject({ tenantId: T.a, channelId: chA, chatId: CHAT })
    await send(upd(U.mgrTg, '/ack', { replyTo: Number(rows[1].messageId) }))
    expect((await prisma.ticket.findUnique({ where: { id: t.id } })).status).toBe('IN_PROGRESS')
  })

  it('别的渠道 / 租户记下的 bot 消息不认', async () => {
    const tb = await mkTicket({ tenantId: T.b, channelId: chB, chatId: CHAT_B })
    const mid = ++msgSeq
    await prisma.chatBotMessage.create({ data: { tenantId: T.b, channelId: chB, chatId: CHAT, messageId: String(mid), ticketId: tb.id } })
    await send(upd(U.mgrTg, '/ack', { replyTo: mid }))
    expect(lastReply().text).toBe(CMD_MSG.notOnCard)
  })

  it('保留期：bot 消息 90 天，群消息去重与开放接口幂等记录 30 天', async () => {
    const t = await mkTicket()
    const old = await prisma.chatBotMessage.create({
      data: { tenantId: T.a, channelId: chA, chatId: CHAT, messageId: String(++msgSeq), ticketId: t.id, createdAt: new Date(Date.now() - 91 * 86_400_000) },
    })
    const fresh = await prisma.chatBotMessage.create({
      data: { tenantId: T.a, channelId: chA, chatId: CHAT, messageId: String(++msgSeq), ticketId: t.id, createdAt: new Date(Date.now() - 89 * 86_400_000) },
    })
    // 同一把锁顺带清群消息去重（30 天）与开放接口幂等记录（30 天）
    const day = 86_400_000
    const mkInbound = (age: number) =>
      prisma.chatInboundMessage.create({
        data: { tenantId: T.a, channelType: 'TELEGRAM', chatId: CHAT, messageId: String(++msgSeq), createdAt: new Date(Date.now() - age * day) },
      })
    const mkIdem = (age: number) =>
      prisma.openCommentRequest.create({
        data: { tenantId: T.a, apiKeyId: 'k', dedupKey: `idem:${++msgSeq}`, ticketId: t.id, commentId: 'c', createdAt: new Date(Date.now() - age * day) },
      })
    const [inOld, inFresh, idOld, idFresh] = [await mkInbound(31), await mkInbound(29), await mkIdem(31), await mkIdem(29)]
    // 直接调清理本体，不去抢全局锁（并行的用例也会用到这把锁）
    const { purgeExpiredChatRecords } = await import('../../server/services/soc/telegram/bot-messages')
    await purgeExpiredChatRecords()
    expect(await prisma.chatBotMessage.findUnique({ where: { id: old.id } })).toBeNull()
    expect(await prisma.chatBotMessage.findUnique({ where: { id: fresh.id } })).not.toBeNull()
    expect(await prisma.chatInboundMessage.findUnique({ where: { id: inOld.id } })).toBeNull()
    expect(await prisma.chatInboundMessage.findUnique({ where: { id: inFresh.id } })).not.toBeNull()
    expect(await prisma.openCommentRequest.findUnique({ where: { id: idOld.id } })).toBeNull()
    expect(await prisma.openCommentRequest.findUnique({ where: { id: idFresh.id } })).not.toBeNull()
    await prisma.openCommentRequest.delete({ where: { id: idFresh.id } })
  })
})

describe.skipIf(!hasDb)('群消息量控制', () => {
  it('打表情失败：静默，不补发文字', async () => {
    const t = await mkTicket()
    tg.queue('setMessageReaction', { status: 400, body: { ok: false, error_code: 400, description: 'REACTION_INVALID' } })
    await send(upd(U.mgrTg, '备注', { replyTo: t.root }))
    expect(await comments(t.id)).toHaveLength(1)
    expect(replies()).toHaveLength(0)
  })

  it('「请在工单卡片下回复」同一个人 10 分钟只提示一次', async () => {
    await send(upd(U.mgrTg, '/ack', { replyTo: 999_999_998 }))
    await send(upd(U.mgrTg, '/resolve 误报 x', { replyTo: 999_999_998 }))
    await send(upd(U.l1Tg, '/ack', { replyTo: 999_999_998 }))
    expect(replies().map((r) => r.text)).toEqual([CMD_MSG.notOnCard, CMD_MSG.notOnCard])
  })

  it('单群命令回复每分钟最多 15 条；超出的不回但操作照常生效；工单通报不受限', async () => {
    const { CHAT_REPLY_PER_MIN, USER_REPLY_PER_MIN } = await import('../../server/services/soc/telegram/throttle')
    const t = await mkTicket()
    const people = [U.mgrTg, U.l1Tg, U.l1OtherTg, U.l2Tg]
    // 钉住「这一分钟」：循环跨过整分钟边界时窗口会换新，计数就不准了
    const now = vi.spyOn(Date, 'now').mockReturnValue(Math.floor(Date.now() / 60_000) * 60_000 + 1_000)
    try {
      // 4 人 × 5 条 = 20 条，每个人都没超自己的额度，群额度先到
      for (let i = 0; i < people.length * USER_REPLY_PER_MIN; i++) {
        await send(upd(people[i % people.length], `/public 第 ${i} 条`, { replyTo: t.root }))
      }
    } finally {
      now.mockRestore()
    }
    expect(await comments(t.id)).toHaveLength(people.length * USER_REPLY_PER_MIN)
    expect(replies()).toHaveLength(CHAT_REPLY_PER_MIN)
    // 状态通报等走 postToTicketThread，不受这层限制
    const registry = await import('../../server/services/soc/registry')
    const { telegramChatNotifier } = await import('../../server/services/soc/telegram/notifier')
    registry.setChatNotifier(telegramChatNotifier)
    expect(await registry.getChatNotifier().postToTicketThread(T.a, t.id, { kind: 'process', text: '状态：新建 → 处理中' })).toBe(true)
    expect(replies()).toHaveLength(CHAT_REPLY_PER_MIN + 1)
  })
})

describe.skipIf(!hasDb)('回复额度不能被一个人耗光', () => {
  const setPaused = vi.fn(async () => {})

  it('每人每分钟 5 条，超出的不回、也不占群额度', async () => {
    const t = await mkTicket()
    const now = vi.spyOn(Date, 'now').mockReturnValue(Math.floor(Date.now() / 60_000) * 60_000 + 2_000)
    try {
      for (let i = 0; i < 12; i++) await send(upd(U.l1Tg, `/public 刷 ${i}`, { replyTo: t.root }))
      expect(replies()).toHaveLength(5)
      // 群里还剩 10 条额度：另一个人照常收到回复
      for (let i = 0; i < 5; i++) await send(upd(U.mgrTg, `/public 正常 ${i}`, { replyTo: t.root }))
      expect(replies()).toHaveLength(10)
    } finally {
      now.mockRestore()
    }
  })

  it('一个人刷 /status 不影响另一个人的 /ai_pause 回执；群额度被耗尽时总开关回执照样发', async () => {
    const registry = await import('../../server/services/soc/registry')
    registry.setKillSwitch({ setPaused, isPaused: async () => false })
    for (let i = 0; i < 15; i++) await send(upd(U.unboundTg, '/status'))
    // /status 按人节流：同一个人 10 分钟只答一次
    expect(replies()).toHaveLength(1)
    await send(upd(U.mgrTg, '/ai_pause'))
    expect(lastReply().text).toBe('已暂停全部自动处置（王主管）。调查照常进行。')

    // 把这一分钟的群额度直接打满：回执是 essential，不走额度
    const minute = Math.floor(Date.now() / 60_000)
    await redis.set(`soc:tg:chat-reply:${CHAT}:${minute}`, '999', 'EX', 120)
    await redis.set(`soc:tg:chat-reply:${CHAT}:${minute + 1}`, '999', 'EX', 180)
    await send(upd(U.mgrTg, '/ai_resume'))
    expect(lastReply().text).toBe('已恢复自动处置（王主管）。')
    expect(setPaused).toHaveBeenCalledTimes(2)
  })

  it('/status：已绑定的人每分钟一次（60 秒后又能问），未绑定的 10 分钟一次', async () => {
    await send(upd(U.mgrTg, '/status'))
    await send(upd(U.mgrTg, '/status'))
    expect(replies()).toHaveLength(1)
    expect(lastReply().text).toMatch(/^值班模式：/)
    expect(await redis.ttl(`soc:tg:status:${T.a}:${U.mgrTg}`)).toBeLessThanOrEqual(60)
    // 模拟过了一分钟：独立的 status 键到期
    await redis.del(`soc:tg:status:${T.a}:${U.mgrTg}`)
    await send(upd(U.mgrTg, '/status'))
    expect(replies()).toHaveLength(2)
    // 未绑定的人：hintOnce，删掉 status 键也不会再答
    await send(upd(U.unboundTg, '/status'))
    await redis.del(`soc:tg:status:${T.a}:${U.unboundTg}`)
    await send(upd(U.unboundTg, '/status'))
    expect(replies()).toHaveLength(3)
    expect(await redis.exists(`soc:tg:hint:status:${T.a}:${U.unboundTg}`)).toBe(1)
  })

  it('不带参数的 /bind：用法提示按人节流', async () => {
    for (let i = 0; i < 4; i++) await send(upd(U.unboundTg, '/bind'))
    expect(replies().map((r) => r.text)).toEqual([MSG.bindUsage])
  })
})

describe.skipIf(!hasDb)('/ack 指派成功但状态变更失败', () => {
  it('回「已指派给你，但状态未变更：…」', async () => {
    const t = await mkTicket({ status: 'TRIAGE' })
    h.forceConflict = true
    try {
      await send(upd(U.l1Tg, '/ack', { replyTo: t.root }))
    } finally {
      h.forceConflict = false
    }
    expect(lastReply().text).toBe('已指派给你，但状态未变更：工单状态已被其他人变更，请刷新后重试')
    expect(await prisma.ticket.findUnique({ where: { id: t.id } })).toMatchObject({ status: 'TRIAGE', assigneeId: U.l1 })
  })
})

describe.skipIf(!hasDb)('/ask 追问', () => {
  it('记一条 PENDING 追问并回短编号；时间线与审计带来源；同一人同一单最多 3 条', async () => {
    const t = await mkTicket()
    const u = upd(U.mgrTg, '/ask 这台主机过去 24 小时\n还连过哪些 IP？', { replyTo: t.root })
    await send(u)
    const [f] = await prisma.ticketFollowup.findMany({ where: { ticketId: t.id } })
    expect(f).toMatchObject({
      tenantId: T.a,
      question: '这台主机过去 24 小时\n还连过哪些 IP？',
      requesterUserId: U.mgr,
      requesterName: '王主管',
      chatId: CHAT,
      messageId: String(u.message.message_id),
      status: 'PENDING',
      commentId: null,
    })
    // 只回受理编号与提示：不发「AI 调查中」这类过程话
    expect(lastReply().text).toBe(`已记下追问 #${f.id.slice(-8)}\n${CMD_MSG.askHint}`)
    expect(lastReply().text).not.toMatch(/\bAI\b|调查中/)
    expect(CMD_MSG.askHint).toBe('追问请用 IP 或告警里已有的对象指代，避免写新的账号名 / 主机名（这些不会脱敏）。')
    // 英文版在服务端翻译表里
    const { toEnglish } = await import('../../server/lib/messages')
    expect(toEnglish(CMD_MSG.askHint)).toBe(
      'Refer to things by IP or by objects already in the alert; avoid typing new account or host names (those are not masked).'
    )
    const [tl] = await timeline(t.id, 'AI_FOLLOWUP_REQUESTED')
    expect(tl).toMatchObject({ performedById: U.mgr, metadata: { followupId: f.id, source: 'telegram', chatId: CHAT, messageId: String(u.message.message_id) } })
    expect(h.audits[0]).toMatchObject({ userId: U.mgr, metadata: { followupId: f.id, source: 'telegram' } })

    await send(upd(U.mgrTg, '/ask 第二问', { replyTo: t.root }))
    await send(upd(U.mgrTg, '/ask 第三问', { replyTo: t.root }))
    await send(upd(U.mgrTg, '/ask 第四问', { replyTo: t.root }))
    expect(lastReply().text).toBe(CMD_MSG.askLimit)
    expect(await prisma.ticketFollowup.count({ where: { ticketId: t.id } })).toBe(3)
    // 别人不占这个名额
    await send(upd(U.l1Tg, '/ask 我也问一个', { replyTo: t.root }))
    expect(await prisma.ticketFollowup.count({ where: { ticketId: t.id } })).toBe(4)
    // 有一条结束了就又能问
    await prisma.ticketFollowup.updateMany({ where: { id: f.id }, data: { status: 'DONE' } })
    await send(upd(U.mgrTg, '/ask 第四问', { replyTo: t.root }))
    expect(await prisma.ticketFollowup.count({ where: { ticketId: t.id, requesterUserId: U.mgr } })).toBe(4)
  })

  it('/ask 没有问题：回用法', async () => {
    const t = await mkTicket()
    await send(upd(U.mgrTg, '/ask', { replyTo: t.root }))
    expect(lastReply().text).toBe(CMD_MSG.askUsage)
    expect(await prisma.ticketFollowup.count({ where: { ticketId: t.id } })).toBe(0)
  })
})
