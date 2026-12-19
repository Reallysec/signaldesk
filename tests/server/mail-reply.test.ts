// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi } from 'vitest'

/**
 * 邮件建单出站回信的纯函数：头部清洗（防邮件头注入）、收件人校验、线程头、主题、正文署名。
 * 投递链路（真库 + 真 Redis）在 mail-reply-db.test.ts。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

// inbound-mail 会 import lib/queue（模块加载即建 BullMQ 队列、连 Redis）；这里只用它的纯函数
vi.mock('../../server/lib/queue', () => {
  const fake = { add: vi.fn(), upsertJobScheduler: vi.fn(), removeJobScheduler: vi.fn() }
  return { slaAttachQueue: fake, notificationQueue: fake, aiTriageQueue: fake, automationQueue: fake, inboundMailQueue: fake }
})

/**
 * 原始头断言：sendEmail 走真 nodemailer，只把 SMTP 换成 streamTransport（把整封信生成成字节，不连网），
 * 看最终发出去的 RFC 5322 原文 —— 防注入是否成立要看编码后的头，不是看传进去的对象。
 */
const rawMessages: string[] = []
vi.mock('nodemailer', async (importOriginal) => {
  const real = await importOriginal<typeof import('nodemailer')>()
  const createTransport = () => {
    const t = real.default.createTransport({ streamTransport: true, buffer: true, newline: 'unix' })
    const sendMail = t.sendMail.bind(t)
    ;(t as unknown as { sendMail: unknown }).sendMail = async (opts: unknown) => {
      const info = (await sendMail(opts as never)) as unknown as { message: Buffer; messageId: string }
      rawMessages.push(info.message.toString())
      return info
    }
    return t
  }
  return { ...real, default: { ...real.default, createTransport } }
})
// smtpHostError 会对主机名做 DNS 解析；这里不连网
vi.mock('../../server/lib/outbound-url', () => ({ smtpHostError: async () => null, smtpGetSocket: () => {} }))

const {
  stripHeaderBreaks,
  safeMailAddress,
  safeMessageId,
  replySubject,
  threadHeaders,
  replyMessageId,
  buildReplyBody,
  mailReplyJobId,
  mailReplyLimits,
  mailAuthVerdict,
  domainsAligned,
  buildReplyPayload,
} = await import('../../server/services/mail-reply')
const { sendEmail } = await import('../../server/services/email')
const { decideMailAction, authResultsOf } = await import('../../server/services/inbound-mail')

const NUM = 'TKT-202610-000042'

describe('头部清洗', () => {
  it('CR / LF / 其它控制字符与 Unicode 行分隔符都换成空格', () => {
    expect(stripHeaderBreaks('a\r\nBcc: x@evil.test')).toBe('a Bcc: x@evil.test')
    const [ls, ps] = [String.fromCharCode(0x2028), String.fromCharCode(0x2029)]
    expect(stripHeaderBreaks(`a${ls}b${ps}c${String.fromCharCode(0)}d${String.fromCharCode(0x7f)}e	f`)).toBe('a b c d e f')
  })
})

describe('收件人地址', () => {
  it('普通地址放行', () => {
    expect(safeMailAddress(' alice@customer.test ')).toBe('alice@customer.test')
  })
  it.each([
    ['带换行（头注入）', 'alice@customer.test\r\nBcc: x@evil.test'],
    ['逗号拼出多个收件人', 'alice@customer.test,x@evil.test'],
    ['分号', 'alice@customer.test;x@evil.test'],
    ['显示名形式', 'Alice <alice@customer.test>'],
    ['空白', 'alice @customer.test'],
    ['没有域名', 'alice@'],
    ['空', ''],
    ['超长', `${'a'.repeat(320)}@x.test`],
  ])('%s → 拒绝', (_name, addr) => {
    expect(safeMailAddress(addr)).toBeNull()
  })
})

describe('Message-ID', () => {
  it('合法的 <id@host> 放行', () => {
    expect(safeMessageId('<abc.123@mail.customer.test>')).toBe('<abc.123@mail.customer.test>')
  })
  it('inbound-mail 缺 Message-ID 时的替代键 no-msgid:<hash> 不是真 ID，滤掉', () => {
    expect(safeMessageId('no-msgid:0123456789abcdef')).toBeNull()
  })
  it('带换行 / 空白 / 多个尖括号的滤掉', () => {
    expect(safeMessageId('<a@b>\r\nBcc: x@evil.test')).toBeNull()
    expect(safeMessageId('<a b@c>')).toBeNull()
    expect(safeMessageId('<a@b><c@d>')).toBeNull()
  })
})

describe('线程头', () => {
  it('In-Reply-To 是最近一封；References 按时间排、去重、丢非法', () => {
    const h = threadHeaders(['<1@x>', 'no-msgid:abc', '<2@x>', '<1@x>', '<3@x>'])
    expect(h.inReplyTo).toBe('<3@x>')
    expect(h.references).toEqual(['<1@x>', '<2@x>', '<3@x>'])
  })
  it('超过上限时保留首封（会话根）+ 最近若干封', () => {
    const ids = Array.from({ length: 30 }, (_, i) => `<${i}@x>`)
    const h = threadHeaders(ids)
    expect(h.references).toHaveLength(10)
    expect(h.references?.[0]).toBe('<0@x>')
    expect(h.references?.at(-1)).toBe('<29@x>')
  })
  it('一个合法 ID 都没有时不带线程头', () => {
    expect(threadHeaders(['no-msgid:1', null, undefined])).toEqual({})
  })
})

describe('主题', () => {
  it('Re: [工单号] 工单标题', () => {
    expect(replySubject(NUM, 'VPN 连不上')).toBe(`Re: [${NUM}] VPN 连不上`)
  })
  it('标题里已有 Re: 与工单号时不重复', () => {
    expect(replySubject(NUM, `RE: 回复: [${NUM}] VPN 连不上`)).toBe(`Re: [${NUM}] VPN 连不上`)
  })
  it('标题为空时只有工单号', () => {
    expect(replySubject(NUM, '')).toBe(`Re: [${NUM}]`)
  })
  it('主题里的换行被清掉（防 Bcc 注入）', () => {
    const s = replySubject(NUM, 'hi\r\nBcc: x@evil.test')
    expect(s).not.toMatch(/[\r\n]/)
  })
  it('超长主题截断后工单号仍在，回复能被 inbound-mail 归档回原单', () => {
    const s = replySubject(NUM, 'x'.repeat(5000))
    expect(s.length).toBeLessThan(260)
    const decision = decideMailAction({ subject: s, fromAddress: 'alice@customer.test' }, { selfAddresses: [] })
    expect(decision).toEqual({ action: 'comment', ticketNumber: NUM })
  })
})

describe('Message-ID 生成与 jobId', () => {
  it('按评论确定性生成：重试时不变', () => {
    expect(replyMessageId('cmt_1', 'desk@corp.test')).toBe('<sd-reply-cmt_1@corp.test>')
    expect(replyMessageId('cmt_1', 'desk@corp.test')).toBe(replyMessageId('cmt_1', 'desk@corp.test'))
    expect(safeMessageId(replyMessageId('cmt_1', 'desk@corp.test'))).not.toBeNull()
  })
  it('jobId 不含冒号（BullMQ 自定义 id 的限制）', () => {
    expect(mailReplyJobId('cmt_1')).toBe('mail-reply-cmt_1')
  })
})

describe('正文', () => {
  const strings = { serviceDesk: '服务台', keepSubject: '请保留主题中的工单号', truncated: '（已截断）' }

  it('署名统一「服务台」，带回复提示', () => {
    const b = buildReplyBody('已为您重置 VPN 账号', strings)
    expect(b.text).toBe('已为您重置 VPN 账号\n\n-- \n服务台\n\n请保留主题中的工单号')
    expect(b.html).toContain('服务台')
  })
  it('HTML 版转义评论内容', () => {
    const b = buildReplyBody('<script>alert(1)</script> & "x"', strings)
    expect(b.html).not.toContain('<script>')
    expect(b.html).toContain('&lt;script&gt;')
  })
  it('超长正文截断并注明', () => {
    const b = buildReplyBody('a'.repeat(50_000), strings)
    expect(b.text.length).toBeLessThan(21_000)
    expect(b.text).toContain('（已截断）')
  })
})

describe('速率上限', () => {
  it('默认值与环境变量覆盖', () => {
    const saved = { ...process.env }
    delete process.env.MAIL_REPLY_MAX_PER_TICKET_HOUR
    delete process.env.MAIL_REPLY_MAX_PER_TENANT_HOUR
    expect(mailReplyLimits()).toEqual({ perTicketPerHour: 20, perTenantPerHour: 300 })
    process.env.MAIL_REPLY_MAX_PER_TICKET_HOUR = '5'
    process.env.MAIL_REPLY_MAX_PER_TENANT_HOUR = 'abc'
    expect(mailReplyLimits()).toEqual({ perTicketPerHour: 5, perTenantPerHour: 300 })
    process.env = saved
  })
})

describe('发件人邮件认证（Authentication-Results）', () => {
  const FROM = 'alice@customer.test'
  const MX = 'mx.corp.test'
  const lines = (...h: string[]) => h.join('\n')

  it('收件箱没配可信认证服务器：一律 unverifiable，即便头里写着 dmarc=pass', () => {
    expect(mailAuthVerdict(`${MX}; dmarc=pass header.from=customer.test`, null, FROM)).toBe('unverifiable')
    expect(mailAuthVerdict(`${MX}; dmarc=pass`, '  ', FROM)).toBe('unverifiable')
  })

  it.each([
    ['dmarc=pass', `${MX}; spf=fail; dkim=fail; dmarc=pass header.from=customer.test`, 'pass'],
    ['dmarc 失败时 spf/dkim 通过也不算', `${MX}; spf=pass smtp.mailfrom=customer.test; dkim=pass header.d=customer.test; dmarc=fail`, 'fail'],
    ['无 dmarc：dkim=pass 且 header.d 与 From 同域', `${MX}; dkim=pass header.d=customer.test header.s=s1`, 'pass'],
    ['无 dmarc：dkim header.d 是 From 的父域（子域对齐）', `${MX}; dkim=pass header.d=customer.test`, 'pass'],
    ['无 dmarc：dkim=pass 但 header.d 是攻击者的域', `${MX}; dkim=pass header.d=evil.test`, 'fail'],
    ['无 dmarc：spf=pass 且 smtp.mailfrom 同域', `${MX}; spf=pass smtp.mailfrom=bounce@customer.test`, 'pass'],
    ['无 dmarc：spf=pass 但 smtp.mailfrom 是别的域', `${MX}; spf=pass smtp.mailfrom=bounce@evil.test`, 'fail'],
    ['无 dmarc：spf=pass 但没有 smtp.mailfrom', `${MX}; spf=pass`, 'fail'],
    ['全部 none', `${MX}; spf=none; dkim=none; dmarc=none`, 'fail'],
    ['括号注释不影响解析', `${MX} 1; dkim=pass (good signature) header.d=customer.test`, 'pass'],
    ['大小写不敏感', `MX.CORP.TEST; DKIM=PASS header.d=Customer.Test`, 'pass'],
  ])('%s', (_name, header, expected) => {
    expect(mailAuthVerdict(header, MX, FROM)).toBe(expected)
  })

  it('子域发件人与父域签名对齐', () => {
    expect(mailAuthVerdict(`${MX}; dkim=pass header.d=customer.test`, MX, 'bob@mail.customer.test')).toBe('pass')
  })

  it('发件方伪造的那条（authserv-id 不是本方服务器）不认：只看可信服务器那条', () => {
    const forged = 'mx.evil.test; dmarc=pass header.from=customer.test'
    expect(mailAuthVerdict(lines(forged, `${MX}; dmarc=fail`), MX, FROM)).toBe('fail')
    // 伪造条目排在最上面也一样
    expect(mailAuthVerdict(lines(`${MX}; dmarc=fail`, forged), MX, FROM)).toBe('fail')
    // 根本没有可信服务器那条 → fail（不是 pass）
    expect(mailAuthVerdict(forged, MX, FROM)).toBe('fail')
    // 伪造者把 authserv-id 写成「mx.corp.test.evil.test」也不算
    expect(mailAuthVerdict(`${MX}.evil.test; dmarc=pass`, MX, FROM)).toBe('fail')
  })

  it('头缺失 / 为空 → fail', () => {
    expect(mailAuthVerdict(null, MX, FROM)).toBe('fail')
    expect(mailAuthVerdict('', MX, FROM)).toBe('fail')
  })

  it('domainsAligned：相同或子域，不做公共后缀判断', () => {
    expect(domainsAligned('customer.test', 'CUSTOMER.test.')).toBe(true)
    expect(domainsAligned('mail.customer.test', 'customer.test')).toBe(true)
    expect(domainsAligned('notcustomer.test', 'customer.test')).toBe(false)
    expect(domainsAligned('', 'customer.test')).toBe(false)
  })

  it('入站全部存下（每条一行，条目内折行压平，最多 5 条）', () => {
    expect(authResultsOf(['a; dkim=pass', 'b;\r\n dmarc=pass'])).toBe('a; dkim=pass\nb; dmarc=pass')
    expect(authResultsOf('a; spf=pass')).toBe('a; spf=pass')
    expect(authResultsOf(undefined)).toBeNull()
    expect(authResultsOf(Array.from({ length: 9 }, (_, i) => `h${i}; x`))?.split('\n')).toHaveLength(5)
  })
})

describe('原始邮件头（真 nodemailer 生成）', () => {
  const config = {
    host: 'smtp.corp.test', port: 25, secure: false, username: 'u', password: 'p', fromAddress: 'noreply@corp.test',
  }
  // 折行（RFC 5322 folding：续行以空白开头）先展开，续行不是新头
  const headerBlock = (raw: string) => raw.split('\n\n')[0].replace(/\n[ \t]+/g, ' ')
  const headerNames = (raw: string) =>
    headerBlock(raw).split('\n').filter((l) => /^[A-Za-z-]+:/.test(l)).map((l) => l.split(':')[0].toLowerCase())

  it('线程头、Reply-To、显示名「服务台」按 RFC 5322 写出；标题里的换行注入不会多出 Bcc 头', async () => {
    rawMessages.length = 0
    const payload = buildReplyPayload({
      to: 'alice@customer.test',
      ticketNumber: NUM,
      title: 'VPN down\r\nBcc: attacker@evil.test\r\nX-Injected: 1',
      content: '已处理\r\nBcc: attacker@evil.test',
      commentId: 'cmt_1',
      fromAddress: 'noreply@corp.test',
      replyTo: 'support@corp.test',
      threadIds: ['<orig-1@customer.test>', 'no-msgid:abc', '<orig-2@customer.test>'],
      lang: 'zh',
    })
    await sendEmail('ch-raw-1', config, payload)
    const raw = rawMessages[0]
    const names = headerNames(raw)
    expect(names).not.toContain('bcc')
    expect(names).not.toContain('x-injected')
    expect(names.filter((n) => n === 'subject')).toHaveLength(1)
    const head = headerBlock(raw)
    expect(head).toMatch(/^Subject: Re: \[TKT-202610-000042\] VPN down Bcc: attacker@evil\.test X-Injected: 1$/m)
    expect(head).toMatch(/^To: alice@customer\.test$/m)
    expect(head).toMatch(/^Reply-To: support@corp\.test$/m)
    expect(head).toMatch(/^In-Reply-To: <orig-2@customer\.test>$/m)
    expect(head).toMatch(/^References: <orig-1@customer\.test> <orig-2@customer\.test>$/m)
    expect(head).toMatch(/^Message-ID: <sd-reply-cmt_1@corp\.test>$/m)
    // 显示名「服务台」是非 ASCII，按 RFC 2047 编码；地址部分原样
    expect(head).toMatch(/^From: =\?UTF-8\?[BQ]\?.+\?= <noreply@corp\.test>$/m)
    expect(head).not.toMatch(/李四|分析员/)
  })

  it('Reply-To 与发件地址相同时不写 Reply-To；没有合法线程 ID 时不写 In-Reply-To / References', async () => {
    rawMessages.length = 0
    const payload = buildReplyPayload({
      to: 'alice@customer.test', ticketNumber: NUM, title: 'x', content: 'y', commentId: 'cmt_2',
      fromAddress: 'support@corp.test', replyTo: 'SUPPORT@corp.test', threadIds: ['no-msgid:1'], lang: 'en',
    })
    await sendEmail('ch-raw-2', { ...config, fromAddress: 'support@corp.test' }, payload)
    const names = headerNames(rawMessages[0])
    expect(names).not.toContain('reply-to')
    expect(names).not.toContain('in-reply-to')
    expect(names).not.toContain('references')
    expect(headerBlock(rawMessages[0])).toMatch(/^From: "?Service desk"? <support@corp\.test>$/m)
  })
})
