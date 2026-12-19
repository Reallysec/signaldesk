// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * Telegram 渠道角色：notify（客户群，客户能看到）与 interactive（内部值班群）。按「给谁看」分工，
 * 飞书样式卡片、状态变化原地编辑：
 *   - 客户群只有：一张卡片（之后只编辑它）+ 两种回复句（「✅ TKT 已闭环」，RESOLVED→CLOSED 只一次；「TKT 重新处理中」）
 *   - 值班群：卡片带研判与 URL 按钮，状态变化编辑卡片并回复带操作人的短消息；又触发、处理过程、值班呼叫与交接班照常
 *   - 静默流转（silent）两类群都不改卡、不回复
 * 入站：notify 群里的命令、回复、按钮回调一律不处理、不回任何东西
 * 全部走假 Prisma / 假 Redis / 假 fetch。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'
process.env.WEBSITE_DOMAIN = 'https://sd.example.com'

vi.mock('../../server/lib/prisma', async () => ({ prisma: (await import('./soc-telegram-fakes')).db }))
vi.mock('../../server/lib/redis', async () => {
  const f = await import('./soc-telegram-fakes')
  return { getRedisConnection: () => f.redis }
})
vi.mock('../../server/lib/logger', () => {
  const noop = () => {}
  return { logger: { info: noop, warn: noop, error: noop, debug: noop } }
})

const f = await import('./soc-telegram-fakes')
const { db, tg, fakeFetch, resetDb, redis, TOKEN } = f
const { tgDeps } = await import('../../server/services/soc/telegram/api')
const { encryptSecret } = await import('../../server/lib/secret-box')
const registry = await import('../../server/services/soc/registry')
const { telegramModule } = await import('../../server/services/soc/telegram')
const { handleUpdate } = await import('../../server/services/soc/telegram/inbound')
const { listAllTelegramChannels } = await import('../../server/services/soc/telegram/channels')
const { channelAccepts, isNotifyOnlyChannel, telegramConfigSchema } = await import('../../server/services/soc/telegram/config')

tgDeps.fetch = fakeFetch as unknown as typeof fetch
tgDeps.sleep = async () => {}

const TENANT = 'tenant-a'
const CHAT_I = '-1001111111111' // 值班群
const CHAT_N = '-1002222222222' // 告警群

function seed() {
  db.tenant.rows.push({ id: TENANT, settings: { aiSoc: { mode: 'LIVE' } } })
  for (const [id, chatId, role] of [
    ['ch-i', CHAT_I, undefined],
    ['ch-n', CHAT_N, 'notify'],
  ] as const) {
    db.notificationChannel.rows.push({
      id,
      tenantId: TENANT,
      name: id,
      type: 'TELEGRAM',
      enabled: true,
      createdAt: new Date(id === 'ch-i' ? 1 : 2),
      config: { chatId, forumTopics: false, ...(role ? { role } : {}), secret: encryptSecret(TOKEN) },
    })
  }
  db.ticket.rows.push({ id: 'tk1', tenantId: TENANT, ticketNumber: 'TKT-202611-000123', title: '可疑登录', priority: 'P2', isDeleted: false, assignee: { name: '小李' } })
  db.alert.rows.push({
    id: 'al1',
    tenantId: TENANT,
    ticketId: 'tk1',
    createdAt: new Date(),
    title: '可疑登录',
    ruleName: 'Brute Force',
    severity: 'HIGH',
    usernames: ['alice'],
    sourceIps: ['10.0.0.1'],
    rawPayload: { results_link: 'https://splunk.example.com/app/search/@go?sid=scheduler__abc&q="x"' },
    aiInsight: null,
    alertTime: new Date('2026-11-04T00:00:00Z'),
    occurrenceCount: 3,
  })
  db.chatIdentity.rows.push({ id: 'i1', tenantId: TENANT, channelType: 'TELEGRAM', externalUserId: '4242', userId: 'u1' })
  db.user.rows.push({ id: 'u1', tenantId: TENANT, name: '王主管', role: 'SOC_MANAGER', isActive: true, status: 'ACTIVE', isDeleted: false })
}

const sentTo = () => tg.of('sendMessage').map((c) => c.params.chat_id)
const roots = () => Object.fromEntries(db.chatThread.rows.map((r: any) => [r.externalChatId, Number(r.rootMessageId)]))

beforeEach(async () => {
  resetDb()
  redis.store.clear()
  tg.reset()
  registry.resetRegistry()
  telegramModule.register?.()
  seed()
  // 建单：两种渠道都开卡片
  await telegramModule.onTicketCreated!(TENANT, 'tk1')
})

/** 卡片里的符号与分隔（源码里不放 emoji 与不可见字符） */
const K = {
  P2: String.fromCodePoint(0x1f7e0),
  CLOSED: String.fromCodePoint(0x1f7e2),
  WORKING: String.fromCodePoint(0x1f504),
  DONE: String.fromCodePoint(0x2705),
  RULE: String.fromCharCode(0x2501).repeat(14),
  SEP: String.fromCharCode(0x3000),
}
const N = 'TKT-202611-000123'
const hook = (...args: Parameters<NonNullable<typeof telegramModule.onTicketStatusChanged>>) => telegramModule.onTicketStatusChanged!(...args)
const d = (o: Record<string, unknown> = {}) => ({ actorUserId: 'u1', actorName: '王主管', reason: null, closureCode: null, closureNote: null, ...o })
const setTicket = (o: Record<string, unknown>) => Object.assign(db.ticket.rows[0], o)
/** 发到某个群的全部调用（方法 + 文本） */
const callsTo = (chat: string) => tg.calls.filter((c) => c.params.chat_id === chat)
const repliesTo = (chat: string) => callsTo(chat).filter((c) => c.method === 'sendMessage').map((c) => c.params.text as string)
const lastEditTo = (chat: string) => callsTo(chat).filter((c) => c.method === 'editMessageText').at(-1)?.params.text as string | undefined

describe('出站：按「给谁看」分工（飞书样式卡片）', () => {
  it('建单：两个群各一张 HTML 卡片；值班群带研判与「查看工单」「打开 Splunk」按钮，客户群不带', () => {
    const [staff, customer] = tg.of('sendMessage')
    expect(staff.params.chat_id).toBe(CHAT_I)
    expect(staff.params.parse_mode).toBe('HTML')
    expect(staff.params.reply_markup).toEqual({
      inline_keyboard: [
        [
          { text: '查看工单', url: 'https://sd.example.com/tickets/tk1' },
          { text: '打开 Splunk', url: 'https://splunk.example.com/app/search/@go?sid=scheduler__abc&q=%22x%22' },
        ],
      ],
    })
    expect(customer.params.chat_id).toBe(CHAT_N)
    expect(customer.params.parse_mode).toBe('HTML')
    expect(customer.params.reply_markup).toBeUndefined()
    expect(customer.params.text.split('\n')).toEqual([
      `${K.P2} <b>安全告警 · P2</b>`,
      K.RULE,
      '<b>Brute Force</b>',
      `工单${K.SEP}${N}`,
      `来源${K.SEP}10.0.0.1`,
      `状态${K.SEP}${K.WORKING} 处理中`,
    ])
    // 两个群都记下可编辑的卡片
    expect(db.chatThread.rows.every((r: any) => r.cardMessageId && r.cardMessageId === r.rootMessageId)).toBe(true)
  })

  it.each([
    ['lifecycle', [CHAT_N]],
    ['status', [CHAT_I]],
    ['retrigger', [CHAT_I]],
    ['process', [CHAT_I]],
    [undefined, [CHAT_I]],
  ] as const)('postToTicketThread kind=%s → %j', async (kind, expected) => {
    tg.reset()
    await registry.getChatNotifier().postToTicketThread(TENANT, 'tk1', { kind: kind as any, text: 'x' })
    expect(sentTo()).toEqual(expected)
    const r = roots()
    for (const c of tg.of('sendMessage')) expect(c.params.reply_parameters.message_id).toBe(r[c.params.chat_id])
  })

  it('客户群白名单：整个生命周期里只有卡片编辑与两种回复句（✅ 已闭环 / 重新处理中）；处理中只改卡不发消息；RESOLVED→CLOSED 只回复一次', async () => {
    const chat = registry.getChatNotifier()
    setTicket({ status: 'TRIAGE' })
    await hook(TENANT, 'tk1', 'NEW', 'TRIAGE', d())
    setTicket({ status: 'IN_PROGRESS' })
    await hook(TENANT, 'tk1', 'TRIAGE', 'IN_PROGRESS', d())
    setTicket({ status: 'PENDING' })
    await hook(TENANT, 'tk1', 'IN_PROGRESS', 'PENDING', d())
    setTicket({ status: 'IN_PROGRESS' })
    await hook(TENANT, 'tk1', 'PENDING', 'IN_PROGRESS', d())
    // 其他一切出站：调查结果、追问回答、评论、审批、又触发、值班呼叫
    await chat.refreshTicketCards!(TENANT, 'tk1', 'interactive')
    await chat.postToTicketThread(TENANT, 'tk1', { kind: 'process', parseMode: 'HTML', text: '判断为真实攻击：…' })
    await chat.postToTicketThread(TENANT, 'tk1', { kind: 'process', text: '需要审批：封禁 10.0.0.1', buttons: [[{ text: '批准', data: 'act:approve:a1' }]] })
    await chat.postToChannels!(TENANT, { kind: 'process', text: '[值班呼叫]' })
    await telegramModule.onAlertLinked!(TENANT, 'tk1', 'al1')
    setTicket({ status: 'RESOLVED', closureCode: 'FALSE_POSITIVE', closureNote: '内部扫描器触发。已加白。', closureNoteSource: 'user' })
    await hook(TENANT, 'tk1', 'IN_PROGRESS', 'RESOLVED', d({ closureCode: 'FALSE_POSITIVE' }))
    setTicket({ status: 'CLOSED' })
    await hook(TENANT, 'tk1', 'RESOLVED', 'CLOSED', d({ closureCode: 'FALSE_POSITIVE' }))
    setTicket({ status: 'REOPENED', closureCode: null, closureNote: null, closureNoteSource: null })
    await hook(TENANT, 'tk1', 'CLOSED', 'REOPENED', d({ reason: '同主机又外联' }))
    setTicket({ status: 'IN_PROGRESS' })
    await hook(TENANT, 'tk1', 'REOPENED', 'IN_PROGRESS', d())
    setTicket({ status: 'RESOLVED', closureCode: 'TRUE_POSITIVE' })
    await hook(TENANT, 'tk1', 'IN_PROGRESS', 'RESOLVED', d({ closureCode: 'TRUE_POSITIVE' }))

    const toCustomer = callsTo(CHAT_N)
    expect(new Set(toCustomer.map((c) => c.method))).toEqual(new Set(['sendMessage', 'editMessageText']))
    expect(repliesTo(CHAT_N).slice(1)).toEqual([`${K.DONE} ${N} 已闭环`, `${N} 重新处理中`, `${K.DONE} ${N} 已闭环`])
    // 回复都挂在卡片下
    const card = Number(db.chatThread.rows.find((r: any) => r.externalChatId === CHAT_N).cardMessageId)
    for (const c of toCustomer.filter((c) => c.method === 'sendMessage').slice(1)) expect(c.params.reply_parameters.message_id).toBe(card)
    // 编辑的都是同一张卡，内容只有卡片模板：没有链接、按钮、操作人、研判、内部 id
    for (const c of toCustomer.filter((c) => c.method === 'editMessageText')) {
      expect(c.params.message_id).toBe(card)
      expect(c.params.reply_markup).toEqual({ inline_keyboard: [] })
      expect(c.params.text).not.toMatch(/https?:|王主管|小李|研判|建议|待补充|tk1|al1/)
    }
    expect(lastEditTo(CHAT_N)!.split('\n')).toEqual([
      `${K.CLOSED} <b>安全告警 · 已闭环</b>`,
      K.RULE,
      '<b>Brute Force</b>',
      `工单${K.SEP}${N}`,
      `结论${K.SEP}已处置的攻击`,
      `状态${K.SEP}${K.DONE} 告警与工单已关闭`,
    ])
  })

  it('值班群：编辑卡片并回复带操作人的短消息；客户群同一次流转只改卡不回复', async () => {
    tg.reset()
    setTicket({ status: 'IN_PROGRESS' })
    await hook(TENANT, 'tk1', 'NEW', 'IN_PROGRESS', d())
    expect(callsTo(CHAT_I).map((c) => [c.method, c.params.text.split('\n').at(-1)])).toEqual([
      ['editMessageText', `状态${K.SEP}${K.WORKING} 处理中`],
      ['sendMessage', '王主管 已认领'],
    ])
    expect(callsTo(CHAT_N).map((c) => c.method)).toEqual(['editMessageText'])
    tg.reset()
    setTicket({ status: 'RESOLVED', closureCode: 'AUTO_RECOVERED' })
    await hook(TENANT, 'tk1', 'IN_PROGRESS', 'RESOLVED', d({ actorUserId: null, actorName: 'SignalDesk', closureCode: 'AUTO_RECOVERED' }))
    expect(repliesTo(CHAT_I)).toEqual(['服务台 已解决：告警已恢复'])
    expect(repliesTo(CHAT_N)).toEqual([`${K.DONE} ${N} 已闭环`])
  })

  it('静默流转：那一次两类群都不改卡、不回复；之后人工关单客户群卡片改成已闭环但不回复；再重开就改回并回复「重新处理中」（第九轮 M2）', async () => {
    tg.reset()
    setTicket({ status: 'RESOLVED', closureCode: 'NO_ACTION_NEEDED', closureNote: '历史告警批量清理。', closureNoteSource: 'open_api' })
    await hook(TENANT, 'tk1', 'IN_PROGRESS', 'RESOLVED', d({ actorUserId: null, actorSource: 'open_api', closureCode: 'NO_ACTION_NEEDED', silent: true }))
    expect(tg.calls).toEqual([])
    // 静默之后的重渲染（如调查结果）不会把静默闭环露给客户
    await registry.getChatNotifier().refreshTicketCards!(TENANT, 'tk1')
    expect(lastEditTo(CHAT_N)).toContain(`状态${K.SEP}${K.WORKING} 处理中`)
    // 人工 RESOLVED→CLOSED：客户群卡片改成已闭环，不回复；值班群照常改卡并回复
    setTicket({ status: 'CLOSED' })
    await hook(TENANT, 'tk1', 'RESOLVED', 'CLOSED', d({ closureCode: 'NO_ACTION_NEEDED' }))
    expect(repliesTo(CHAT_N)).toEqual([])
    expect(lastEditTo(CHAT_N)!.split('\n')[0]).toBe(`${K.CLOSED} <b>安全告警 · 已闭环</b>`)
    expect(lastEditTo(CHAT_N)).toContain(`结论${K.SEP}无需处理（历史告警批量清理）`)
    expect(repliesTo(CHAT_I)).toEqual(['王主管 已关闭'])
    // 重开：客户已经看过闭环卡片，卡片改回、回复「重新处理中」
    setTicket({ status: 'REOPENED', closureCode: null, closureNote: null, closureNoteSource: null })
    await hook(TENANT, 'tk1', 'CLOSED', 'REOPENED', d({ reason: '误关' }))
    expect(repliesTo(CHAT_N)).toEqual([`${N} 重新处理中`])
    expect(lastEditTo(CHAT_N)).toContain(`状态${K.SEP}${K.WORKING} 重新处理中`)
    // 重开后再正常闭环：照常回复
    setTicket({ status: 'RESOLVED', closureCode: 'TRUE_POSITIVE', closureNote: '已封禁来源 IP。', closureNoteSource: 'user' })
    await hook(TENANT, 'tk1', 'REOPENED', 'RESOLVED', d({ closureCode: 'TRUE_POSITIVE' }))
    expect(repliesTo(CHAT_N)).toEqual([`${N} 重新处理中`, `${K.DONE} ${N} 已闭环`])
    expect(lastEditTo(CHAT_N)).toContain(`结论${K.SEP}已处置的攻击（已封禁来源 IP）`)
  })

  it('静默结案后直接重开（中间没有非静默终态）：客户没见过闭环，不发「重新处理中」', async () => {
    tg.reset()
    setTicket({ status: 'RESOLVED', closureCode: 'NO_ACTION_NEEDED' })
    await hook(TENANT, 'tk1', 'IN_PROGRESS', 'RESOLVED', d({ closureCode: 'NO_ACTION_NEEDED', silent: true }))
    setTicket({ status: 'REOPENED', closureCode: null })
    await hook(TENANT, 'tk1', 'RESOLVED', 'REOPENED', d())
    expect(repliesTo(CHAT_N)).toEqual([])
  })

  it('客户群的旧单（1.2.3 之前的旧卡，没有可编辑记录）：一批逐个结案，客户群一条都不收；值班群照常补发', async () => {
    // 三张旧单：都有旧根消息、没有 cardMessageId
    for (const n of [2, 3, 4]) {
      db.ticket.rows.push({ id: `tk${n}`, tenantId: TENANT, ticketNumber: `TKT-OLD-${n}`, title: '旧单', priority: 'P3', isDeleted: false, status: 'IN_PROGRESS' })
      for (const [ch, chat] of [['ch-i', CHAT_I], ['ch-n', CHAT_N]] as const) {
        db.chatThread.rows.push({ id: `th-old-${n}-${ch}`, tenantId: TENANT, ticketId: `tk${n}`, channelId: ch, externalChatId: chat, externalThreadId: null, rootMessageId: String(500 + n), sharedThreadId: null, cardMessageId: null, closedAt: null })
      }
    }
    tg.reset()
    for (const n of [2, 3, 4]) {
      Object.assign(db.ticket.rows.find((r: any) => r.id === `tk${n}`), { status: 'RESOLVED', closureCode: 'FALSE_POSITIVE' })
      await hook(TENANT, `tk${n}`, 'IN_PROGRESS', 'RESOLVED', d({ closureCode: 'FALSE_POSITIVE' }))
      Object.assign(db.ticket.rows.find((r: any) => r.id === `tk${n}`), { status: 'CLOSED' })
      await hook(TENANT, `tk${n}`, 'RESOLVED', 'CLOSED', d({ closureCode: 'FALSE_POSITIVE' }))
    }
    expect(callsTo(CHAT_N)).toHaveLength(0)
    // 值班群：每张旧单补发一张新卡（第一次）+ 两句状态回复
    expect(repliesTo(CHAT_I).filter((t) => t.includes('安全告警'))).toHaveLength(3)
    expect(repliesTo(CHAT_I).filter((t) => t === '王主管 已关闭')).toHaveLength(3)
  })

  it('结论按结案说明的来源清洗：open_api / 没有来源（存量）清洗，user 原样取第一句；人写机器写都去掉本单内部 id', async () => {
    const conclusion = () => lastEditTo(CHAT_N)!.split('\n').find((l) => l.startsWith('结论'))
    setTicket({ status: 'RESOLVED', closureCode: 'FALSE_POSITIVE', closureNote: '经AI分析为扫描器。扫描器 10.0.0.9 触发。', closureNoteSource: 'open_api' })
    await hook(TENANT, 'tk1', 'IN_PROGRESS', 'RESOLVED', d({ closureCode: 'FALSE_POSITIVE' }))
    expect(conclusion()).toBe(`结论${K.SEP}误报（扫描器 10.0.0.9 触发）`)
    setTicket({ closureNote: '作为 AI 助手仅供参考。', closureNoteSource: null })
    await registry.getChatNotifier().refreshTicketCards!(TENANT, 'tk1')
    expect(conclusion()).toBe(`结论${K.SEP}误报`)
    setTicket({ closureNote: '我核对了 al1 与 tk1，是扫描器。', closureNoteSource: 'user' })
    await registry.getChatNotifier().refreshTicketCards!(TENANT, 'tk1')
    expect(conclusion()).toBe(`结论${K.SEP}误报（我核对了与，是扫描器）`)
  })

  it('乱序：闭环的钩子先到、处理中后到 —— 卡片按库里最新状态仍是已闭环，客户群也不多发消息', async () => {
    tg.reset()
    setTicket({ status: 'RESOLVED', closureCode: 'OPS_RESOLVED' })
    await hook(TENANT, 'tk1', 'IN_PROGRESS', 'RESOLVED', d({ closureCode: 'OPS_RESOLVED' }))
    await hook(TENANT, 'tk1', 'NEW', 'IN_PROGRESS', d())
    expect(repliesTo(CHAT_N)).toEqual([`${K.DONE} ${N} 已闭环`])
    expect(lastEditTo(CHAT_N)!.split('\n')[0]).toBe(`${K.CLOSED} <b>安全告警 · 已闭环</b>`)
  })

  it('存量单（ChatThread 上没有这几列的值）：闭环回复只发一次', async () => {
    for (const r of db.chatThread.rows as any[]) {
      delete r.notifiedInProgressAt
      delete r.notifiedClosedAt
      // notifiedClosedSilent 在库里带默认 false，存量行迁移后就是 false
      r.notifiedClosedSilent = false
    }
    tg.reset()
    setTicket({ status: 'RESOLVED', closureCode: 'DUPLICATE' })
    await hook(TENANT, 'tk1', 'IN_PROGRESS', 'RESOLVED', d({ closureCode: 'DUPLICATE' }))
    setTicket({ status: 'CLOSED' })
    await hook(TENANT, 'tk1', 'RESOLVED', 'CLOSED', d({ closureCode: 'DUPLICATE' }))
    expect(repliesTo(CHAT_N)).toEqual([`${K.DONE} ${N} 已闭环`])
    expect(lastEditTo(CHAT_N)).toContain(`结论${K.SEP}与已有工单合并`)
  })

  it('值班呼叫、交接班（postToChannels）只发交互渠道', async () => {
    tg.reset()
    await registry.getChatNotifier().postToChannels!(TENANT, { kind: 'process', text: '交接班' })
    expect(sentTo()).toEqual([CHAT_I])
  })

  it('channelAccepts / isNotifyOnlyChannel / 默认角色', () => {
    expect(channelAccepts('interactive', 'process')).toBe(true)
    expect(channelAccepts('interactive', 'status')).toBe(true)
    expect(channelAccepts('interactive', 'lifecycle')).toBe(false)
    for (const k of ['process', 'status', 'retrigger', undefined] as const) expect(channelAccepts('notify', k)).toBe(false)
    expect(channelAccepts('notify', 'lifecycle')).toBe(true)
    expect(isNotifyOnlyChannel({ type: 'TELEGRAM', config: { role: 'notify' } })).toBe(true)
    expect(isNotifyOnlyChannel({ type: 'TELEGRAM', config: {} })).toBe(false)
    expect(isNotifyOnlyChannel({ type: 'WEBHOOK', config: { role: 'notify' } })).toBe(false)
    // 存量渠道没有 role 键：按 interactive
    expect(telegramConfigSchema.parse({ chatId: CHAT_I, secret: 'x' }).role).toBe('interactive')
    expect(telegramConfigSchema.safeParse({ chatId: CHAT_I, secret: 'x', role: 'boss' }).success).toBe(false)
  })
})

describe('入站：仅通知的群一律忽略', () => {
  async function ctx() {
    return { token: TOKEN, botUsername: 'SignalDeskBot', channels: await listAllTelegramChannels() }
  }
  let seq = 1
  const msg = (chat: string, text: string, replyTo?: number) => ({
    update_id: seq++,
    message: {
      message_id: 7000 + seq,
      chat: { id: Number(chat), type: 'supergroup' },
      from: { id: 4242, first_name: 'Tg' },
      text,
      ...(replyTo ? { reply_to_message: { message_id: replyTo, chat: { id: Number(chat), type: 'supergroup' } } } : {}),
    },
  })

  it('命令、回复卡片、未绑定的人、按钮回调：不处理、不回任何消息、不打表情、不写库', async () => {
    tg.reset()
    const root = roots()[CHAT_N]
    const before = { inbound: db.chatIdentity.rows.length }
    for (const u of [
      msg(CHAT_N, '/status'),
      msg(CHAT_N, '/bind'),
      msg(CHAT_N, '/ai_pause'),
      msg(CHAT_N, '/ack', root),
      msg(CHAT_N, '回复卡片的备注', root),
      msg(CHAT_N, '/ack', 999),
    ]) {
      await handleUpdate(await ctx(), u)
    }
    await handleUpdate(await ctx(), {
      update_id: seq++,
      callback_query: { id: 'cb1', from: { id: 4242 }, data: 'act:approve:act_1', message: { message_id: root, chat: { id: Number(CHAT_N), type: 'supergroup' } } },
    })
    expect(tg.calls).toEqual([])
    expect(db.chatIdentity.rows.length).toBe(before.inbound)
  })

  it('同样的 /status 在交互群照常回复', async () => {
    tg.reset()
    await handleUpdate(await ctx(), msg(CHAT_I, '/status'))
    expect(sentTo()).toEqual([CHAT_I])
  })
})
