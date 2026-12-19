// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * pickEmailRecipients 回归 —— 邮件收件人尊重用户 emailNotifications 开关。
 *
 * 断言：显式关闭(false)被排除；开启(true)与缺省(null/undefined)照常收；
 * 去重；空邮箱丢弃。
 */
import { describe, it, expect } from 'vitest'
import { pickEmailRecipients } from '../../server/services/notification'

describe('pickEmailRecipients', () => {
  it('排除 emailNotifications === false 的用户', () => {
    const out = pickEmailRecipients([
      { email: 'on@x.com', emailNotifications: true },
      { email: 'off@x.com', emailNotifications: false },
    ])
    expect(out).toEqual(['on@x.com'])
  })

  it('缺省(null/undefined)视为开启，照常收', () => {
    const out = pickEmailRecipients([
      { email: 'a@x.com' },
      { email: 'b@x.com', emailNotifications: null },
    ])
    expect(out.sort()).toEqual(['a@x.com', 'b@x.com'])
  })

  it('去重相同邮箱', () => {
    const out = pickEmailRecipients([
      { email: 'dup@x.com', emailNotifications: true },
      { email: 'dup@x.com', emailNotifications: true },
    ])
    expect(out).toEqual(['dup@x.com'])
  })

  it('丢弃空邮箱', () => {
    const out = pickEmailRecipients([
      { email: '', emailNotifications: true },
      { email: 'ok@x.com', emailNotifications: true },
    ])
    expect(out).toEqual(['ok@x.com'])
  })
})
