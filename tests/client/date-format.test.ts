// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { formatDate, formatDateTime } from '../../app/features/shared/date-time'

/**
 * 设置 → 通用 → 日期显示格式。auto 走 toLocaleString（此前的行为），
 * 其余三种自己排年月日；时区仍是 DISPLAY_TIMEZONE（Asia/Shanghai）。
 */
const ISO = '2026-09-14T15:07:24.717Z' // 上海 2026-09-14 23:07

describe('formatDate / formatDateTime with tenant dateFormat', () => {
  it('auto 与只传语言时结果一致', () => {
    expect(formatDateTime(ISO, { language: 'zh', dateFormat: 'auto' })).toBe(formatDateTime(ISO, 'zh'))
    expect(formatDate(ISO, { language: 'en', dateFormat: 'auto' })).toBe(formatDate(ISO, 'en'))
  })

  it('三种显式顺序', () => {
    expect(formatDate(ISO, { language: 'zh', dateFormat: 'ymd' })).toBe('2026/09/14')
    expect(formatDate(ISO, { language: 'zh', dateFormat: 'dmy' })).toBe('14/09/2026')
    expect(formatDate(ISO, { language: 'zh', dateFormat: 'mdy' })).toBe('09/14/2026')
    expect(formatDateTime(ISO, { language: 'en', dateFormat: 'dmy' })).toBe('14/09/2026 23:07')
  })

  it('午夜不出现 24:xx', () => {
    // 上海 00:05
    expect(formatDateTime('2026-09-14T16:05:00Z', { language: 'zh', dateFormat: 'ymd' })).toBe('2026/09/15 00:05')
  })

  it('空值回落', () => {
    expect(formatDate(null, { language: 'zh', dateFormat: 'ymd' })).toBe('-')
  })
})
