// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

/**
 * 通知模板（3-2）的回归测试。
 *
 * 核心不变式只有两条，两条都写成测试而不是手测：
 *  1. 配了模板 → 通知内容随之变化
 *  2. 没配 / 配了空模板 / 停用 / 查库失败 → 回落到内置默认文案，**通知照发**
 * 外加变量渲染的兜底：缺字段渲染成空串（不出现 undefined），
 * 且变量值进 HTML 前必须转义（工单标题是用户输入）。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

vi.mock('../../server/lib/queue', () => {
  const fake = {
    add: vi.fn(async () => ({ id: 'job' })),
    upsertJobScheduler: vi.fn(async () => ({})),
    removeJobScheduler: vi.fn(async () => true),
  }
  return {
    slaAttachQueue: fake, slaCheckQueue: fake, notificationQueue: fake,
    aiTriageQueue: fake, ldapSyncQueue: fake, retentionQueue: fake, automationQueue: fake,
  }
})

const { renderTemplate, escapeHtml, readField } = await import('../../server/lib/template')

// ============================ 纯函数层 ============================

describe('占位符渲染', () => {
  const vars = { ticketNumber: 'TKT-1', title: '钓鱼', tags: ['a', 'b'], nested: { x: 1 } }

  it('缺失字段渲染成空串，绝不出现 undefined', () => {
    const out = renderTemplate('{{ticketNumber}}|{{nope}}|{{a.b.c}}', vars)
    expect(out).toBe('TKT-1||')
    expect(out).not.toContain('undefined')
  })

  it('容忍空格写法与点号路径，数组用逗号连接', () => {
    expect(renderTemplate('{{ ticketNumber }}', vars)).toBe('TKT-1')
    expect(renderTemplate('{{nested.x}}', vars)).toBe('1')
    expect(renderTemplate('{{tags}}', vars)).toBe('a, b')
  })

  it('非占位符文本原样保留，未闭合的花括号不吞内容', () => {
    expect(renderTemplate('a {{ticketNumber} b', vars)).toBe('a {{ticketNumber} b')
    expect(renderTemplate('100% {ok}', vars)).toBe('100% {ok}')
  })

  it('escape 模式下变量值进 HTML 前被转义（工单标题是用户输入）', () => {
    const evil = { title: '<img src=x onerror=alert(1)>', q: `"' & <b>` }
    const html = renderTemplate('<p>{{title}}</p>', evil, { escape: true })
    expect(html).toBe('<p>&lt;img src=x onerror=alert(1)&gt;</p>')
    expect(html).not.toContain('<img')
    expect(renderTemplate('{{q}}', evil, { escape: true })).toBe('&quot;&#39; &amp; &lt;b&gt;')
  })

  it('不开 escape 时不转义（邮件主题是纯文本场景）', () => {
    expect(renderTemplate('{{title}}', { title: 'a & b' })).toBe('a & b')
  })

  it('escapeHtml / readField 边界', () => {
    expect(escapeHtml('<&>"\'')).toBe('&lt;&amp;&gt;&quot;&#39;')
    expect(readField({ a: { b: null } }, 'a.b.c')).toBeUndefined()
    expect(readField({ a: 'str' }, 'a.length')).toBeUndefined()
  })
})

// ============================ 真库层 ============================

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let renderEventTemplate: any
let buildTemplateVars: any
let toPlainText: any
let tenantId = ''
const stamp = Date.now()

const TICKET = {
  id: 'tk-1',
  ticketNumber: 'TKT-202601-000001',
  title: '疑似 <b>钓鱼</b> 邮件',
  priority: 'P1',
  status: 'NEW',
  assigneeName: '李分析师',
  description: 'desc',
}

async function makeTemplate(over: Record<string, unknown> = {}) {
  return prisma.notificationTemplate.create({
    data: {
      tenantId,
      name: 'tpl-' + Math.random().toString(36).slice(2, 8),
      channel: 'EMAIL',
      eventType: 'TICKET_CREATED',
      content: { subject: '[{{ticketNumber}}] 自定义主题', body: '<p>正文 {{title}}</p>' },
      isActive: true,
      ...over,
    },
  })
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ renderEventTemplate, buildTemplateVars, toPlainText } = await import(
    '../../server/services/notification-template'
  ))
  const t = await prisma.tenant.create({ data: { name: 'tpl-test ' + stamp }, select: { id: true } })
  tenantId = t.id
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  await prisma.notificationTemplate.deleteMany({ where: { tenantId } })
  await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('模板查找与渲染（真库）', () => {
  const vars = () => buildTemplateVars(TICKET, 'https://sd.local')

  it('没配模板 → 返回 null，调用方回落内置文案', async () => {
    const r = await renderEventTemplate(tenantId, 'TICKET_CREATED', 'EMAIL', vars())
    expect(r).toBeNull()
  })

  it('配了模板 → 内容随之变化，变量被替换', async () => {
    const tpl = await makeTemplate()
    const r = await renderEventTemplate(tenantId, 'TICKET_CREATED', 'EMAIL', vars())
    expect(r).not.toBeNull()
    expect(r.subject).toBe(`[${TICKET.ticketNumber}] 自定义主题`)
    // 正文里的工单标题被转义 —— 用户输入的 <b> 不能当标签执行
    expect(r.body).toBe('<p>正文 疑似 &lt;b&gt;钓鱼&lt;/b&gt; 邮件</p>')
    await prisma.notificationTemplate.delete({ where: { id: tpl.id } })
  })

  it('模板停用 → 当作没配，回落', async () => {
    const tpl = await makeTemplate({ isActive: false })
    expect(await renderEventTemplate(tenantId, 'TICKET_CREATED', 'EMAIL', vars())).toBeNull()
    await prisma.notificationTemplate.delete({ where: { id: tpl.id } })
  })

  it('模板内容为空 → 当作没配，回落（不发空邮件）', async () => {
    const tpl = await makeTemplate({ content: { subject: '  ', body: '' } })
    expect(await renderEventTemplate(tenantId, 'TICKET_CREATED', 'EMAIL', vars())).toBeNull()
    await prisma.notificationTemplate.delete({ where: { id: tpl.id } })
  })

  it('按渠道分别配置：EMAIL 的模板不会被 FEISHU 取到', async () => {
    const mail = await makeTemplate({ content: { subject: 'MAIL', body: 'm' } })
    const feishu = await makeTemplate({
      channel: 'FEISHU',
      content: { subject: 'IM', body: 'i' },
    })
    expect((await renderEventTemplate(tenantId, 'TICKET_CREATED', 'EMAIL', vars())).subject).toBe('MAIL')
    expect((await renderEventTemplate(tenantId, 'TICKET_CREATED', 'FEISHU', vars())).subject).toBe('IM')
    // 没配 TEAMS → 不会串到别的渠道去
    expect(await renderEventTemplate(tenantId, 'TICKET_CREATED', 'TEAMS', vars())).toBeNull()
    await prisma.notificationTemplate.deleteMany({ where: { id: { in: [mail.id, feishu.id] } } })
  })

  it('按事件分别配置：别的事件不会误取', async () => {
    const tpl = await makeTemplate({ eventType: 'SLA_BREACHED', content: { subject: 'BREACH', body: 'b' } })
    expect(await renderEventTemplate(tenantId, 'TICKET_CREATED', 'EMAIL', vars())).toBeNull()
    expect((await renderEventTemplate(tenantId, 'SLA_BREACHED', 'EMAIL', vars())).subject).toBe('BREACH')
    await prisma.notificationTemplate.delete({ where: { id: tpl.id } })
  })

  it('3-3 的升级事件可配模板（eventType 是 String 列，新增事件无需迁移）', async () => {
    const tpl = await makeTemplate({
      eventType: 'TICKET_ESCALATED',
      content: { subject: '{{fromLevel}} → {{toLevel}}', body: '<p>{{escalationReason}}</p>' },
    })
    const v = buildTemplateVars(TICKET, 'https://sd.local', {
      fromLevel: 'L1', toLevel: 'L2', escalationReason: 'SLA 违约',
    })
    const r = await renderEventTemplate(tenantId, 'TICKET_ESCALATED', 'EMAIL', v)
    expect(r.subject).toBe('L1 → L2')
    expect(r.body).toBe('<p>SLA 违约</p>')
    await prisma.notificationTemplate.delete({ where: { id: tpl.id } })
  })

  it('跨租户：别的租户的模板取不到', async () => {
    const other = await prisma.tenant.create({ data: { name: 'tpl-other ' + stamp }, select: { id: true } })
    await prisma.notificationTemplate.create({
      data: {
        tenantId: other.id, name: 'foreign', channel: 'EMAIL', eventType: 'TICKET_CREATED',
        content: { subject: 'LEAK', body: 'x' }, isActive: true,
      },
    })
    expect(await renderEventTemplate(tenantId, 'TICKET_CREATED', 'EMAIL', vars())).toBeNull()
    await prisma.notificationTemplate.deleteMany({ where: { tenantId: other.id } })
    await prisma.tenant.delete({ where: { id: other.id } })
  })

  it('模板里引用了不存在的变量 → 渲染成空串，正文不出现 undefined', async () => {
    const tpl = await makeTemplate({
      content: { subject: '{{ticketNumber}} {{customerName}}', body: '<p>{{nope}}{{title}}</p>' },
    })
    const r = await renderEventTemplate(tenantId, 'TICKET_CREATED', 'EMAIL', vars())
    expect(r.subject).toBe(`${TICKET.ticketNumber} `)
    expect(r.body).not.toContain('undefined')
    await prisma.notificationTemplate.delete({ where: { id: tpl.id } })
  })

  it('buildTemplateVars 给出稳定的 url 与空串兜底', () => {
    const v = buildTemplateVars({ ...TICKET, assigneeName: null, description: undefined }, 'https://sd.local')
    expect(v.url).toBe('https://sd.local/tickets/tk-1')
    expect(v.assigneeName).toBe('')
    expect(v.description).toBe('')
  })

  it('toPlainText 把 HTML 压成 IM 能读的纯文本', () => {
    expect(toPlainText('<p>第一行</p><p>第二行<br/>续</p>')).toBe('第一行\n第二行\n续')
  })
})

describe('事件通知的渠道分组（静默流转 skipChat）', () => {
  const chans = [
    { id: 'e', type: 'EMAIL', config: {} },
    { id: 'tg', type: 'TELEGRAM', config: { role: 'interactive' } },
    { id: 'tgn', type: 'TELEGRAM', config: { role: 'notify' } },
    { id: 'sl', type: 'SLACK', config: {} },
    { id: 'sms', type: 'SMS', config: {} },
  ]
  const ids = (xs: Array<{ id: string }>) => xs.map((x) => x.id)

  it('默认：邮件照发；值班群 Telegram 与 Slack 进 IM 组；客户群 Telegram 不收事件通知', async () => {
    const { splitDeliveryChannels } = await import('../../server/services/notification')
    const r = splitDeliveryChannels(chans, false)
    expect(ids(r.emailChannels)).toEqual(['e'])
    expect(ids(r.webhookChannels)).toEqual(['tg', 'sl'])
  })

  it('skipChat：只跳过 TELEGRAM，邮件与其他 IM 照常', async () => {
    const { splitDeliveryChannels } = await import('../../server/services/notification')
    const r = splitDeliveryChannels(chans, true)
    expect(ids(r.emailChannels)).toEqual(['e'])
    expect(ids(r.webhookChannels)).toEqual(['sl'])
  })
})
