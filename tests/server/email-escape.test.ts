// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'

/**
 * 工单邮件里插进 HTML 的工单 / 人员 / 评论字段都要转义：标题、描述来自告警报文与门户报单，
 * 外部可控，原样拼进去就是 HTML 注入（伪造链接、隐藏内容、跟踪像素）。
 */

const email = await import('../../server/services/email')

const DOMAIN = 'https://soc.example.com'
const EVIL = '<img src=x onerror=alert(1)>"\'&'
const T = {
  id: 'cmtk_abc123',
  ticketNumber: 'TKT-202611-000123',
  title: `标题${EVIL}`,
  priority: 'P1',
  status: 'NEW',
  assigneeName: `负责人${EVIL}`,
  description: `描述${EVIL}`,
}

const rendered: Array<[string, { html: string }]> = [
  ['created', email.renderTicketCreated(T, DOMAIN)],
  ['assigned', email.renderTicketAssigned(T, `张三${EVIL}`, DOMAIN)],
  ['resolved', email.renderTicketResolved(T, DOMAIN, `https://soc.example.com/s?a=1&b="2"`)],
  ['commented', email.renderTicketCommented(T, `作者${EVIL}`, `评论${EVIL}`, DOMAIN)],
  ['slaWarning', email.renderSlaWarning(T, `node${EVIL}`, '2026-11-04T00:00:00Z', DOMAIN)],
  ['slaBreached', email.renderSlaBreached(T, `node${EVIL}`, 30, DOMAIN)],
  ['escalated', email.renderTicketEscalated(T, `L1${EVIL}`, `L2${EVIL}`, `原因${EVIL}`, DOMAIN)],
  ['custom', email.renderCustomEmail(`主题${EVIL}`, '<p>正文</p>', T, DOMAIN)],
]

describe('工单邮件 HTML 转义', () => {
  it.each(rendered)('%s：外部可控字段不以 HTML 形式出现', (_name, mail) => {
    expect(mail.html).not.toContain('<img')
    expect(mail.html).toContain('&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;')
  })

  it('建单邮件：标题、负责人、描述都转义', () => {
    const { html } = email.renderTicketCreated(T, DOMAIN)
    expect(html).toContain('标题&lt;img')
    expect(html).toContain('负责人&lt;img')
    expect(html).toContain('描述&lt;img')
  })

  it('评价链接里的 & 与引号转义后仍在 href 里', () => {
    const { html } = email.renderTicketResolved(T, DOMAIN, `https://soc.example.com/s?a=1&b="2"`)
    expect(html).toContain('href="https://soc.example.com/s?a=1&amp;b=&quot;2&quot;"')
  })

  it('自定义模板的正文已在模板层转义，这里不再二次转义', () => {
    expect(email.renderCustomEmail('s', '<p>正文</p>', T, DOMAIN).html).toContain('<p>正文</p>')
  })
})
