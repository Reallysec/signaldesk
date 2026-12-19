// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'

/**
 * 邮件里「查看工单」的链接必须按工单 id 拼：前端详情路由 /tickets/$ticketId 与后端 GET /api/tickets/:id
 * 都只认 id，此前按工单号拼，收件人点开就是 404。所有工单事件邮件（含自定义模板外壳）逐个钉住。
 */

const email = await import('../../server/services/email')

const DOMAIN = 'https://soc.example.com'
const T = { id: 'cmtk_abc123', ticketNumber: 'TKT-202611-000123', title: '可疑登录', priority: 'P1', status: 'NEW' }

const rendered: Array<[string, { html: string }]> = [
  ['created', email.renderTicketCreated(T, DOMAIN)],
  ['assigned', email.renderTicketAssigned(T, '张三', DOMAIN)],
  ['resolved', email.renderTicketResolved(T, DOMAIN)],
  ['commented', email.renderTicketCommented(T, '张三', '已处理', DOMAIN)],
  ['slaWarning', email.renderSlaWarning(T, 'firstResponse', '2026-11-04T00:00:00Z', DOMAIN)],
  ['slaBreached', email.renderSlaBreached(T, 'resolution', 30, DOMAIN)],
  ['escalated', email.renderTicketEscalated(T, 'L1', 'L2', '超时', DOMAIN)],
  ['custom', email.renderCustomEmail('自定义主题', '<p>正文</p>', T, DOMAIN)],
]

describe('邮件里的工单链接', () => {
  it.each(rendered)('%s：链接按 id，不按工单号', (_name, mail) => {
    expect(mail.html).toContain(`href="${DOMAIN}/tickets/${T.id}"`)
    expect(mail.html).not.toContain(`/tickets/${T.ticketNumber}`)
  })

  it('ticketUrl：去掉域名末尾的斜杠，id 编码', () => {
    expect(email.ticketUrl('https://soc.example.com/', { id: 'a/b' })).toBe('https://soc.example.com/tickets/a%2Fb')
  })
})
