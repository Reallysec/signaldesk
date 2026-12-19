// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * Telegram 工单卡片（飞书样式，format.ts renderCustomerCard / renderStaffCard）、状态回复句、
 * 「同一对象又触发」通知（notifier.ts onAlertLinked）与长度兜底。
 *
 *  - 卡片：两类群 × 处理中 / 重新处理中 / 已闭环 逐行断言；HTML 转义；按钮只放干净的 http(s) 且 href ≤1024；超长兜底 ≤4096
 *  - 回复句：客户群「✅ TKT 已闭环」「TKT 重新处理中」；值班群带操作人（系统 / 开放接口署名「服务台」）
 *  - 又触发：同一张单 10 分钟内只发一条（Redis 节流），过了节流期再发；累计次数；mode=OFF 不发
 * 全部走假 Prisma / 假 Redis / 假 fetch。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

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
const { db, tg, fakeFetch, resetDb, redis, clock, TOKEN } = f
const { tgDeps, TG_TEXT_LIMIT } = await import('../../server/services/soc/telegram/api')
const {
  ticketLink,
  escapeHtml,
  retriggerNote,
  renderCustomerCard,
  renderStaffCard,
  staffCardButtons,
  staffStatusReply,
  customerClosedReply,
  customerReopenedReply,
  cardPhase,
  primaryEntity,
  levelIcon,
  cardAnalysis,
} = await import('../../server/services/soc/telegram/format')
const { encryptSecret } = await import('../../server/lib/secret-box')
const registry = await import('../../server/services/soc/registry')
const { telegramModule } = await import('../../server/services/soc/telegram')

tgDeps.fetch = fakeFetch as unknown as typeof fetch
tgDeps.sleep = async () => {}

const DOMAIN = 'https://sd.example.com'

/** 卡片里用到的符号与分隔（源码里不放 emoji 与不可见字符） */
const I = {
  P1: String.fromCodePoint(0x1f534),
  P2: String.fromCodePoint(0x1f7e0),
  P3: String.fromCodePoint(0x1f7e1),
  LOW: String.fromCodePoint(0x26aa),
  CLOSED: String.fromCodePoint(0x1f7e2),
  WORKING: String.fromCodePoint(0x1f504),
  DONE: String.fromCodePoint(0x2705),
  RULE: String.fromCharCode(0x2501).repeat(14),
  SEP: String.fromCharCode(0x3000),
}

const STATE = {
  ticketId: 'cmtk1',
  ticketNumber: 'TKT-202601-000042',
  priority: 'P2',
  rule: 'Root 账号从未登记 IP 活动',
  entity: '203.0.113.45',
  phase: 'open' as const,
  conclusion: '',
}

describe('工单卡片：客户群', () => {
  it('处理中 / 重新处理中 / 已闭环 逐行', () => {
    expect(renderCustomerCard(STATE).split('\n')).toEqual([
      `${I.P2} <b>安全告警 · P2</b>`,
      I.RULE,
      '<b>Root 账号从未登记 IP 活动</b>',
      `工单${I.SEP}TKT-202601-000042`,
      `来源${I.SEP}203.0.113.45`,
      `状态${I.SEP}${I.WORKING} 处理中`,
    ])
    expect(renderCustomerCard({ ...STATE, phase: 'reopened' }).split('\n').at(-1)).toBe(`状态${I.SEP}${I.WORKING} 重新处理中`)
    expect(renderCustomerCard({ ...STATE, phase: 'closed', conclusion: '确认为正常运维操作（Alice 本人操作）' }).split('\n')).toEqual([
      `${I.CLOSED} <b>安全告警 · 已闭环</b>`,
      I.RULE,
      '<b>Root 账号从未登记 IP 活动</b>',
      `工单${I.SEP}TKT-202601-000042`,
      `结论${I.SEP}确认为正常运维操作（Alice 本人操作）`,
      `状态${I.SEP}${I.DONE} 告警与工单已关闭`,
    ])
  })

  it('级别颜色：P1 红、P2 橙、P3 黄、P4 及以下白；没有主实体不出「来源」行；没有结论不出「结论」行', () => {
    expect([levelIcon('P1'), levelIcon('P2'), levelIcon('P3'), levelIcon('P4'), levelIcon('P5')]).toEqual([I.P1, I.P2, I.P3, I.LOW, I.LOW])
    expect(renderCustomerCard({ ...STATE, entity: null })).not.toContain('来源')
    expect(renderCustomerCard({ ...STATE, phase: 'closed' })).not.toContain('结论')
  })

  it('不放研判、按钮、链接、操作人；动态内容转义', () => {
    const text = renderCustomerCard({
      ...STATE,
      rule: '<a href="https://evil.example">x</a> & "y"',
      entity: '<b>10.0.0.1</b>',
      analysis: { judgement: '判断为真实攻击', advice: 'x', missing: 'y' },
      resultsLink: 'https://splunk.example.com/x',
    })
    expect(text).not.toMatch(/研判|建议|待补充|<a |splunk/)
    expect(text).toContain('<b>&lt;a href=&quot;https://evil.example&quot;&gt;x&lt;/a&gt; &amp; &quot;y&quot;</b>')
    expect(text).toContain(`来源${I.SEP}&lt;b&gt;10.0.0.1&lt;/b&gt;`)
  })
})

describe('工单卡片：值班群', () => {
  const analysis = { judgement: '判断为真实攻击：同时段该 IP 有 IAM 用户 alice 的操作，待客户确认。', advice: '确认是否 Alice 本人；root 停止日常使用', missing: '登录类型' }

  it('排版同客户群，另加研判 / 建议 / 待补充；底部「查看工单」「打开 Splunk」URL 按钮', () => {
    const { text, buttons } = renderStaffCard(
      { ...STATE, analysis, resultsLink: 'https://siem.example.com/app/search/@go?sid=a&q="x"' },
      DOMAIN
    )
    expect(text.split('\n')).toEqual([
      `${I.P2} <b>安全告警 · P2</b>`,
      I.RULE,
      '<b>Root 账号从未登记 IP 活动</b>',
      `工单${I.SEP}TKT-202601-000042`,
      `来源${I.SEP}203.0.113.45`,
      `状态${I.SEP}${I.WORKING} 处理中`,
      `研判${I.SEP}判断为真实攻击：同时段该 IP 有 IAM 用户 alice 的操作，待客户确认。`,
      `建议${I.SEP}确认是否 Alice 本人；root 停止日常使用`,
      `待补充${I.SEP}登录类型`,
    ])
    expect(buttons).toEqual([
      [
        { text: '查看工单', url: 'https://sd.example.com/tickets/cmtk1' },
        { text: '打开 Splunk', url: 'https://siem.example.com/app/search/@go?sid=a&q=%22x%22' },
      ],
    ])
  })

  it('已闭环：结论 + 关闭状态，研判仍在；待补充没有就不出', () => {
    const { text } = renderStaffCard({ ...STATE, phase: 'closed', conclusion: '误报', analysis: { ...analysis, missing: '' } }, DOMAIN)
    expect(text.split('\n')).toEqual([
      `${I.CLOSED} <b>安全告警 · 已闭环</b>`,
      I.RULE,
      '<b>Root 账号从未登记 IP 活动</b>',
      `工单${I.SEP}TKT-202601-000042`,
      `结论${I.SEP}误报`,
      `状态${I.SEP}${I.DONE} 告警与工单已关闭`,
      `研判${I.SEP}判断为真实攻击：同时段该 IP 有 IAM 用户 alice 的操作，待客户确认。`,
      `建议${I.SEP}确认是否 Alice 本人；root 停止日常使用`,
    ])
  })

  it('按钮 URL 校验：javascript: / data: / 带凭据 / href 超过 1024 的不出；没配域名不出「查看工单」', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'https://u:p@s.example.com/x', `https://s.example.com/?q=${'汉'.repeat(200)}`]) {
      expect(staffCardButtons({ ...STATE, resultsLink: bad }, DOMAIN)).toEqual([[{ text: '查看工单', url: 'https://sd.example.com/tickets/cmtk1' }]])
    }
    expect(staffCardButtons({ ...STATE, resultsLink: null }, undefined)).toEqual([])
    expect(staffCardButtons({ ...STATE, resultsLink: null }, 'javascript:alert(1)')).toEqual([])
  })

  it('研判口径（cardAnalysis）：结论前缀按 verdict；建议最多 2 条；信息不足只写「无法判定」+ 待补充；告警 ai 疑似误报加前缀', () => {
    expect(
      cardAnalysis({ verdict: 'TRUE_POSITIVE', brief: { judgement: '我认为攻击者撞库得手。撞库得手。', advice: ['a1', 'a2', 'a3'], missing: ['登录类型'] } })
    ).toEqual({ judgement: '判断为真实攻击：撞库得手。', advice: 'a1；a2', missing: '登录类型' })
    expect(cardAnalysis({ verdict: 'UNDETERMINED', brief: { judgement: '作为 AI 我无法判断。', advice: [], missing: [] } })).toEqual({
      judgement: '无法判定',
      advice: '',
      missing: '现有材料不足以研判',
    })
    expect(cardAnalysis({ verdict: null, brief: { judgement: '扫描器触发', advice: [], missing: [] }, likelyFalsePositive: true }).judgement).toBe('疑似误报：扫描器触发')
    expect(cardAnalysis({ verdict: null, brief: { judgement: '扫描器触发', advice: [], missing: [] } }).judgement).toBe('扫描器触发')
  })

  it('阶段与主实体：终态为已闭环；客户群静默结案仍按处理中；REOPENED 为重新处理中；主实体 src → user → dest', () => {
    expect(cardPhase('RESOLVED', { customer: false })).toBe('closed')
    expect(cardPhase('CLOSED', { customer: true, closedSilently: true })).toBe('open')
    expect(cardPhase('CLOSED', { customer: false, closedSilently: true })).toBe('closed')
    expect(cardPhase('REOPENED', { customer: true })).toBe('reopened')
    expect(cardPhase('IN_PROGRESS', { customer: true })).toBe('open')
    expect(primaryEntity({ sourceIps: [' '], usernames: ['root'], destIps: ['10.0.0.2'] })).toEqual({ value: 'root', target: false })
    expect(primaryEntity({ sourceIps: [], usernames: [], destIps: ['10.0.0.2'] })).toEqual({ value: '10.0.0.2', target: true })
    expect(primaryEntity({ sourceIps: [], usernames: [] })).toBeNull()
  })

  it('escapeHtml / ticketLink', () => {
    expect(escapeHtml(`<&>"'`)).toBe(`&lt;&amp;&gt;&quot;'`)
    expect(ticketLink('https://sd.example.com/', 'a/b?c')).toBe('https://sd.example.com/tickets/a%2Fb%3Fc')
    for (const bad of ['javascript:alert(1)', 'https://sd.example.com/?x=1', 'https://u:p@sd.example.com', 'not a url', '', undefined]) {
      expect(ticketLink(bad, 'x')).toBeNull()
    }
  })
})

describe('状态回复句', () => {
  it('客户群：闭环与重开两句', () => {
    expect(customerClosedReply('TKT-1')).toBe(`${I.DONE} TKT-1 已闭环`)
    expect(customerReopenedReply('TKT-1')).toBe('TKT-1 重新处理中')
  })

  it('值班群：带操作人；系统与开放接口署名「服务台」；名字压成一行', () => {
    const r = (o: Partial<{ actorUserId: string | null; actorName: string; to: string; closureCode: string | null }>) =>
      staffStatusReply({ actorUserId: 'u1', actorName: '张三', to: 'IN_PROGRESS', closureCode: null, ...o })
    expect(r({})).toBe('张三 已认领')
    expect(r({ to: 'RESOLVED', closureCode: 'FALSE_POSITIVE' })).toBe('张三 已解决：误报')
    expect(r({ to: 'RESOLVED', closureCode: 'AUTO_RECOVERED', actorUserId: null, actorName: 'SignalDesk' })).toBe('服务台 已解决：告警已恢复')
    expect(r({ to: 'CLOSED' })).toBe('张三 已关闭')
    expect(r({ to: 'REOPENED' })).toBe('张三 已重开')
    expect(r({ to: 'PENDING' })).toBe('张三 已改为「挂起」')
    expect(r({ actorUserId: null, actorName: 'Splunk（API：sync）' })).toBe('服务台 已认领')
    expect(r({ actorName: '张\n三' })).toBe('张 三 已认领')
  })
})

describe('同一对象又触发', () => {
  const TENANT = 'tenant-a'
  const CHAT = '-1001234567890'

  function seed(mode = 'LIVE') {
    db.tenant.rows.push({ id: TENANT, settings: { aiSoc: { mode } } })
    db.notificationChannel.rows.push({
      id: 'ch-1',
      tenantId: TENANT,
      name: 'SOC 群',
      type: 'TELEGRAM',
      enabled: true,
      createdAt: new Date(),
      config: { chatId: CHAT, forumTopics: false, secret: encryptSecret(TOKEN) },
    })
    db.ticket.rows.push({ id: 'tk1', tenantId: TENANT, ticketNumber: 'TKT-202611-000123', isDeleted: false })
    db.chatThread.rows.push({
      id: 'th1',
      tenantId: TENANT,
      ticketId: 'tk1',
      channelId: 'ch-1',
      externalChatId: CHAT,
      externalThreadId: null,
      rootMessageId: '900',
      sharedThreadId: null,
      closedAt: null,
    })
    for (const [id, n] of [['al1', 5], ['al2', 2]] as const) {
      db.alert.rows.push({
        id,
        tenantId: TENANT,
        ticketId: 'tk1',
        title: `告警 ${id}`,
        ruleName: 'Brute Force',
        severity: 'HIGH',
        usernames: [],
        sourceIps: ['10.30.1.5'],
        rawPayload: {},
        occurrenceCount: n,
      })
    }
  }

  beforeEach(() => {
    resetDb()
    redis.store.clear()
    tg.reset()
    clock.now = () => Date.now()
    registry.resetRegistry()
    telegramModule.register?.()
  })

  it('回复在卡片下：标题、实体、累计次数（名下告警的触发次数之和）', async () => {
    seed()
    await telegramModule.onAlertLinked!(TENANT, 'tk1', 'al2')
    const [msg] = tg.of('sendMessage')
    expect(msg.params.text).toBe('同一对象又触发：Brute Force\n对象：src=10.30.1.5\n累计 7 次 · TKT-202611-000123')
    expect(msg.params.reply_parameters.message_id).toBe(900)
    expect(msg.params.parse_mode).toBeUndefined()
  })

  it('同一张单 10 分钟内只发一条，过了节流期再发', async () => {
    seed()
    const t0 = Date.now()
    clock.now = () => t0
    await telegramModule.onAlertLinked!(TENANT, 'tk1', 'al1')
    await telegramModule.onAlertLinked!(TENANT, 'tk1', 'al2')
    clock.now = () => t0 + 599_000
    await telegramModule.onAlertLinked!(TENANT, 'tk1', 'al1')
    expect(tg.of('sendMessage')).toHaveLength(1)
    clock.now = () => t0 + 601_000
    await telegramModule.onAlertLinked!(TENANT, 'tk1', 'al1')
    expect(tg.of('sendMessage')).toHaveLength(2)
  })

  it('节流期内不读租户设置（先 SET NX，抢到了才查 settings）', async () => {
    seed()
    await telegramModule.onAlertLinked!(TENANT, 'tk1', 'al1')
    db.tenant.findUnique.mockClear()
    db.tenant.findFirst.mockClear()
    for (let i = 0; i < 5; i++) await telegramModule.onAlertLinked!(TENANT, 'tk1', 'al2')
    expect(db.tenant.findUnique).not.toHaveBeenCalled()
    expect(db.tenant.findFirst).not.toHaveBeenCalled()
  })

  it('AI 值班助手关闭（mode=OFF）时不发', async () => {
    seed('OFF')
    await telegramModule.onAlertLinked!(TENANT, 'tk1', 'al1')
    expect(tg.calls).toHaveLength(0)
  })

  it('retriggerNote 纯文本，没有实体时不出对象行', () => {
    expect(retriggerNote('TKT-1', { title: '<b>t</b>', ruleName: null, usernames: [], sourceIps: [], riskObject: null }, 3)).toBe(
      '同一对象又触发：<b>t</b>\n累计 3 次 · TKT-1'
    )
  })
})

describe('闭环结论（closureConclusion）', async () => {
  const { closureConclusion, CLOSURE_CONCLUSION_MAX } = await import('../../server/services/soc/telegram/format')

  it('闭环结论：只有结案说明 / 只有结案码 / 两者都有；只取第一句', () => {
    expect(closureConclusion(null, '内部漏洞扫描器触发。已加入白名单。', false)).toBe('内部漏洞扫描器触发')
    for (const [code, phrase] of [
      ['TRUE_POSITIVE', '已处置的攻击'],
      ['BENIGN_TRUE_POSITIVE', '确认为正常运维操作'],
      ['FALSE_POSITIVE', '误报'],
      ['OPS_RESOLVED', '已修复'],
      ['DUPLICATE', '与已有工单合并'],
      ['NO_ACTION_NEEDED', '无需处理'],
    ]) {
      expect(closureConclusion(code, null, false)).toBe(phrase)
    }
    expect(closureConclusion('FALSE_POSITIVE', '内部漏洞扫描器触发；已加入白名单。', false)).toBe('误报（内部漏洞扫描器触发）')
    expect(closureConclusion(null, '   ', false)).toBe('')
  })

  it('机器写的结案说明先清洗再取第一句；人写的照旧（第一人称保留）', () => {
    expect(closureConclusion('FALSE_POSITIVE', '经AI分析为扫描器。内部漏洞扫描器触发。', true)).toBe('误报（内部漏洞扫描器触发）')
    expect(closureConclusion('FALSE_POSITIVE', '我已和客户确认是扫描器。', false)).toBe('误报（我已和客户确认是扫描器）')
    // 机器写的全被滤掉：只剩结案码短语
    expect(closureConclusion('FALSE_POSITIVE', '作为 AI 助手仅供参考。', true)).toBe('误报')
  })

  it('结论不超过 60 字（按代码点截断，不劈开 emoji），括号保持完整', () => {
    const long = '告警' + '\u{1F6A8}'.repeat(80) + '。'
    const only = closureConclusion(null, long, false)
    expect(Array.from(only)).toHaveLength(CLOSURE_CONCLUSION_MAX)
    expect(only.endsWith('…')).toBe(true)
    expect(only).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
    const both = closureConclusion('BENIGN_TRUE_POSITIVE', '长'.repeat(200), false)
    expect(Array.from(both).length).toBeLessThanOrEqual(CLOSURE_CONCLUSION_MAX)
    expect(both.startsWith('确认为正常运维操作（')).toBe(true)
    expect(both.endsWith('…）')).toBe(true)
  })
})

describe('卡片长度兜底（第七轮 H1，同样适用于飞书样式卡片）', async () => {
  const { safeExternalLink, EXTERNAL_LINK_MAX } = await import('../../server/services/soc/telegram/format')
  const { sendText, htmlToPlain, editText } = await import('../../server/services/soc/telegram/api')
  /** 标签成对、没有截在标签中间：去掉合法标签后不剩任何 < 或 > */
  const wellFormed = (html: string) => {
    const open = (html.match(/<b>/g) ?? []).length
    const close = (html.match(/<\/b>/g) ?? []).length
    return open === close && !/[<>]/.test(html.replace(/<\/?b>/g, ''))
  }

  it('safeExternalLink 按规范化后的 href 判长度：1900 个汉字的链接编码后超限，不出按钮', () => {
    const han = `https://splunk.example.com/app/search?q=${'汉'.repeat(1900)}`
    expect(safeExternalLink(han)).toBeNull()
    expect(staffCardButtons({ ...STATE, resultsLink: han }, DOMAIN).flat().map((b) => b.text)).toEqual(['查看工单'])
    const ok = `https://s.example.com/${'a'.repeat(EXTERNAL_LINK_MAX - 'https://s.example.com/'.length)}`
    expect(safeExternalLink(ok)).toBe(ok)
    expect(safeExternalLink(ok + 'a')).toBeNull()
  })

  it('长规则名 + 长研判 + 带几百个 & 的链接：先去掉 Splunk 按钮，再收研判，转义后 ≤4096 且是完整 HTML', () => {
    const amp = `https://splunk.example.com/x?${Array.from({ length: 300 }, (_, i) => `a${i}=1`).join('&')}`.slice(0, EXTERNAL_LINK_MAX)
    const heavy = {
      ...STATE,
      rule: '"'.repeat(200),
      entity: '&'.repeat(128),
      analysis: { judgement: '"'.repeat(199) + 'a', advice: '"'.repeat(199) + 'b', missing: '"'.repeat(199) + 'c' },
      resultsLink: amp,
    }
    const { text, buttons } = renderStaffCard(heavy, DOMAIN)
    expect(text.length).toBeLessThanOrEqual(TG_TEXT_LIMIT)
    expect(wellFormed(text)).toBe(true)
    expect(text).toContain('研判')
    expect(buttons.flat().map((b) => b.text)).toEqual(['查看工单'])
    // 内容不重时 Splunk 按钮照常保留
    expect(renderStaffCard({ ...STATE, resultsLink: amp }, DOMAIN).buttons.flat().map((b) => b.text)).toEqual(['查看工单', '打开 Splunk'])
  })

  it('最极端：规则名、实体都塞满要转义的字符，两类卡片最后一档仍 ≤4096 且完整', () => {
    const worst = { ...STATE, rule: '"'.repeat(5000), entity: '"'.repeat(5000), analysis: { judgement: '"'.repeat(5000) + 'a', advice: '', missing: '' } }
    for (const text of [renderCustomerCard(worst), renderStaffCard(worst, DOMAIN).text]) {
      expect(text.length).toBeLessThanOrEqual(TG_TEXT_LIMIT)
      expect(wellFormed(text)).toBe(true)
    }
  })

  it("HTML 发送遇到 400 can't parse entities：去标签、反转义后按纯文本重发一次", async () => {
    tg.reset()
    tg.queue('sendMessage', { status: 400, body: { ok: false, error_code: 400, description: "Bad Request: can't parse entities: Unexpected end tag at byte offset 12" } })
    const res = await sendText(TOKEN, '-100123', '<b>P2 · A &amp; B</b>\n<a href="https://x.example/?a=1&amp;b=2">查看工单 →</a>', { parseMode: 'HTML', threadId: 525 })
    expect(res.ok).toBe(true)
    const calls = tg.of('sendMessage')
    expect(calls).toHaveLength(2)
    expect(calls[1].params.parse_mode).toBeUndefined()
    expect(calls[1].params.message_thread_id).toBe(525)
    expect(calls[1].params.text).toBe('P2 · A & B\n查看工单 → https://x.example/?a=1&b=2')
    tg.reset()
    tg.queue('sendMessage', { status: 400, body: { ok: false, error_code: 400, description: 'Bad Request: chat not found' } })
    expect((await sendText(TOKEN, '-100123', '<b>x</b>', { parseMode: 'HTML' })).ok).toBe(false)
    expect(tg.of('sendMessage')).toHaveLength(1)
    expect(htmlToPlain('&amp;lt;b&amp;gt;')).toBe('&lt;b&gt;')
  })

  it('editText：not modified 当成功；找不到 / 不可编辑 / 群迁移为 gone；其他失败不算 gone；按钮随编辑一起替换', async () => {
    const err = (description: string) => ({ status: 400, body: { ok: false, error_code: 400, description } })
    tg.reset()
    expect(await editText(TOKEN, '-1', 5, '<b>x</b>', { parseMode: 'HTML', buttons: [[{ text: '查看工单', url: 'https://sd.example.com/tickets/1' }]] })).toEqual({ ok: true })
    expect(tg.of('editMessageText')[0].params).toMatchObject({ chat_id: '-1', message_id: 5, parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: '查看工单', url: 'https://sd.example.com/tickets/1' }]] } })
    tg.queue('editMessageText', err('Bad Request: message is not modified: specified new message content and reply markup are exactly the same'))
    expect(await editText(TOKEN, '-1', 5, 'x')).toEqual({ ok: true })
    for (const d of ['Bad Request: message to edit not found', "Bad Request: message can't be edited", 'Bad Request: group chat was upgraded to a supergroup chat']) {
      tg.queue('editMessageText', err(d))
      expect(await editText(TOKEN, '-1', 5, 'x')).toMatchObject({ ok: false, gone: true })
    }
    tg.queue('editMessageText', { status: 500, body: { ok: false, error_code: 500, description: 'Internal Server Error' } })
    expect(await editText(TOKEN, '-1', 5, 'x')).toMatchObject({ ok: false, gone: false })
  })
})

describe('第九轮：目标标签、开放接口署名、内网地址、按钮退回链接', async () => {
  const { safeExternalLink } = await import('../../server/services/soc/telegram/format')
  const { withLinkFallback } = await import('../../server/services/soc/telegram/api')

  it('主实体取的是目的 IP 时标「目标」，取 src / user 时标「来源」', () => {
    expect(renderCustomerCard({ ...STATE, entity: '10.0.0.2', entityIsTarget: true })).toContain(`目标${I.SEP}10.0.0.2`)
    expect(renderCustomerCard({ ...STATE, entity: 'root', entityIsTarget: false })).toContain(`来源${I.SEP}root`)
    expect(renderStaffCard({ ...STATE, entity: '10.0.0.2', entityIsTarget: true }, DOMAIN).text).toContain(`目标${I.SEP}10.0.0.2`)
  })

  it('值班群回复：开放接口署名「服务台（API：Key 名）」；系统写「服务台」；人照写', () => {
    const base = { to: 'RESOLVED', closureCode: 'FALSE_POSITIVE' }
    expect(staffStatusReply({ ...base, actorUserId: null, actorName: 'Splunk 分诊（API：自动分诊）', actorSource: 'open_api' })).toBe('服务台（API：自动分诊） 已解决：误报')
    expect(staffStatusReply({ ...base, actorUserId: null, actorName: 'API：自动分诊', actorSource: 'open_api' })).toBe('服务台（API：自动分诊） 已解决：误报')
    expect(staffStatusReply({ ...base, actorUserId: null, actorName: 'SignalDesk', actorSource: null })).toBe('服务台 已解决：误报')
    expect(staffStatusReply({ ...base, actorUserId: null, actorName: '客户回信', actorSource: 'mail_reply' })).toBe('服务台 已解决：误报')
    expect(staffStatusReply({ ...base, actorUserId: 'u1', actorName: '张三', actorSource: 'telegram' })).toBe('张三 已解决：误报')
  })

  it('safeExternalLink 拦 localhost、127.0.0.0/8、::1、不带点的主机名；私网 IP 与普通域名放行', () => {
    for (const bad of ['http://localhost:8000/x', 'https://app.localhost/x', 'http://127.0.0.1/x', 'http://127.8.9.10:8089/x', 'http://[::1]/x', 'https://splunk/app', 'http://SPLUNK:8000/x']) {
      expect(safeExternalLink(bad)).toBeNull()
    }
    for (const ok of ['https://10.1.2.3:8000/x', 'https://192.168.1.5/x', 'https://siem.example.com/app/search', 'http://[2001:db8::1]/x']) {
      expect(safeExternalLink(ok)).not.toBeNull()
    }
    // 没配好的本机域名不出「查看工单」按钮（Telegram 不收）
    expect(staffCardButtons({ ...STATE, resultsLink: null }, 'http://localhost:5173')).toEqual([])
  })

  it('withLinkFallback：URL 按钮改写成正文末尾链接（转义、超长不放、超 4096 不放）；纯文本消息不补链接', () => {
    const btn = [[{ text: '查看工单', url: 'https://sd.example.com/tickets/a?x=1&y="2"' }, { text: '打开 Splunk', url: `https://s.example.com/${'a'.repeat(1100)}` }]]
    expect(withLinkFallback('<b>卡</b>', btn, 'HTML')).toBe('<b>卡</b>\n<a href="https://sd.example.com/tickets/a?x=1&amp;y=&quot;2&quot;">查看工单</a>')
    expect(withLinkFallback('卡', btn)).toBe('卡')
    const long = 'x'.repeat(TG_TEXT_LIMIT - 10)
    expect(withLinkFallback(long, btn, 'HTML')).toBe(long)
  })

  it('withLinkFallback：回调按钮没法改写成链接，正文末尾补「按钮不可用，请在网页处理」（第十轮 L1）', () => {
    const approve = [[{ text: '批准', callback_data: 'act:approve:1' }, { text: '驳回', callback_data: 'act:reject:1' }]]
    expect(withLinkFallback('<b>需要审批</b>', approve, 'HTML')).toBe('<b>需要审批</b>\n按钮不可用，请在网页处理')
    expect(withLinkFallback('需要审批：封禁 10.0.0.1', approve)).toBe('需要审批：封禁 10.0.0.1\n按钮不可用，请在网页处理')
  })
})

describe('第十轮：编辑时「内容没变」最先判，按钮退回与 HTML 退回接力', async () => {
  const { editText, sendText } = await import('../../server/services/soc/telegram/api')
  const err = (description: string) => ({ status: 400, body: { ok: false, error_code: 400, description } })
  const BTN = [[{ text: '查看工单', url: 'https://sd.example.com/tickets/1' }]]

  it('带按钮编辑、Telegram 回完整的「内容没变」原文（带 reply markup 字样）：只调一次，按钮不被去掉', async () => {
    tg.reset()
    tg.queue('editMessageText', err('Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message'))
    expect(await editText(TOKEN, '-1', 5, '<b>卡</b>', { parseMode: 'HTML', buttons: BTN })).toEqual({ ok: true })
    const calls = tg.of('editMessageText')
    expect(calls).toHaveLength(1)
    expect(calls[0].params.reply_markup).toEqual({ inline_keyboard: BTN })
  })

  it('先按钮被拒、再 HTML 解析失败：第二次纯文本重编辑沿用已去掉按钮、补好链接的参数（第十轮 L2）', async () => {
    tg.reset()
    tg.queue('editMessageText', err('Bad Request: BUTTON_URL_INVALID'))
    tg.queue('editMessageText', err("Bad Request: can't parse entities: unexpected end tag"))
    expect(await editText(TOKEN, '-1', 5, '<b>卡</b>', { parseMode: 'HTML', buttons: BTN })).toEqual({ ok: true })
    const calls = tg.of('editMessageText')
    expect(calls).toHaveLength(3)
    expect(calls[1].params.reply_markup).toEqual({ inline_keyboard: [] })
    expect(calls[2].params.reply_markup).toEqual({ inline_keyboard: [] })
    expect(calls[2].params.parse_mode).toBeUndefined()
    expect(calls[2].params.text).toBe('卡\n查看工单 https://sd.example.com/tickets/1')
  })

  it('发送同样接力：按钮被拒后再 HTML 失败，纯文本重发不带按钮、保留链接', async () => {
    tg.reset()
    tg.queue('sendMessage', err('Bad Request: BUTTON_URL_INVALID'))
    tg.queue('sendMessage', err("Bad Request: can't parse entities: unexpected end tag"))
    expect((await sendText(TOKEN, '-1', '<b>卡</b>', { parseMode: 'HTML', buttons: BTN })).ok).toBe(true)
    const calls = tg.of('sendMessage')
    expect(calls).toHaveLength(3)
    expect(calls[2].params.reply_markup).toBeUndefined()
    expect(calls[2].params.text).toBe('卡\n查看工单 https://sd.example.com/tickets/1')
  })

  it('回调按钮被拒（审批消息）：去掉键盘重发，正文末尾提示去网页处理', async () => {
    tg.reset()
    tg.queue('sendMessage', err('Bad Request: BUTTON_DATA_INVALID'))
    const res = await sendText(TOKEN, '-1', '需要审批：封禁 10.0.0.1', { buttons: [[{ text: '批准', callback_data: 'act:approve:1' }]] })
    expect(res.ok).toBe(true)
    const calls = tg.of('sendMessage')
    expect(calls).toHaveLength(2)
    expect(calls[1].params.reply_markup).toBeUndefined()
    expect(calls[1].params.text).toBe('需要审批：封禁 10.0.0.1\n按钮不可用，请在网页处理')
  })
})
