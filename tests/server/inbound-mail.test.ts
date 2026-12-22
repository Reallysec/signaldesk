// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * 邮件建单的回归测试。
 *
 * 重点全在 decideMailAction —— 邮件建单的经典事故是「建出太多单」而不是建不出单：
 * 系统发确认信 → 对方休假自动回复 → 又建一单 → 又发确认。这个纯函数是唯一的闸门，
 * 所以自动回复的每一种头、退信、自己发给自己都在这里穷举。
 *
 * 其余三条不变式：
 *  1. 幂等 —— (tenantId, messageId) 命中就跳过，IMAP 崩在标记已读之前不会重复建单。
 *  2. 忽略必须留痕 —— outcome=ignored + reason，否则「我发了邮件没建单」查不清。
 *  3. 跨租户工单号绝不追加评论 —— 降级成新建，不是静默丢弃、更不是跨租户写入。
 *
 * 全程不碰数据库、不连 IMAP：这里验的是判定与编排，Prisma 只当记录仪。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const queued: Array<{ queue: string; name: string; data: any }> = []

vi.mock('../../server/lib/queue', () => {
  const mk = (queue: string) => ({
    add: vi.fn(async (name: string, data: unknown) => {
      queued.push({ queue, name, data })
      return { id: 'job' }
    }),
    upsertJobScheduler: vi.fn(async () => ({})),
    removeJobScheduler: vi.fn(async () => true),
  })
  return {
    slaAttachQueue: mk('sla-attach'),
    slaCheckQueue: mk('sla-check'),
    notificationQueue: mk('notification'),
    aiTriageQueue: mk('ai-triage'),
    ldapSyncQueue: mk('ldap-sync'),
    retentionQueue: mk('retention'),
    automationQueue: mk('automation'),
    reportQueue: mk('report'),
    recurringTicketQueue: mk('recurring-ticket'),
    inboundMailQueue: mk('inbound-mail'),
  }
})

const assigned: Array<[string, string]> = []
vi.mock('../../server/services/assignment', () => ({
  autoAssignTicket: vi.fn(async (ticketId: string, tenantId: string) => {
    assigned.push([ticketId, tenantId])
  }),
}))

// 状态流转链路（乐观锁、时间线、审计）在 ticket-lifecycle 里有自己的真库测试，这里只看有没有被叫到
const reopened: any[] = []
vi.mock('../../server/services/ticket-lifecycle', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../server/services/ticket-lifecycle')>()
  return {
    ...real,
    changeTicketStatus: vi.fn(async (_tenantId: string, actor: unknown, ticket: any, status: string, opts: unknown) => {
      reopened.push({ actor, ticketId: ticket.id, status, opts })
      return { ok: true }
    }),
  }
})

const notified: any[] = []
vi.mock('../../server/services/notification', () => ({
  triggerNotification: vi.fn((event: string, ticket: unknown) => {
    notified.push({ event, ticket })
  }),
}))

const automated: any[] = []
vi.mock('../../server/services/automation-events', () => ({
  enqueueAutomation: vi.fn((job: unknown) => {
    automated.push(job)
  }),
  buildTicketFacts: (t: any) => ({ id: t.id }),
}))

vi.mock('../../server/lib/ticket-number', () => ({
  generateTicketNumber: vi.fn(async () => 'TKT-202609-000099'),
}))

// —— IMAP 与解析器桩：pollMailbox 的循环要靠它们喂信 ——
const imap = {
  messages: [] as Array<{ uid: number; source: Buffer }>,
  flagged: [] as number[],
}
vi.mock('imapflow', () => ({
  ImapFlow: class {
    async connect() {}
    async getMailboxLock() {
      return { release() {} }
    }
    // pollMailbox 先 search 再逐封 fetchOne（fetch 流里不能发别的命令，见 inbound-mail.ts）
    async search() {
      return imap.messages.map((m) => m.uid)
    }
    async fetchOne(uid: string) {
      return imap.messages.find((m) => String(m.uid) === uid) ?? null
    }
    async messageFlagsAdd(range: { uid: number }) {
      imap.flagged.push(range.uid)
    }
    async logout() {}
  },
}))
vi.mock('mailparser', () => ({
  // 邮件原文就是一段 JSON，省掉真的拼 MIME
  simpleParser: async (src: Buffer) => {
    const j = JSON.parse(src.toString())
    return {
      messageId: j.messageId,
      subject: j.subject,
      from: { value: [{ address: j.from, name: '' }] },
      headers: new Map(),
      text: j.text ?? '',
      date: null,
    }
  },
}))
// mailHostError 会对主机名做 DNS 解析；这里不连网
vi.mock('../../server/lib/outbound-url', () => ({ mailHostError: async () => null, mailLookup: {} }))
vi.mock('../../server/lib/secret-box', () => ({ decryptSecret: (v: string) => v }))

// —— Prisma 记录仪 ——
const db = {
  mailboxFind: null as any,
  processedFind: null as any,
  origin: null as { fromAddr: string } | null,
  processedCreated: [] as any[],
  ticketFind: null as any,
  comments: [] as any[],
  timelines: [] as any[],
  createdTickets: [] as any[],
  user: null as any,
  mailboxUpdates: [] as any[],
  /** 对外评论顺带刷新工单 updatedAt（services/ticket-comment.ts） */
  ticketTouches: [] as unknown[],
}

vi.mock('../../server/lib/prisma', () => ({
  prisma: {
    // 数组式事务：各操作已经是跑起来的 promise，等齐即可
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
    processedInboundMail: {
      // outcome=created 的查询是「这张单建单那封信」（mailFromRequester 认它的 fromAddr），其余是幂等查重
      findFirst: vi.fn(async (args?: { where?: { outcome?: string } }) => (args?.where?.outcome === 'created' ? db.origin : db.processedFind)),
      create: vi.fn(async ({ data }: any) => {
        db.processedCreated.push(data)
        return data
      }),
    },
    ticket: {
      findFirst: vi.fn(async () => db.ticketFind),
      updateMany: vi.fn(async (args: unknown) => {
        db.ticketTouches.push(args)
        return { count: 1 }
      }),
      create: vi.fn(async ({ data }: any) => {
        db.createdTickets.push(data)
        return { ...data, id: 'ticket-new', assignee: null }
      }),
    },
    ticketComment: {
      create: vi.fn(async ({ data }: any) => {
        db.comments.push(data)
        return { id: `comment-${db.comments.length}`, ...data }
      }),
    },
    ticketTimeline: {
      create: vi.fn(async ({ data }: any) => {
        db.timelines.push(data)
        return data
      }),
    },
    ticketTemplate: { findFirst: vi.fn(async () => null) },
    user: { findFirst: vi.fn(async () => db.user) },
    notificationChannel: { findMany: vi.fn(async () => []) },
    // 域名白名单读租户设置；测试里租户没配任何设置
    tenant: { findUnique: vi.fn(async () => ({ name: 't', displayName: null, settings: {} })) },
    inboundMailbox: {
      findFirst: vi.fn(async () => db.mailboxFind),
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async (args: any) => {
        db.mailboxUpdates.push(args)
        return { count: 1 }
      }),
    },
  },
}))

const {
  decideMailAction,
  fallbackMessageId,
  authResultsOf,
  htmlToText,
  processInboundMail,
  pollMailbox,
} = await import('../../server/services/inbound-mail')

const CTX = { selfAddresses: ['soc@example.com', 'Noreply@Example.com'] }
const MAILBOX = {
  id: 'mb1',
  tenantId: 'tenant-a',
  templateId: null,
  defaultPriority: 'P2',
}

function mail(over: Record<string, unknown> = {}) {
  return {
    messageId: '<m1@client>',
    subject: '打印机连不上网',
    fromAddress: 'alice@customer.com',
    returnPath: '<alice@customer.com>',
    body: '办公室的打印机今天早上开始连不上网了。',
    ...over,
  }
}

beforeEach(() => {
  db.ticketTouches = []
  queued.length = 0
  assigned.length = 0
  notified.length = 0
  automated.length = 0
  reopened.length = 0
  db.processedFind = null
  // mailTicket() 默认是 alice 发信建的单
  db.origin = { fromAddr: 'alice@customer.com' }
  db.processedCreated = []
  db.ticketFind = null
  db.comments = []
  db.timelines = []
  db.createdTickets = []
  db.user = null
  db.mailboxUpdates = []
  db.mailboxFind = null
  imap.messages = []
  imap.flagged = []
})

describe('decideMailAction — 正常报单', () => {
  it('普通新邮件建单', () => {
    expect(decideMailAction(mail(), CTX)).toEqual({ action: 'create' })
  })

  it('没有 Return-Path 头也照建 —— 很多客户端不写它', () => {
    expect(decideMailAction(mail({ returnPath: null }), CTX)).toEqual({ action: 'create' })
  })

  it('Auto-Submitted: no 是人手发的信，不拦', () => {
    expect(decideMailAction(mail({ autoSubmitted: 'no' }), CTX)).toEqual({ action: 'create' })
  })
})

describe('decideMailAction — 循环防护（自动回复的每一种头）', () => {
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['Auto-Submitted: auto-replied', { autoSubmitted: 'auto-replied' }, 'auto'],
    ['Auto-Submitted 带参数', { autoSubmitted: 'auto-replied; owner=vacation' }, 'auto'],
    ['Auto-Submitted: auto-generated', { autoSubmitted: 'auto-generated' }, 'auto'],
    ['X-Auto-Response-Suppress', { autoResponseSuppress: 'OOF, AutoReply' }, 'auto'],
    ['Precedence: bulk', { precedence: 'bulk' }, 'auto'],
    ['Precedence: auto_reply', { precedence: 'auto_reply' }, 'auto'],
    ['Precedence: list', { precedence: 'list' }, 'auto'],
    ['List-Id（邮件列表）', { listId: '<dev.list.example.com>' }, 'list'],
  ]

  for (const [name, over, prefix] of cases) {
    it(`${name} → 忽略`, () => {
      const d = decideMailAction(mail(over), CTX)
      expect(d.action).toBe('ignore')
      expect((d as { reason: string }).reason.startsWith(prefix)).toBe(true)
    })
  }

  it('大小写不敏感', () => {
    expect(decideMailAction(mail({ precedence: 'BULK' }), CTX).action).toBe('ignore')
    expect(decideMailAction(mail({ autoSubmitted: 'AUTO-REPLIED' }), CTX).action).toBe('ignore')
  })

  it('自动回复即使主题带工单号也拦掉 —— 否则循环换成评论刷屏', () => {
    const d = decideMailAction(
      mail({ subject: 'Re: [TKT-202609-000042] 打印机', autoSubmitted: 'auto-replied' }),
      CTX
    )
    expect(d.action).toBe('ignore')
  })
})

describe('decideMailAction — 退信与自发', () => {
  it('Return-Path: <> 是退信', () => {
    const d = decideMailAction(mail({ returnPath: '<>' }), CTX)
    expect(d).toMatchObject({ action: 'ignore' })
    expect((d as any).reason).toContain('bounce')
  })

  it('MAILER-DAEMON 忽略（大小写不敏感）', () => {
    expect(decideMailAction(mail({ fromAddress: 'MAILER-DAEMON@mx.example.com' }), CTX).action).toBe(
      'ignore'
    )
  })

  it('postmaster 忽略', () => {
    expect(decideMailAction(mail({ fromAddress: 'postmaster@mx.example.com' }), CTX).action).toBe(
      'ignore'
    )
  })

  it('发件人为空忽略', () => {
    expect(decideMailAction(mail({ fromAddress: '' }), CTX).action).toBe('ignore')
    expect(decideMailAction(mail({ fromAddress: null }), CTX).action).toBe('ignore')
  })

  it('本系统自己的发件地址忽略 —— 这是死循环的第一道闸', () => {
    const d = decideMailAction(mail({ fromAddress: 'soc@example.com' }), CTX)
    expect(d).toMatchObject({ action: 'ignore' })
    expect((d as any).reason).toContain('self-sent')
  })

  it('自发判定大小写不敏感', () => {
    expect(decideMailAction(mail({ fromAddress: 'NOREPLY@example.com' }), CTX).action).toBe('ignore')
  })

  it('自发判定优先于工单号匹配', () => {
    const d = decideMailAction(
      mail({ fromAddress: 'soc@example.com', subject: '[TKT-202609-000042] 通知' }),
      CTX
    )
    expect(d.action).toBe('ignore')
  })

  it('没有配任何发件地址时不误伤', () => {
    expect(decideMailAction(mail(), { selfAddresses: [] })).toEqual({ action: 'create' })
  })
})

describe('decideMailAction — 主题里的工单号', () => {
  it('主题带工单号 → 追加评论', () => {
    expect(decideMailAction(mail({ subject: '[TKT-202609-000042] 打印机' }), CTX)).toEqual({
      action: 'comment',
      ticketNumber: 'TKT-202609-000042',
    })
  })

  it('Re: / 转发前缀不影响', () => {
    expect(
      decideMailAction(mail({ subject: 'Re: 答复: [TKT-202609-000042] 打印机' }), CTX)
    ).toMatchObject({ action: 'comment', ticketNumber: 'TKT-202609-000042' })
  })

  it('工单号在主题末尾也认', () => {
    expect(decideMailAction(mail({ subject: '打印机 TKT-202609-000042' }), CTX)).toMatchObject({
      action: 'comment',
    })
  })

  it('7 位序号也认 —— padStart(6) 只是下限', () => {
    expect(decideMailAction(mail({ subject: '[TKT-202609-1000042] x' }), CTX)).toMatchObject({
      action: 'comment',
      ticketNumber: 'TKT-202609-1000042',
    })
  })

  it('格式不对 → 当新单，不去猜', () => {
    for (const subject of [
      '[TKT-2026-000042] 位数不对',
      '[TKT-202609-42] 序号太短',
      '[PRB-202609-000042] 这是问题单不是工单',
      '[TICKET-202609-000042] 前缀不对',
      'TKT202609000042 少了连字符',
    ]) {
      expect(decideMailAction(mail({ subject }), CTX)).toEqual({ action: 'create' })
    }
  })

  it('没有主题 → 当新单', () => {
    expect(decideMailAction(mail({ subject: null }), CTX)).toEqual({ action: 'create' })
  })
})

describe('processInboundMail — 幂等与留痕', () => {
  it('已处理过的 messageId 直接跳过，不重复建单', async () => {
    db.processedFind = { outcome: 'created', ticketId: 'ticket-old' }
    const r = await processInboundMail(MAILBOX, mail(), CTX)
    expect(r).toMatchObject({ reason: 'duplicate', ticketId: 'ticket-old' })
    expect(db.createdTickets).toHaveLength(0)
  })

  it('并发写撞唯一约束（P2002）时吞掉，不让整封信处理失败', async () => {
    const { prisma } = await import('../../server/lib/prisma')
    vi.mocked(prisma.processedInboundMail.create).mockRejectedValueOnce(
      Object.assign(new Error('unique'), { code: 'P2002' })
    )
    await expect(processInboundMail(MAILBOX, mail(), CTX)).resolves.toMatchObject({
      outcome: 'created',
    })
  })

  it('缺 Message-ID 时用发件人+主题+日期的哈希当幂等键', () => {
    const m = { fromAddress: 'a@b.c', subject: 'x', date: new Date('2026-09-07T00:00:00Z') }
    expect(fallbackMessageId(m)).toBe(fallbackMessageId({ ...m }))
    expect(fallbackMessageId(m)).not.toBe(fallbackMessageId({ ...m, subject: 'y' }))
    expect(fallbackMessageId(m).startsWith('no-msgid:')).toBe(true)
  })

  it('忽略也要落一条带 reason 的记录 —— 否则没建单永远查不清', async () => {
    const r = await processInboundMail(MAILBOX, mail({ autoSubmitted: 'auto-replied' }), CTX)
    expect(r.outcome).toBe('ignored')
    expect(db.processedCreated).toHaveLength(1)
    expect(db.processedCreated[0]).toMatchObject({
      tenantId: 'tenant-a',
      mailboxId: 'mb1',
      outcome: 'ignored',
    })
    expect(db.processedCreated[0].reason).toContain('auto')
    expect(db.createdTickets).toHaveLength(0)
  })
})

describe('processInboundMail — 建单走完整下游链路', () => {
  it('工单号 → SLA 挂载 → 自动分派 → 通知 → 自动化规则，一条不少', async () => {
    const r = await processInboundMail(MAILBOX, mail(), CTX)
    expect(r.outcome).toBe('created')

    const t = db.createdTickets[0]
    expect(t.ticketNumber).toBe('TKT-202609-000099')
    expect(t.tenantId).toBe('tenant-a')
    expect(t.priority).toBe('P2') // 邮箱的 defaultPriority
    expect(t.source).toBe('CUSTOMER')

    expect(queued.filter((q) => q.queue === 'sla-attach')).toHaveLength(1)
    expect(assigned).toEqual([['ticket-new', 'tenant-a']])
    expect(notified[0].event).toBe('TICKET_CREATED')
    expect(automated[0]).toMatchObject({ trigger: 'TICKET_CREATED', tenantId: 'tenant-a' })
  })

  it('发件人匹配不到本租户用户时照样建单，地址记进 customerName', async () => {
    await processInboundMail(MAILBOX, mail(), CTX)
    const t = db.createdTickets[0]
    expect(t.createdById).toBeUndefined()
    expect(t.customerName).toBe('alice@customer.com')
  })

  it('发件人是本租户用户时挂上 createdById', async () => {
    db.user = { id: 'user-1', name: '爱丽丝' }
    await processInboundMail(MAILBOX, mail(), CTX)
    expect(db.createdTickets[0]).toMatchObject({ createdById: 'user-1', customerName: '爱丽丝' })
  })

  it('空主题空正文也建得出来（title/description 非空列）', async () => {
    await processInboundMail(MAILBOX, mail({ subject: '', body: '' }), CTX)
    expect(db.createdTickets[0].title).toBeTruthy()
    expect(db.createdTickets[0].description).toBeTruthy()
  })
})

/** 邮件建单、发件人不是本租户用户时的工单：customerName 记的是发件地址 */
const mailTicket = (over: Record<string, unknown> = {}) => ({
  id: 'ticket-42', ticketNumber: 'TKT-202609-000042', title: '打印机', priority: 'P2', status: 'IN_PROGRESS',
  assigneeId: 'u-assignee', createdById: null, customerName: 'alice@customer.com', ...over,
})

describe('外部发件人单的「报单人」认建单那封信的发件地址（与出站回信同一来源）', () => {
  it('customerName 被改过：原始发件人的回信仍是对外评论', async () => {
    db.ticketFind = mailTicket({ customerName: 'Alice（财务部）' })
    await processInboundMail(MAILBOX, mail({ subject: 'Re: [TKT-202609-000042] 打印机' }), CTX)
    expect(db.comments[0]).toMatchObject({ isInternal: false })
    // 对外评论顺带刷新工单 updatedAt（开放接口增量拉取靠它），按租户限定
    expect(db.ticketTouches).toEqual([{ where: { id: 'ticket-42', tenantId: 'tenant-a' }, data: { updatedAt: expect.any(Date) } }])
  })

  it('customerName 被改成第三方地址：那个地址的回信仍是内部评论', async () => {
    db.ticketFind = mailTicket({ customerName: 'mallory@evil.test' })
    await processInboundMail(
      MAILBOX,
      mail({ subject: 'Re: [TKT-202609-000042] 打印机', fromAddress: 'mallory@evil.test', returnPath: '<mallory@evil.test>' }),
      CTX
    )
    expect(db.comments[0]).toMatchObject({ isInternal: true })
    // 内部评论不刷新
    expect(db.ticketTouches).toEqual([])
  })

  it('没有建单记录（不是邮件建的单）：同地址的回信也不算报单人', async () => {
    db.origin = null
    db.ticketFind = mailTicket()
    await processInboundMail(MAILBOX, mail({ subject: 'Re: [TKT-202609-000042] 打印机' }), CTX)
    expect(db.comments[0]).toMatchObject({ isInternal: true })
  })
})

describe('冒充报单人的回信（收件箱配了可信认证服务器）', () => {
  const BOX = { ...MAILBOX, trustedAuthservId: 'mx.corp.com' }
  const reply = (authResults: string | null) => mail({ subject: 'Re: [TKT-202609-000042] 打印机', authResults })

  it.each([
    ['dmarc=fail', 'mx.corp.com; dmarc=fail header.from=customer.com'],
    ['可信服务器没写结论，发件方自己塞了 pass', 'mx.evil.test; dmarc=pass header.from=customer.com'],
  ])('%s：存为内部评论、不重开，时间线注明', async (_name, auth) => {
    db.ticketFind = mailTicket({ status: 'RESOLVED' })
    await processInboundMail(BOX, reply(auth), CTX)
    expect(db.comments[0]).toMatchObject({ isInternal: true })
    expect(reopened).toEqual([])
    expect(JSON.stringify(db.timelines)).toContain('认证未通过')
  })

  it('认证通过：照旧算报单人发言', async () => {
    db.ticketFind = mailTicket()
    await processInboundMail(BOX, reply('mx.corp.com; dmarc=pass header.from=customer.com'), CTX)
    expect(db.comments[0]).toMatchObject({ isInternal: false })
  })

  it('没配可信服务器：无从判断，照旧按地址认', async () => {
    db.ticketFind = mailTicket()
    await processInboundMail(MAILBOX, reply('mx.evil.test; dmarc=fail'), CTX)
    expect(db.comments[0]).toMatchObject({ isInternal: false })
  })
})

describe('decideMailAction — 非标准自动回复（X-Autoreply 头 / 主题前缀）', () => {
  const T = 'TKT-202609-000042'
  it.each([
    ['X-Autoreply', { autoReplyHeader: 'yes' }],
    ['Automatic reply:', { subject: `Automatic reply: [${T}] 打印机` }],
    ['Re: 之后的 Auto-Reply', { subject: `Re: Auto-Reply: [${T}] 打印机` }],
    ['Out of Office', { subject: `OUT OF OFFICE: [${T}] 打印机` }],
    ['自动回复', { subject: `自动回复：[${T}] 打印机` }],
    ['回复: 自动答复', { subject: `回复: 自动答复: [${T}] 打印机` }],
    ['Undeliverable', { subject: `Undeliverable: [${T}] 打印机` }],
    ['Delivery Status Notification', { subject: `Delivery Status Notification (Failure) [${T}]` }],
  ])('%s + 工单号 → 评论但标 autoReply', (_name, over) => {
    const d = decideMailAction(mail({ subject: `Re: [${T}] 打印机`, ...over }), CTX)
    expect(d).toEqual({ action: 'comment', ticketNumber: T, autoReply: true })
  })

  it('自动回复不带工单号 → 忽略，不建单', () => {
    const d = decideMailAction(mail({ subject: 'Out of Office: 本周休假' }), CTX)
    expect(d.action).toBe('ignore')
  })

  it('主题里只是提到 auto-reply 的真人报单不误伤', () => {
    expect(decideMailAction(mail({ subject: 'Auto-Reply 功能坏了' }), CTX)).toEqual({ action: 'create' })
    expect(decideMailAction(mail({ subject: '自动回复规则怎么设置' }), CTX)).toEqual({ action: 'create' })
  })

  it('自动回复落内部评论：不重开已结案的单，不通知报单人，即便来自原始发件人', async () => {
    db.ticketFind = mailTicket({ status: 'RESOLVED' })
    await processInboundMail(MAILBOX, mail({ subject: 'Automatic reply: [TKT-202609-000042] 打印机' }), CTX)
    expect(db.comments[0]).toMatchObject({ isInternal: true, authorId: null })
    expect(reopened).toHaveLength(0)
    expect((notified.at(-1)!.ticket as { createdById: string | null }).createdById).toBeNull()
    expect(db.timelines[0].metadata).toMatchObject({ autoReply: true, fromRequester: false })
  })
})

describe('processInboundMail — 回信落回原工单', () => {
  it('工单号命中 → 追加评论，不建新单；报单人（同一地址）的回信是对外评论', async () => {
    db.ticketFind = mailTicket()
    const r = await processInboundMail(
      MAILBOX,
      mail({ subject: 'Re: [TKT-202609-000042] 打印机' }),
      CTX
    )
    expect(r).toMatchObject({ outcome: 'commented', ticketId: 'ticket-42' })
    expect(db.comments[0]).toMatchObject({ ticketId: 'ticket-42', isInternal: false, authorId: null })
    expect(db.createdTickets).toHaveLength(0)
  })

  it('门户报单人用邮件回信（地址大小写不同）：挂上他的 authorId（门户显示「我」），对外评论', async () => {
    db.ticketFind = mailTicket({ createdById: 'u-reporter', customerName: 'Alice' })
    db.user = { id: 'u-reporter', name: 'Alice', email: 'Alice@Customer.com', role: 'CUSTOMER_USER' }
    await processInboundMail(MAILBOX, mail({ subject: 'Re: [TKT-202609-000042] 打印机' }), CTX)
    expect(db.comments[0]).toMatchObject({ authorId: 'u-reporter', isInternal: false })
  })

  it('H1 伪造分析员地址回信：不挂 authorId（门户不会显示成「服务台」），落内部评论，不通知报单人', async () => {
    const { prisma } = await import('../../server/lib/prisma')
    db.ticketFind = mailTicket({ createdById: 'u-reporter', customerName: 'Alice' })
    // 单子的创建人是报单人，但这封信来自分析员的地址
    vi.mocked(prisma.user.findFirst).mockImplementationOnce(async () => ({
      id: 'u-reporter', email: 'alice@customer.com', role: 'CUSTOMER_USER',
    }) as any)
    await processInboundMail(
      MAILBOX,
      mail({ subject: 'Re: [TKT-202609-000042] 打印机', fromAddress: 'analyst@soc.example.com', returnPath: '<analyst@soc.example.com>' }),
      CTX
    )
    expect(db.comments[0]).toMatchObject({ authorId: null, isInternal: true })
    expect((notified.at(-1)!.ticket as { createdById: string | null }).createdById).toBeNull()
    // 来源记在时间线上：内部视图据此标「来自邮件：地址」，冒充的信不会看起来像同事写的
    expect(db.timelines[0]).toMatchObject({
      action: 'EMAIL_REPLIED',
      metadata: { commentId: 'comment-1', from: 'analyst@soc.example.com', fromRequester: false },
    })
  })

  it('超长的发件地址 / 显示名截到 320 字符（作者名、时间线来源都不会被撑爆）', async () => {
    db.ticketFind = mailTicket()
    const long = 'a'.repeat(400)
    await processInboundMail(
      MAILBOX,
      mail({ subject: 'Re: [TKT-202609-000042] x', fromName: long, fromAddress: `${long}@x.test`, returnPath: `<${long}@x.test>` }),
      CTX
    )
    expect(db.comments[0].authorName).toHaveLength(320)
    expect(db.timelines[0].metadata.from).toHaveLength(320)
  })

  it('H1 第三方（转发链上的同事）回信：内部评论，已结案的单不重开', async () => {
    for (const status of ['RESOLVED', 'CLOSED']) {
      reopened.length = 0
      db.comments = []
      db.ticketFind = mailTicket({ status })
      await processInboundMail(
        MAILBOX,
        mail({ subject: 'Re: [TKT-202609-000042] x', fromAddress: 'bob@customer.com', returnPath: '<bob@customer.com>', messageId: `<bob-${status}@c>` }),
        CTX
      )
      expect(db.comments[0].isInternal).toBe(true)
      expect(reopened).toHaveLength(0)
    }
  })

  it('回信落成评论后触发 TICKET_COMMENTED，负责人才知道客户回了', async () => {
    db.ticketFind = mailTicket()
    await processInboundMail(MAILBOX, mail({ subject: 'Re: [TKT-202609-000042] 打印机', fromName: 'Alice' }), CTX)
    expect(notified).toHaveLength(1)
    expect(notified[0].event).toBe('TICKET_COMMENTED')
    expect(notified[0].ticket).toMatchObject({ id: 'ticket-42', tenantId: 'tenant-a', assigneeId: 'u-assignee' })
    // 机器触发不冒充任何人
    expect((notified[0].ticket as any).actorId).toBeUndefined()
  })

  it('已结案工单收到回信 → 走 changeTicketStatus 重开为 REOPENED，通知里的状态跟着变', async () => {
    for (const status of ['RESOLVED', 'CLOSED']) {
      reopened.length = 0
      notified.length = 0
      db.ticketFind = mailTicket({ status })
      await processInboundMail(MAILBOX, mail({ subject: 'Re: [TKT-202609-000042] 还是不行', fromName: 'Alice', messageId: `<re-${status}@client>` }), CTX)
      expect(reopened).toHaveLength(1)
      expect(reopened[0]).toMatchObject({ ticketId: 'ticket-42', status: 'REOPENED', actor: { userId: null, name: 'Alice' } })
      // 来源标成 mail_reply：Telegram 状态通报据此写「客户邮件回信」，不把发件人发进群
      expect(reopened[0].opts).toMatchObject({ reason: '客户邮件回信', origin: { source: 'mail_reply' } })
      expect((notified[0].ticket as any).status).toBe('REOPENED')
    }
  })

  it('未结案工单收到回信不碰状态', async () => {
    db.ticketFind = { id: 'ticket-42', status: 'IN_PROGRESS' }
    await processInboundMail(MAILBOX, mail({ subject: 'Re: [TKT-202609-000042] x' }), CTX)
    expect(reopened).toHaveLength(0)
  })

  it('评论查询按 tenantId 过滤 —— 别的租户的工单号在本租户就是不存在', async () => {
    const { prisma } = await import('../../server/lib/prisma')
    db.ticketFind = { id: 'ticket-42' }
    await processInboundMail(MAILBOX, mail({ subject: '[TKT-202609-000042] x' }), CTX)
    expect(vi.mocked(prisma.ticket.findFirst).mock.calls[0][0]).toMatchObject({
      where: { ticketNumber: 'TKT-202609-000042', tenantId: 'tenant-a', isDeleted: false },
    })
  })

  it('工单号属于别的租户（本租户查不到）→ 降级建新单，不静默丢弃', async () => {
    db.ticketFind = null
    const r = await processInboundMail(MAILBOX, mail({ subject: '[TKT-202609-000042] x' }), CTX)
    expect(r.outcome).toBe('created')
    expect(db.comments).toHaveLength(0)
    expect(db.processedCreated[0].reason).toContain('不存在')
  })
})

describe('pollMailbox — 一封毒信不堵死整个邮箱', () => {
  const box = () => ({
    id: 'mb1', tenantId: 'tenant-a', templateId: null, defaultPriority: 'P2',
    host: 'imap', port: 993, secure: true, username: 'u', password: 'p', folder: 'INBOX', enabled: true,
  })
  const src = (o: Record<string, unknown>) => Buffer.from(JSON.stringify(o))

  it('中间一封处理抛错：留痕 ignored + 标已读，后面的信照常建单，整轮不抛', async () => {
    const { prisma } = await import('../../server/lib/prisma')
    db.mailboxFind = box()
    imap.messages = [
      { uid: 1, source: src({ messageId: '<a>', subject: 'A', from: 'a@c.com', text: 'x' }) },
      { uid: 2, source: src({ messageId: '<b>', subject: 'B', from: 'b@c.com', text: 'x' }) },
      { uid: 3, source: src({ messageId: '<c>', subject: 'C', from: 'c@c.com', text: 'x' }) },
    ]
    // 第二封建单时炸（模板被删那类错误）
    vi.mocked(prisma.ticket.create).mockImplementationOnce(async ({ data }: any) => {
      db.createdTickets.push(data)
      return { ...data, id: 'ticket-new', assignee: null }
    })
    vi.mocked(prisma.ticket.create).mockRejectedValueOnce(new Error('模板不存在'))

    const stats = await pollMailbox('mb1', 'tenant-a')
    expect(stats).toEqual({ created: 2, commented: 0, ignored: 1 })
    expect(imap.flagged).toEqual([1, 2, 3])
    const poisoned = db.processedCreated.find((r) => r.messageId === '<b>')
    expect(poisoned).toMatchObject({ outcome: 'ignored' })
    expect(poisoned.reason).toContain('模板不存在')
    // 整轮成功，lastError 清空
    expect(db.mailboxUpdates.at(-1).data.lastError).toBeNull()
  })

  it('留痕本身失败（库不可用）时不标已读，这封信留给下一轮', async () => {
    const { prisma } = await import('../../server/lib/prisma')
    db.mailboxFind = box()
    imap.messages = [
      { uid: 7, source: src({ messageId: '<x>', subject: 'X', from: 'x@c.com', text: 'x' }) },
    ]
    vi.mocked(prisma.ticket.create).mockRejectedValueOnce(new Error('db down'))
    vi.mocked(prisma.processedInboundMail.create).mockRejectedValueOnce(new Error('db down'))

    await expect(pollMailbox('mb1', 'tenant-a')).rejects.toThrow()
    expect(imap.flagged).toEqual([])
  })
})

describe('正文提取', () => {
  it('HTML 降级成文本时去掉标签与 script/style', () => {
    const out = htmlToText(
      '<style>p{}</style><p>第一段</p><p>第二段</p><script>alert(1)</script>'
    )
    expect(out).toBe('第一段\n第二段')
  })

  it('未闭合的标签与脚本不会让耗时按平方增长', () => {
    const started = Date.now()
    htmlToText('<'.repeat(2_000_000))
    htmlToText('<script '.repeat(250_000))
    htmlToText('<br '.repeat(500_000))
    htmlToText('<style>' + '</style '.repeat(250_000))
    authResultsOf('mx.example.com;' + ' '.repeat(300_000) + 'x')
    expect(Date.now() - started).toBeLessThan(2000)
    expect(htmlToText('<p>正文</p><script>没闭合')).toBe('正文')
    // 正文排在很大的内嵌图片后面也要留得住
    expect(htmlToText(`<img src="data:image/png;base64,${'A'.repeat(1_000_000)}"><p>正文</p>`)).toBe('正文')
  })

  it('结束标签带空白也认，后面的正文留得住；script 开头的其他标签名不误伤', () => {
    expect(htmlToText('<style>p{}</style >Server is down')).toBe('Server is down')
    expect(htmlToText('<style>p{}</style\n>Server is down')).toBe('Server is down')
    expect(htmlToText('<scripted>still broken</scripted>')).toBe('still broken')
  })

  it('常见实体还原', () => {
    expect(htmlToText('<p>a &amp; b &lt;c&gt;</p>')).toBe('a & b <c>')
  })
})

describe('D7 邮件里的 NUL：剥掉后照常建单，不丢信', () => {
  const NUL = String.fromCharCode(0)
  const box = () => ({
    id: 'mb1', tenantId: 'tenant-a', templateId: null, defaultPriority: 'P2',
    host: 'imap', port: 993, secure: true, username: 'u', password: 'p', folder: 'INBOX', enabled: true,
  })

  /** 像 Postgres 一样拒收带 NUL 的写入（22021） */
  async function pgLikeRejectsNul() {
    const { prisma } = await import('../../server/lib/prisma')
    const { containsNul } = await import('../../server/lib/nul-bytes')
    const guard = (push: (d: any) => void, ret: (d: any) => any) => async ({ data }: any) => {
      if (containsNul(data)) throw new Error('PostgresError { code: "22021" }')
      push(data)
      return ret(data)
    }
    vi.mocked(prisma.ticket.create).mockImplementation(
      guard((d) => db.createdTickets.push(d), (d) => ({ ...d, id: 'ticket-new', assignee: null })) as any
    )
    vi.mocked(prisma.processedInboundMail.create).mockImplementation(guard((d) => db.processedCreated.push(d), (d) => d) as any)
    vi.mocked(prisma.ticketComment.create).mockImplementation(guard((d) => db.comments.push(d), (d) => d) as any)
  }

  it('主题 / 正文 / 发件人 / Message-ID 带 NUL：建单成功，落库内容不含 NUL', async () => {
    await pgLikeRejectsNul()
    const r = await processInboundMail(
      MAILBOX,
      mail({ messageId: `<m${NUL}1@client>`, subject: `打印机${NUL}连不上网`, fromName: `Ali${NUL}ce`, body: `正文${NUL}内容` }),
      CTX
    )
    expect(r.outcome).toBe('created')
    expect(db.createdTickets[0]).toMatchObject({ title: '打印机连不上网', description: '正文内容' })
    expect(db.processedCreated[0]).toMatchObject({ messageId: '<m1@client>', outcome: 'created' })
  })

  it('回信落评论时同样剥掉', async () => {
    await pgLikeRejectsNul()
    db.ticketFind = { id: 't-42', ticketNumber: 'TKT-202609-000042', status: 'IN_PROGRESS', title: 'x', priority: 'P3' }
    const r = await processInboundMail(MAILBOX, mail({ subject: 'Re: [TKT-202609-000042] x', body: `还是${NUL}不行` }), CTX)
    expect(r.outcome).toBe('commented')
    expect(db.comments[0].content).toBe('还是不行')
  })

  it('整轮轮询：带 NUL 的信照常建单并标已读，不会卡在未读把邮箱堵死', async () => {
    await pgLikeRejectsNul()
    db.mailboxFind = box()
    imap.messages = [
      { uid: 9, source: Buffer.from(JSON.stringify({ messageId: '<n>', subject: `坏${NUL}信`, from: 'n@c.com', text: `x${NUL}y` })) },
    ]
    const stats = await pollMailbox('mb1', 'tenant-a')
    expect(stats).toEqual({ created: 1, commented: 0, ignored: 0 })
    expect(imap.flagged).toEqual([9])
    expect(db.createdTickets[0].title).toBe('坏信')
  })
})
