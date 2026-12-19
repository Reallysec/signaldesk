// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, afterEach, vi } from 'vitest'

import { EMAIL_TEXT, PRIORITY_LABELS, SLA_NODE_LABELS, STATUS_LABELS } from '../../server/services/email-text'

/**
 * 内置邮件模板的语言守卫。
 *
 * 邮件是产品里唯一**主动送到客户面前**的文案 —— 界面还能靠语言开关补救，
 * 邮件发出去就是那个语言。7 个内置模板此前全是中文（连页脚「请勿直接回复」都是），
 * 英文客户收到的 SLA 预警是一封中文邮件。
 *
 * 而且这条路径在 CI 里完全不会被走到：要发一封真邮件才看得见。所以只能静态钉。
 */

const CJK = /[一-鿿]/

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('邮件文案', () => {
  it('中英两版的键集合完全一致', () => {
    expect(Object.keys(EMAIL_TEXT.en).sort()).toEqual(Object.keys(EMAIL_TEXT.zh).sort())
  })

  it('英文版里不含中文', () => {
    const args = ['T-1', 'X', 'Y', 'Z']
    const offenders: string[] = []
    for (const [key, value] of Object.entries(EMAIL_TEXT.en)) {
      const rendered = typeof value === 'function' ? (value as (...a: unknown[]) => string)(...args) : value
      if (CJK.test(String(rendered))) offenders.push(key)
    }
    expect(offenders).toEqual([])
  })

  it('三张标签表的两版键集合一致 —— 少一个键运行时就回落成原始枚举名', () => {
    for (const table of [PRIORITY_LABELS, STATUS_LABELS, SLA_NODE_LABELS]) {
      expect(Object.keys(table.en).sort()).toEqual(Object.keys(table.zh).sort())
    }
  })

  it('英文标签里不含中文', () => {
    for (const table of [PRIORITY_LABELS, STATUS_LABELS, SLA_NODE_LABELS]) {
      const bad = Object.entries(table.en).filter(([, v]) => CJK.test(v))
      expect(bad).toEqual([])
    }
  })

  it('标签是纯文字 —— 同一份既进 HTML 表格也进纯文本 text 分支', () => {
    for (const table of [PRIORITY_LABELS, STATUS_LABELS, SLA_NODE_LABELS]) {
      for (const lang of ['zh', 'en'] as const) {
        for (const v of Object.values(table[lang])) {
          expect(v).not.toMatch(/[<>&]/)
        }
      }
    }
  })
})

describe('DEFAULT_LOCALE / DEFAULT_TIMEZONE', () => {
  it('DEFAULT_LOCALE=en 让邮件走英文模板', async () => {
    vi.stubEnv('DEFAULT_LOCALE', 'en')
    vi.resetModules()
    const { renderTicketCreated } = await import('../../server/services/email')
    const mail = renderTicketCreated(
      { ticketNumber: 'TK-1', title: 'Suspicious login', priority: 'P1', status: 'NEW' },
      'https://soc.example.com'
    )
    expect(mail.subject).toBe('[TK-1] New ticket: Suspicious login')
    expect(CJK.test(mail.html)).toBe(false)
    expect(mail.text).toContain('P1 Critical')
  })

  it('不设 DEFAULT_LOCALE 时仍是中文 —— 既有部署行为不变', async () => {
    vi.stubEnv('DEFAULT_LOCALE', '')
    vi.resetModules()
    const { renderTicketCreated } = await import('../../server/services/email')
    const mail = renderTicketCreated(
      { ticketNumber: 'TK-1', title: '可疑登录', priority: 'P1', status: 'NEW' },
      'https://soc.example.com'
    )
    expect(mail.subject).toBe('[TK-1] 新工单: 可疑登录')
    expect(mail.html).toContain('请勿直接回复')
  })

  it('SLA 邮件的截止时间跟随 DEFAULT_TIMEZONE —— 此前写死 Asia/Shanghai，海外差 8 小时', async () => {
    vi.stubEnv('DEFAULT_LOCALE', 'en')
    vi.stubEnv('DEFAULT_TIMEZONE', 'UTC')
    vi.resetModules()
    const { renderSlaWarning } = await import('../../server/services/email')
    const due = '2026-08-31T00:30:00.000Z'
    const mail = renderSlaWarning(
      { ticketNumber: 'TK-9', title: 'Beaconing host', priority: 'P2', status: 'IN_PROGRESS' },
      'firstResponse',
      due,
      'https://soc.example.com'
    )
    // UTC 下是 8/31 00:30；写死 Asia/Shanghai 时会渲染成 08:30
    expect(mail.html).toContain('8/31/2026')
    expect(mail.html).toMatch(/12:30:00\s?AM/)
    expect(mail.subject).toContain('first response')
  })
})
