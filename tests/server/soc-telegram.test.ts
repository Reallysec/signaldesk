// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * Telegram 渠道：话题通报、ChatNotifier、429 退避、失败不抛、事件通知投递。
 * 全部走假 fetch / 假 Prisma / 假 Redis，不连真实 Telegram。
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
const { db, tg, fakeFetch, resetDb, TOKEN } = f
const { tgDeps, tgCall } = await import('../../server/services/soc/telegram/api')
const { encryptSecret } = await import('../../server/lib/secret-box')
const registry = await import('../../server/services/soc/registry')
const { telegramModule } = await import('../../server/services/soc/telegram')
const { dispatchWebhook, isWebhookChannelType } = await import('../../server/services/webhook-notify')
const { logger } = await import('../../server/lib/logger')
const { telegramConfigSchema, telegramWebhookUrl, parseTelegramWebhookUrl, TOPIC_ISSUE } = await import(
  '../../server/services/soc/telegram/config'
)

tgDeps.fetch = fakeFetch as unknown as typeof fetch
const sleeps: number[] = []
tgDeps.sleep = async (ms: number) => {
  sleeps.push(ms)
}

/** 卡片里的符号与分隔（源码里不放 emoji 与不可见字符） */
const C = {
  P2: String.fromCodePoint(0x1f7e0),
  CLOSED: String.fromCodePoint(0x1f7e2),
  WORKING: String.fromCodePoint(0x1f504),
  DONE: String.fromCodePoint(0x2705),
  RULE: String.fromCharCode(0x2501).repeat(14),
  SEP: String.fromCharCode(0x3000),
}
/** 第一条线程上记的卡片 message_id */
const rootOf = () => Number(db.chatThread.rows[0].cardMessageId)
/** 状态钩子的 detail（人操作） */
const byUser = (o: Record<string, unknown> = {}) => ({ actorUserId: 'u1', actorName: '王主管', reason: null, closureCode: null, closureNote: null, ...o })
/** 模拟工单状态已改（卡片按库里的最新状态重渲染） */
const setTicket = (o: Record<string, unknown>) => Object.assign(db.ticket.rows[0], o)

const TENANT = 'tenant-a'
const CHAT = '-1001234567890'

function seedChannel(
  opts: { forumTopics?: boolean; topicThreadId?: number; tenantId?: string; chatId?: string; enabled?: boolean } = {}
) {
  db.notificationChannel.rows.push({
    id: `ch-${db.notificationChannel.rows.length + 1}`,
    tenantId: opts.tenantId ?? TENANT,
    name: 'SOC 群',
    type: 'TELEGRAM',
    enabled: opts.enabled ?? true,
    createdAt: new Date(),
    config: {
      chatId: opts.chatId ?? CHAT,
      forumTopics: opts.forumTopics ?? true,
      ...(opts.topicThreadId !== undefined ? { topicThreadId: opts.topicThreadId } : {}),
      secret: encryptSecret(TOKEN),
    },
  })
}

function seedTicket(mode = 'SHADOW') {
  db.tenant.rows.push({ id: TENANT, settings: { aiSoc: { mode } } })
  db.ticket.rows.push({ id: 'tk1', tenantId: TENANT, ticketNumber: 'TKT-202610-000123', title: '支付 API 节点出现可疑外联', priority: 'P2' })
  db.alert.rows.push({
    id: 'al1',
    tenantId: TENANT,
    ticketId: 'tk1',
    createdAt: new Date(),
    title: 'Tor 出口节点外联',
    sourcePlatform: 'AWS_GUARDDUTY',
    severity: 'HIGH',
    ruleName: 'Backdoor:EC2/C&CActivity',
    sourceIps: ['10.30.1.5'],
    destIps: ['185.220.101.7'],
    hostnames: ['sg-api-1'],
    usernames: [],
    alertTime: new Date('2026-10-28T02:14:00Z'),
    rawPayload: {},
    aiInsight: { summary: '像是心跳外联', is_likely_false_positive: false, recommended_actions: ['隔离 sg-api-1'] },
  })
}

beforeEach(() => {
  resetDb()
  tg.reset()
  sleeps.length = 0
  registry.resetRegistry()
  telegramModule.register?.()
})

describe('建单通报', () => {
  it('话题模式：createForumTopic → 在话题里发通报 → 记 ChatThread', async () => {
    seedChannel({ forumTopics: true })
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')

    const topic = tg.of('createForumTopic')
    expect(topic).toHaveLength(1)
    expect(topic[0].token).toBe(TOKEN)
    expect(topic[0].params).toMatchObject({ chat_id: CHAT, name: 'TKT-202610-000123 支付 API 节点出现可疑外联' })

    const sent = tg.of('sendMessage')
    expect(sent).toHaveLength(1)
    expect(sent[0].params.message_thread_id).toBe(77)
    // 工单卡片是固定的 HTML 模板（飞书样式，渲染细节见 soc-telegram-card.test.ts）；值班群另带 URL 按钮
    expect(sent[0].params.parse_mode).toBe('HTML')
    const text: string = sent[0].params.text
    expect(text.split('\n')).toEqual([
      `${C.P2} <b>安全告警 · P2</b>`,
      C.RULE,
      '<b>Backdoor:EC2/C&amp;CActivity</b>',
      `工单${C.SEP}TKT-202610-000123`,
      `来源${C.SEP}10.30.1.5`,
      `状态${C.SEP}${C.WORKING} 处理中`,
      `研判${C.SEP}像是心跳外联`,
      `建议${C.SEP}隔离 sg-api-1`,
    ])
    expect(sent[0].params.reply_markup).toEqual({ inline_keyboard: [[{ text: '查看工单', url: 'https://sd.example.com/tickets/tk1' }]] })

    expect(db.chatThread.rows).toHaveLength(1)
    // 记下可编辑的卡片（之后状态变化原地编辑）
    expect(db.chatThread.rows[0]).toMatchObject({
      tenantId: TENANT,
      ticketId: 'tk1',
      externalChatId: CHAT,
      externalThreadId: '77',
      cardMessageId: String(rootOf()),
    })
  })

  it('重放建单钩子不重复开话题', async () => {
    seedChannel()
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    expect(tg.of('createForumTopic')).toHaveLength(1)
    expect(db.chatThread.rows).toHaveLength(1)
  })

  it('mode=OFF 不发', async () => {
    seedChannel()
    seedTicket('OFF')
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    expect(tg.calls).toHaveLength(0)
  })

  it('没有启用的 TELEGRAM 渠道不发', async () => {
    seedChannel({ enabled: false })
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    expect(tg.calls).toHaveLength(0)
  })

  it('卡片不经口语化改写：改写模型不可用也不影响', async () => {
    seedChannel()
    seedTicket()
    const humanize = vi.fn(async () => Promise.reject(new Error('model down')))
    registry.setTextHumanizer({ humanize })
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    expect(humanize).not.toHaveBeenCalled()
    expect(tg.of('sendMessage')[0].params.text).toContain(`工单${C.SEP}TKT-202610-000123`)
  })

  it('非话题模式：根消息 + 后续 reply 串起来，按钮进 inline_keyboard', async () => {
    seedChannel({ forumTopics: false })
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    expect(tg.of('createForumTopic')).toHaveLength(0)
    const root = db.chatThread.rows[0]
    expect(root.externalThreadId).toBeNull()
    expect(root.rootMessageId).toBeTruthy()

    const chat = registry.getChatNotifier()
    const ok = await chat.postToTicketThread(TENANT, 'tk1', {
      kind: 'process',
      text: '建议在 WAF 封 185.220.101.7',
      buttons: [
        [
          { text: '批准', data: 'act:approve:act123' },
          { text: '驳回', data: 'act:reject:act123' },
        ],
        [{ text: '太长', data: 'x'.repeat(65) }],
      ],
    })
    expect(ok).toBe(true)
    const p = tg.of('sendMessage')[1].params
    expect(p.reply_parameters).toEqual({ message_id: Number(root.rootMessageId), allow_sending_without_reply: true })
    expect(p.message_thread_id).toBeUndefined()
    // 超过 64 字节的按钮整行丢掉
    expect(p.reply_markup.inline_keyboard).toEqual([
      [
        { text: '批准', callback_data: 'act:approve:act123' },
        { text: '驳回', callback_data: 'act:reject:act123' },
      ],
    ])
  })

  it('跨租户：别的租户的工单拿不到这个话题', async () => {
    seedChannel()
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    tg.reset()
    const ok = await registry.getChatNotifier().postToTicketThread('tenant-b', 'tk1', { kind: 'process', text: 'x' })
    expect(ok).toBe(false)
    expect(tg.calls).toHaveLength(0)
  })
})

describe('状态流转：原地编辑卡片', () => {
  it('转 CLOSED：先编辑卡片、回复一句带操作人的短消息（带话题 id），再 closeForumTopic；之后不再往里发', async () => {
    seedChannel()
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    const card = rootOf()
    tg.reset()

    setTicket({ status: 'CLOSED', closureCode: 'FALSE_POSITIVE', closureNote: '扫描器触发。', closureNoteSource: 'user' })
    await telegramModule.onTicketStatusChanged!(TENANT, 'tk1', 'RESOLVED', 'CLOSED', byUser({ closureCode: 'FALSE_POSITIVE' }))
    expect(tg.calls.map((c) => c.method)).toEqual(['editMessageText', 'sendMessage', 'closeForumTopic'])
    const edit = tg.calls[0].params
    expect(edit).toMatchObject({ chat_id: CHAT, message_id: card, parse_mode: 'HTML' })
    expect(edit.text.split('\n').slice(0, 1)).toEqual([`${C.CLOSED} <b>安全告警 · 已闭环</b>`])
    expect(edit.text).toContain(`结论${C.SEP}误报（扫描器触发）`)
    expect(edit.reply_markup).toEqual({ inline_keyboard: [[{ text: '查看工单', url: 'https://sd.example.com/tickets/tk1' }]] })
    expect(tg.calls[1].params).toMatchObject({ text: '王主管 已关闭', message_thread_id: 77, reply_parameters: { message_id: card } })
    expect(tg.calls[2].params).toEqual({ chat_id: CHAT, message_thread_id: 77 })
    expect(db.chatThread.rows[0].closedAt).toBeInstanceOf(Date)

    tg.reset()
    expect(await registry.getChatNotifier().postToTicketThread(TENANT, 'tk1', { kind: 'process', text: 'x' })).toBe(false)
    expect(tg.calls).toHaveLength(0)
  })

  it('编辑返回 not modified 当成功：不补发新卡', async () => {
    seedChannel()
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    const card = rootOf()
    tg.reset()
    tg.queue('editMessageText', { status: 400, body: { ok: false, error_code: 400, description: 'Bad Request: message is not modified' } })
    setTicket({ status: 'IN_PROGRESS' })
    await telegramModule.onTicketStatusChanged!(TENANT, 'tk1', 'NEW', 'IN_PROGRESS', byUser())
    expect(tg.calls.map((c) => c.method)).toEqual(['editMessageText', 'sendMessage'])
    expect(tg.calls[1].params.text).toBe('王主管 已认领')
    expect(rootOf()).toBe(card)
  })

  it('编辑失败（原卡已删 / 不可编辑）：在原话题补发一张新卡并记下新 message_id，回复挂在新卡下', async () => {
    seedChannel()
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    const old = rootOf()
    tg.reset()
    tg.queue('editMessageText', { status: 400, body: { ok: false, error_code: 400, description: 'Bad Request: message to edit not found' } })
    setTicket({ status: 'IN_PROGRESS' })
    await telegramModule.onTicketStatusChanged!(TENANT, 'tk1', 'NEW', 'IN_PROGRESS', byUser())
    expect(tg.calls.map((c) => c.method)).toEqual(['editMessageText', 'sendMessage', 'sendMessage'])
    const fresh = tg.calls[1].params
    expect(fresh).toMatchObject({ chat_id: CHAT, message_thread_id: 77, parse_mode: 'HTML' })
    expect(fresh.text).toContain(`状态${C.SEP}${C.WORKING} 处理中`)
    expect(rootOf()).not.toBe(old)
    expect(tg.calls[2].params).toMatchObject({ text: '王主管 已认领', message_thread_id: 77, reply_parameters: { message_id: rootOf() } })
  })

  it('其他编辑失败（如 5xx）：不补发新卡，回复照常', async () => {
    seedChannel()
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    tg.reset()
    tg.queue('editMessageText', { status: 500, body: { ok: false, error_code: 500, description: 'Internal Server Error' } })
    await telegramModule.onTicketStatusChanged!(TENANT, 'tk1', 'NEW', 'IN_PROGRESS', byUser())
    expect(tg.calls.map((c) => c.method)).toEqual(['editMessageText', 'sendMessage'])
  })

  it('1.2.3 之前的旧卡（没有可编辑记录）：不回头改，发一张新卡并记下来', async () => {
    seedChannel()
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    db.chatThread.rows[0].cardMessageId = null
    tg.reset()
    await telegramModule.onTicketStatusChanged!(TENANT, 'tk1', 'NEW', 'IN_PROGRESS', byUser())
    expect(tg.calls.map((c) => c.method)).toEqual(['sendMessage', 'sendMessage'])
    expect(tg.calls[0].params.parse_mode).toBe('HTML')
    expect(db.chatThread.rows[0].cardMessageId).toBeTruthy()
    expect(tg.calls[1].params.reply_parameters.message_id).toBe(rootOf())
  })

  it('并发编辑同一张单：串行执行、按最新状态整张重渲染，旧状态不会覆盖新状态', async () => {
    seedChannel()
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    tg.reset()
    setTicket({ status: 'IN_PROGRESS' })
    const a = telegramModule.onTicketStatusChanged!(TENANT, 'tk1', 'NEW', 'IN_PROGRESS', byUser())
    setTicket({ status: 'RESOLVED', closureCode: 'TRUE_POSITIVE', closureNote: null })
    const b = telegramModule.onTicketStatusChanged!(TENANT, 'tk1', 'IN_PROGRESS', 'RESOLVED', byUser({ closureCode: 'TRUE_POSITIVE' }))
    await Promise.all([a, b])
    const edits = tg.of('editMessageText')
    expect(edits.length).toBeGreaterThanOrEqual(1)
    expect(edits.at(-1)!.params.text.split('\n')[0]).toBe(`${C.CLOSED} <b>安全告警 · 已闭环</b>`)
  })

  it('CLOSED → REOPENED：重开话题，卡片改回级别颜色「重新处理中」，回复「王主管 已重开」', async () => {
    seedChannel()
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    setTicket({ status: 'CLOSED', closureCode: 'FALSE_POSITIVE' })
    await telegramModule.onTicketStatusChanged!(TENANT, 'tk1', 'RESOLVED', 'CLOSED')
    tg.reset()
    setTicket({ status: 'REOPENED', closureCode: null })
    await telegramModule.onTicketStatusChanged!(TENANT, 'tk1', 'CLOSED', 'REOPENED', byUser({ reason: '同主机又外联' }))
    expect(tg.calls.map((c) => c.method)).toEqual(['reopenForumTopic', 'editMessageText', 'sendMessage'])
    expect(tg.calls[1].params.text.split('\n')[0]).toBe(`${C.P2} <b>安全告警 · P2</b>`)
    expect(tg.calls[1].params.text).toContain(`状态${C.SEP}${C.WORKING} 重新处理中`)
    expect(tg.calls[2].params.text).toBe('王主管 已重开')
    expect(db.chatThread.rows[0].closedAt).toBeNull()
  })

  it('调查结果出来后：refreshTicketCards 只刷值班群卡片，补上研判 / 建议 / 待补充（结论前缀按 verdict）', async () => {
    seedChannel()
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    tg.reset()
    db.aiInvestigation.rows.push({
      id: 'inv1', tenantId: TENANT, ticketId: 'tk1', status: 'DONE', verdict: 'TRUE_POSITIVE', summary: 's', finishedAt: new Date(),
      report: { brief: { judgement: '支付节点往 Tor 出口打心跳（alert:al1）。', advice: ['隔离 sg-api-1', '封禁 185.220.101.7', '第三条不显示'], missing: ['进程信息'] } },
    })
    expect(await registry.getChatNotifier().refreshTicketCards!(TENANT, 'tk1', 'interactive')).toBe(true)
    const text: string = tg.of('editMessageText')[0].params.text
    expect(text.split('\n').slice(-3)).toEqual([
      `研判${C.SEP}判断为真实攻击：支付节点往 Tor 出口打心跳。`,
      `建议${C.SEP}隔离 sg-api-1；封禁 185.220.101.7`,
      `待补充${C.SEP}进程信息`,
    ])
    expect(tg.of('sendMessage')).toHaveLength(0)
  })
})

describe('指定话题（topicThreadId）', () => {
  const TOPIC = 525

  function channelConfig() {
    return db.notificationChannel.rows[0].config
  }

  it('配置校验：正整数，且与话题模式互斥', () => {
    const base = { chatId: CHAT, secret: 'x' }
    expect(telegramConfigSchema.safeParse({ ...base, topicThreadId: TOPIC }).success).toBe(true)
    expect(telegramConfigSchema.safeParse({ ...base, forumTopics: false, topicThreadId: TOPIC }).success).toBe(true)
    for (const bad of [0, -5, 1.5, '525', null, 2 ** 31]) {
      const r = telegramConfigSchema.safeParse({ ...base, topicThreadId: bad })
      expect(r.success, String(bad)).toBe(false)
      expect(r.error!.issues[0].path).toEqual(['topicThreadId'])
    }
    // 同时设置不替管理员挑一个，直接失败
    const both = telegramConfigSchema.safeParse({ ...base, forumTopics: true, topicThreadId: TOPIC })
    expect(both.success).toBe(false)
    expect(both.error!.issues[0]).toMatchObject({ path: ['topicThreadId'], message: TOPIC_ISSUE.conflict })
    // 1 是 General：不收，单独分类，好给出「留空即可」的提示
    const general = telegramConfigSchema.safeParse({ ...base, topicThreadId: 1 })
    expect(general.success).toBe(false)
    expect(general.error!.issues[0]).toMatchObject({ path: ['topicThreadId'], message: TOPIC_ISSUE.general })
    expect(telegramConfigSchema.safeParse({ ...base, topicThreadId: 2 }).success).toBe(true)
    // 不设时形状与原来一致
    // 不设时形状与原来一致（schema 解析出默认角色 interactive；入库时默认值不写进 config，见 routes/configs.ts）
    expect(telegramConfigSchema.parse(base)).toEqual({ chatId: CHAT, forumTopics: false, role: 'interactive', secret: 'x' })
  })

  it('webhookUrl 编码与解析：带话题 / 存量不带话题 / 非法形状', () => {
    expect(telegramWebhookUrl(CHAT)).toBe(`telegram:${CHAT}`)
    expect(telegramWebhookUrl(CHAT, TOPIC)).toBe(`telegram:${CHAT}/${TOPIC}`)
    expect(parseTelegramWebhookUrl(`telegram:${CHAT}`)).toEqual({ chatId: CHAT, topicThreadId: null })
    expect(parseTelegramWebhookUrl(`telegram:${CHAT}/${TOPIC}`)).toEqual({ chatId: CHAT, topicThreadId: TOPIC })
    for (const bad of [`telegram:${CHAT}/0`, `telegram:${CHAT}/`, `telegram:${CHAT}/x`, `telegram:${CHAT}/9999999999`, 'telegram:@g', `https://x/${CHAT}`]) {
      expect(parseTelegramWebhookUrl(bad), bad).toBeNull()
    }
  })

  it('webhookUrl 解析与 schema 同口径：/1（General）拒收，以 1 开头的其他 id 照常', () => {
    expect(parseTelegramWebhookUrl(`telegram:${CHAT}/1`)).toBeNull()
    for (const ok of [10, 12, 100]) {
      expect(parseTelegramWebhookUrl(`telegram:${CHAT}/${ok}`), String(ok)).toEqual({ chatId: CHAT, topicThreadId: ok })
    }
  })

  it('建单根消息发进指定话题，不建话题；ChatThread 记 sharedThreadId，externalThreadId 为空', async () => {
    seedChannel({ forumTopics: false, topicThreadId: TOPIC })
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')

    expect(tg.of('createForumTopic')).toHaveLength(0)
    const [root] = tg.of('sendMessage')
    expect(root.params).toMatchObject({ chat_id: CHAT, message_thread_id: TOPIC })
    expect(root.params.reply_parameters).toBeUndefined()
    expect(db.chatThread.rows).toHaveLength(1)
    expect(db.chatThread.rows[0]).toMatchObject({ externalThreadId: null, sharedThreadId: String(TOPIC) })
    expect(db.chatThread.rows[0].rootMessageId).toBeTruthy()
  })

  it('后续进展同时带 message_thread_id 与 reply_to 根消息', async () => {
    seedChannel({ forumTopics: false, topicThreadId: TOPIC })
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    const rootId = Number(db.chatThread.rows[0].rootMessageId)
    tg.reset()

    expect(await registry.getChatNotifier().postToTicketThread(TENANT, 'tk1', { kind: 'process', text: '调查结论：误报' })).toBe(true)
    const [p] = tg.of('sendMessage')
    expect(p.params.message_thread_id).toBe(TOPIC)
    expect(p.params.reply_parameters).toEqual({ message_id: rootId, allow_sending_without_reply: true })
  })

  it('结案与重开都不调用 closeForumTopic / reopenForumTopic；编辑卡片，回复与补发新卡都带话题 id', async () => {
    seedChannel({ forumTopics: false, topicThreadId: TOPIC })
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    const card = rootOf()
    tg.reset()

    setTicket({ status: 'CLOSED', closureCode: 'FALSE_POSITIVE' })
    await telegramModule.onTicketStatusChanged!(TENANT, 'tk1', 'RESOLVED', 'CLOSED', byUser({ closureCode: 'FALSE_POSITIVE' }))
    expect(tg.calls.map((c) => c.method)).toEqual(['editMessageText', 'sendMessage'])
    expect(tg.calls[0].params.message_id).toBe(card)
    expect(tg.calls[1].params).toMatchObject({ message_thread_id: TOPIC, reply_parameters: { message_id: card } })
    expect(db.chatThread.rows[0].closedAt).toBeInstanceOf(Date)

    // 重开时原卡改不了：补发的新卡同样带话题 id，并 reply 原根消息
    tg.queue('editMessageText', { status: 400, body: { ok: false, error_code: 400, description: "Bad Request: message can't be edited" } })
    setTicket({ status: 'REOPENED', closureCode: null })
    await telegramModule.onTicketStatusChanged!(TENANT, 'tk1', 'CLOSED', 'REOPENED', byUser())
    expect(tg.calls.slice(2).map((c) => c.method)).toEqual(['editMessageText', 'sendMessage', 'sendMessage'])
    expect(tg.calls[3].params).toMatchObject({ message_thread_id: TOPIC, reply_parameters: { message_id: card }, parse_mode: 'HTML' })
    expect(tg.calls[4].params).toMatchObject({ text: '王主管 已重开', message_thread_id: TOPIC, reply_parameters: { message_id: rootOf() } })
    expect(db.chatThread.rows[0].closedAt).toBeNull()

    await registry.getChatNotifier().closeTicketThread(TENANT, 'tk1')
    expect(tg.of('closeForumTopic')).toHaveLength(0)
    expect(tg.of('reopenForumTopic')).toHaveLength(0)
  })

  it('模式切换：指定话题 → 话题模式，存量工单仍发回原话题、仍不关话题；新工单按新模式建话题', async () => {
    seedChannel({ forumTopics: false, topicThreadId: TOPIC })
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    const cfg = channelConfig()
    cfg.forumTopics = true
    delete cfg.topicThreadId
    tg.reset()

    await registry.getChatNotifier().postToTicketThread(TENANT, 'tk1', { kind: 'process', text: 'x' })
    expect(tg.of('sendMessage')[0].params.message_thread_id).toBe(TOPIC)
    await telegramModule.onTicketStatusChanged!(TENANT, 'tk1', 'RESOLVED', 'CLOSED')
    expect(tg.of('closeForumTopic')).toHaveLength(0)

    db.ticket.rows.push({ id: 'tk2', tenantId: TENANT, ticketNumber: 'TKT-202610-000124', title: '新单', priority: 'P3' })
    await telegramModule.onTicketCreated!(TENANT, 'tk2')
    expect(tg.of('createForumTopic')).toHaveLength(1)
    expect(db.chatThread.rows.find((r) => r.ticketId === 'tk2')).toMatchObject({ externalThreadId: '77', sharedThreadId: null })
  })

  it('模式切换：话题模式 → 指定话题，存量工单的独占话题照旧发、结案时关闭的是它自己的话题', async () => {
    seedChannel({ forumTopics: true })
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    const cfg = channelConfig()
    cfg.forumTopics = false
    cfg.topicThreadId = TOPIC
    tg.reset()

    await registry.getChatNotifier().postToTicketThread(TENANT, 'tk1', { kind: 'process', text: 'x' })
    expect(tg.of('sendMessage')[0].params.message_thread_id).toBe(77)
    expect(tg.of('sendMessage')[0].params.reply_parameters).toBeUndefined()
    await telegramModule.onTicketStatusChanged!(TENANT, 'tk1', 'RESOLVED', 'CLOSED')
    expect(tg.of('closeForumTopic').map((c) => c.params)).toEqual([{ chat_id: CHAT, message_thread_id: 77 }])
  })

  it('换了指定话题：存量工单跟着根消息留在旧话题，新工单进新话题', async () => {
    seedChannel({ forumTopics: false, topicThreadId: TOPIC })
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    channelConfig().topicThreadId = 600
    tg.reset()

    await registry.getChatNotifier().postToTicketThread(TENANT, 'tk1', { kind: 'process', text: 'x' })
    expect(tg.of('sendMessage')[0].params.message_thread_id).toBe(TOPIC)

    db.ticket.rows.push({ id: 'tk2', tenantId: TENANT, ticketNumber: 'TKT-202610-000124', title: '新单', priority: 'P3' })
    await telegramModule.onTicketCreated!(TENANT, 'tk2')
    expect(tg.of('sendMessage')[1].params.message_thread_id).toBe(600)
  })

  it('配置里同时有两者（绕过路由写进库的脏数据）：渠道视为无效，不发也不建话题', async () => {
    seedChannel({ forumTopics: true, topicThreadId: TOPIC })
    seedTicket()
    const warn = vi.spyOn(logger, 'warn')
    try {
      await telegramModule.onTicketCreated!(TENANT, 'tk1')
      expect(tg.calls).toHaveLength(0)
      // 记一行告警：只有渠道 id 与出错字段路径，不带 token、密文、config 原文
      const call = warn.mock.calls.find((c) => String(c[1]).includes('渠道配置无效'))
      expect(call?.[0]).toEqual({ channelId: 'ch-1', fields: ['topicThreadId'] })
      const logged = JSON.stringify(warn.mock.calls)
      expect(logged).not.toContain(TOKEN)
      expect(logged).not.toContain(db.notificationChannel.rows[0].config.secret)
      expect(logged).not.toContain(CHAT)
    } finally {
      warn.mockRestore()
    }
  })

  it('值班呼叫 / 交接班（postToChannels）也发进指定话题，按钮照带、不 reply', async () => {
    seedChannel({ forumTopics: false, topicThreadId: TOPIC })
    const ok = await registry.getChatNotifier().postToChannels(TENANT, {
      text: '值班呼叫：P1 工单待确认',
      buttons: [[{ text: '确认', data: 'oc:ack:pg1' }]],
    })
    expect(ok).toBe(true)
    const [p] = tg.of('sendMessage')
    expect(p.params).toMatchObject({ chat_id: CHAT, message_thread_id: TOPIC })
    expect(p.params.reply_parameters).toBeUndefined()
    expect(p.params.reply_markup.inline_keyboard).toEqual([[{ text: '确认', callback_data: 'oc:ack:pg1' }]])
  })

  it('postToChannels 读渠道当前配置：换了话题立刻发进新话题', async () => {
    seedChannel({ forumTopics: false, topicThreadId: TOPIC })
    channelConfig().topicThreadId = 600
    await registry.getChatNotifier().postToChannels(TENANT, { text: '交接班' })
    expect(tg.of('sendMessage')[0].params.message_thread_id).toBe(600)
  })
})

describe('不设 topicThreadId：原有两种模式不变', () => {
  it('postToChannels：话题模式与普通群都不带 message_thread_id（落在 General / 主群）', async () => {
    seedChannel({ forumTopics: true })
    seedChannel({ forumTopics: false, chatId: '-1009876543210' })
    expect(await registry.getChatNotifier().postToChannels(TENANT, { text: '交接班' })).toBe(true)
    const sends = tg.of('sendMessage')
    expect(sends.map((c) => c.params.chat_id)).toEqual([CHAT, '-1009876543210'])
    expect(sends.map((c) => c.params.message_thread_id)).toEqual([undefined, undefined])
  })

  it('话题模式：根消息只带独占话题 id，不带 reply；sharedThreadId 为空', async () => {
    seedChannel({ forumTopics: true })
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    expect(db.chatThread.rows[0]).toMatchObject({ externalThreadId: '77', sharedThreadId: null })
    tg.reset()
    await registry.getChatNotifier().postToTicketThread(TENANT, 'tk1', { kind: 'process', text: 'x' })
    const [p] = tg.of('sendMessage')
    expect(p.params.message_thread_id).toBe(77)
    expect(p.params.reply_parameters).toBeUndefined()
  })

  it('普通群：根消息与后续都不带 message_thread_id，结案不关话题', async () => {
    seedChannel({ forumTopics: false })
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    expect(tg.of('sendMessage')[0].params.message_thread_id).toBeUndefined()
    expect(db.chatThread.rows[0]).toMatchObject({ externalThreadId: null, sharedThreadId: null })
    await telegramModule.onTicketStatusChanged!(TENANT, 'tk1', 'RESOLVED', 'CLOSED', byUser())
    await telegramModule.onTicketStatusChanged!(TENANT, 'tk1', 'CLOSED', 'REOPENED', byUser())
    const sends = tg.of('sendMessage')
    expect(sends.map((c) => c.params.message_thread_id)).toEqual([undefined, undefined, undefined])
    // 回复挂在卡片下
    expect(sends[1].params.reply_parameters.message_id).toBe(rootOf())
    expect(tg.of('editMessageText').every((c) => c.params.message_thread_id === undefined)).toBe(true)
    expect(tg.of('closeForumTopic')).toHaveLength(0)
    expect(tg.of('reopenForumTopic')).toHaveLength(0)
  })
})

describe('失败不抛', () => {
  it('网络错误：钩子正常返回，postToTicketThread 返回 false', async () => {
    seedChannel({ forumTopics: false })
    seedTicket()
    tg.queue('sendMessage', new TypeError('fetch failed'))
    await expect(telegramModule.onTicketCreated!(TENANT, 'tk1')).resolves.toBeUndefined()
    // 卡片没发出去也记下线程（卡片 id 为空），后续进展还挂得上
    expect(db.chatThread.rows).toHaveLength(1)
    expect(db.chatThread.rows[0]).toMatchObject({ rootMessageId: null, cardMessageId: null })
    // 下一次状态变化补发一张卡
    tg.reset()
    await telegramModule.onTicketStatusChanged!(TENANT, 'tk1', 'NEW', 'IN_PROGRESS', byUser())
    expect(tg.calls.map((c) => c.method)).toEqual(['sendMessage', 'sendMessage'])
    expect(tg.calls[0].params.text).toContain('安全告警')
    expect(db.chatThread.rows[0].cardMessageId).toBeTruthy()
  })

  it('补发新卡时超时：不抛，返回 false，卡片记录不变；下一次再补', async () => {
    seedChannel({ forumTopics: false })
    seedTicket()
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    const card = db.chatThread.rows[0].cardMessageId
    tg.reset()
    tg.queue('editMessageText', { status: 400, body: { ok: false, error_code: 400, description: 'Bad Request: message to edit not found' } })
    tg.queue('sendMessage', new TypeError('The operation was aborted due to timeout'))
    expect(await registry.getChatNotifier().refreshTicketCards!(TENANT, 'tk1')).toBe(false)
    expect(db.chatThread.rows[0].cardMessageId).toBe(card)
    tg.queue('editMessageText', { status: 400, body: { ok: false, error_code: 400, description: 'Bad Request: message to edit not found' } })
    expect(await registry.getChatNotifier().refreshTicketCards!(TENANT, 'tk1')).toBe(true)
    expect(db.chatThread.rows[0].cardMessageId).not.toBe(card)
  })

  it('URL 按钮被拒（BUTTON_URL_INVALID）：建单与编辑都去掉按钮重发，按钮改写成正文末尾的链接', async () => {
    seedChannel({ forumTopics: false })
    seedTicket()
    const invalid = { status: 400, body: { ok: false, error_code: 400, description: 'Bad Request: BUTTON_URL_INVALID' } }
    tg.queue('sendMessage', invalid)
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    const sends = tg.of('sendMessage')
    expect(sends).toHaveLength(2)
    expect(sends[1].params.reply_markup).toBeUndefined()
    expect(sends[1].params.parse_mode).toBe('HTML')
    expect(sends[1].params.text.split('\n').at(-1)).toBe('<a href="https://sd.example.com/tickets/tk1">查看工单</a>')
    expect(db.chatThread.rows[0].cardMessageId).toBeTruthy()

    tg.reset()
    tg.queue('editMessageText', invalid)
    expect(await registry.getChatNotifier().refreshTicketCards!(TENANT, 'tk1')).toBe(true)
    const edits = tg.of('editMessageText')
    expect(edits).toHaveLength(2)
    expect(edits[1].params.reply_markup).toEqual({ inline_keyboard: [] })
    expect(edits[1].params.text.split('\n').at(-1)).toBe('<a href="https://sd.example.com/tickets/tk1">查看工单</a>')
    expect(tg.of('sendMessage')).toHaveLength(0)
  })

  it('数据库抛错：钩子与 ChatNotifier 都不抛', async () => {
    db.chatThread.findMany.mockRejectedValueOnce(new Error('db down'))
    await expect(registry.getChatNotifier().postToTicketThread(TENANT, 'tk1', { kind: 'process', text: 'x' })).resolves.toBe(false)
    db.chatThread.findMany.mockRejectedValueOnce(new Error('db down'))
    await expect(registry.getChatNotifier().closeTicketThread(TENANT, 'tk1')).resolves.toBeUndefined()
    db.tenant.findUnique.mockRejectedValueOnce(new Error('db down'))
    await expect(telegramModule.onTicketCreated!(TENANT, 'tk1')).resolves.toBeUndefined()
    db.ticket.findFirst.mockRejectedValueOnce(new Error('db down'))
    await expect(telegramModule.onTicketStatusChanged!(TENANT, 'tk1', 'NEW', 'TRIAGE')).resolves.toBeUndefined()
  })

  it('话题创建失败（群没开话题模式）：不发、不记线程', async () => {
    seedChannel({ forumTopics: true })
    seedTicket()
    tg.queue('createForumTopic', { status: 400, body: { ok: false, error_code: 400, description: 'Bad Request: the chat is not a forum' } })
    await telegramModule.onTicketCreated!(TENANT, 'tk1')
    expect(tg.of('sendMessage')).toHaveLength(0)
    expect(db.chatThread.rows).toHaveLength(0)
  })

  it('错误结果里不带 token', async () => {
    tg.queue('sendMessage', new TypeError(`request to https://api.telegram.org/bot${TOKEN}/sendMessage failed`))
    const res = await tgCall(TOKEN, 'sendMessage', { chat_id: CHAT, text: 'x' })
    expect(res.ok).toBe(false)
    expect(JSON.stringify(res)).not.toContain(TOKEN)
  })
})

describe('429 退避', () => {
  it('按 retry_after 等待后重试一次', async () => {
    tg.queue('sendMessage', { status: 429, body: { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 3 } } })
    const res = await tgCall(TOKEN, 'sendMessage', { chat_id: CHAT, text: 'x' })
    expect(res.ok).toBe(true)
    expect(sleeps).toEqual([3000])
    expect(tg.of('sendMessage')).toHaveLength(2)
  })

  it('retry_after 过长直接放弃，不把调用方卡住', async () => {
    tg.queue('sendMessage', { status: 429, body: { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 600 } } })
    const res = await tgCall(TOKEN, 'sendMessage', { chat_id: CHAT, text: 'x' })
    expect(res).toMatchObject({ ok: false, status: 429, retryAfter: 600 })
    expect(sleeps).toEqual([])
  })

  it('连续 429 只重试一次', async () => {
    const r429 = { status: 429, body: { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 1 } } }
    tg.queue('sendMessage', r429)
    tg.queue('sendMessage', r429)
    const res = await tgCall(TOKEN, 'sendMessage', { chat_id: CHAT, text: 'x' })
    expect(res.ok).toBe(false)
    expect(tg.of('sendMessage')).toHaveLength(2)
  })
})

describe('事件通知（webhook-notify）', () => {
  it('TELEGRAM 走 webhook 管线：sendMessage 到 chatId，token 解密', async () => {
    expect(isWebhookChannelType('TELEGRAM')).toBe(true)
    await dispatchWebhook('TELEGRAM', `telegram:${CHAT}`, { title: '新工单 TKT-1', text: '钓鱼邮件（P1）', url: 'https://sd/t/1' }, encryptSecret(TOKEN))
    const [call] = tg.of('sendMessage')
    expect(call.token).toBe(TOKEN)
    expect(call.params).toMatchObject({ chat_id: CHAT, text: '新工单 TKT-1\n钓鱼邮件（P1）\nhttps://sd/t/1' })
  })

  it('失败要抛（交给 BullMQ 重试），错误里不带 token', async () => {
    tg.queue('sendMessage', { status: 400, body: { ok: false, error_code: 400, description: 'Bad Request: chat not found' } })
    const err = await dispatchWebhook('TELEGRAM', `telegram:${CHAT}`, { title: 't', text: 'x' }, encryptSecret(TOKEN)).catch((e) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err.message).toContain('chat not found')
    expect(err.message).not.toContain(TOKEN)
  })

  it('指定话题渠道：事件通知带 message_thread_id；存量 webhookUrl 不带', async () => {
    await dispatchWebhook('TELEGRAM', `telegram:${CHAT}/525`, { title: '工单已指派 TKT-1', text: '指派给 王五' }, encryptSecret(TOKEN))
    await dispatchWebhook('TELEGRAM', `telegram:${CHAT}`, { title: '工单已解决 TKT-1', text: 'x' }, encryptSecret(TOKEN))
    const [withTopic, plain] = tg.of('sendMessage')
    expect(withTopic.params).toMatchObject({ chat_id: CHAT, message_thread_id: 525 })
    expect(plain.params.chat_id).toBe(CHAT)
    expect(plain.params.message_thread_id).toBeUndefined()
  })

  it('目标或 token 缺失直接抛', async () => {
    await expect(dispatchWebhook('TELEGRAM', 'telegram:@public', { title: 't', text: 'x' }, encryptSecret(TOKEN))).rejects.toThrow()
    await expect(dispatchWebhook('TELEGRAM', `telegram:${CHAT}`, { title: 't', text: 'x' })).rejects.toThrow()
  })
})
