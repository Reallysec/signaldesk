// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'

import { pickLanguage } from '@/context/language-provider'

/**
 * 首次访问的语言判定。
 *
 * 此前无条件用 zh：海外客户打开产品第一眼是中文界面，而字典里 1343 条英文
 * 一条不缺，只是没人去点那个开关。
 *
 * 还有一层更要紧的：判定结果会写回 app-language cookie —— 后端的错误文案本地化
 * 读的就是它（server/lib/locale.ts）。不写就是「英文界面 + 中文报错」，
 * 正是这轮要修的问题本身。
 *
 * 这里测纯判定；写 cookie 那三行 DOM 胶水不值得为它引一个 jsdom 依赖。
 */

describe('pickLanguage', () => {
  it('已存过的选择优先，浏览器语言不参与', () => {
    expect(pickLanguage('zh', ['en-US', 'en'])).toBe('zh')
    expect(pickLanguage('en', ['zh-CN'])).toBe('en')
  })

  it('存的是脏值时当作没存', () => {
    expect(pickLanguage('de', ['zh-CN'])).toBe('zh')
    expect(pickLanguage('', ['en-US'])).toBe('en')
  })

  it('中文浏览器 → zh', () => {
    expect(pickLanguage(undefined, ['zh-CN', 'en'])).toBe('zh')
    expect(pickLanguage(undefined, ['zh-TW'])).toBe('zh')
    expect(pickLanguage(undefined, ['ZH-hans'])).toBe('zh')
  })

  it('非中文浏览器 → en（只有两种语言，不是中文就给英文）', () => {
    expect(pickLanguage(undefined, ['en-US'])).toBe('en')
    expect(pickLanguage(undefined, ['de-DE', 'fr'])).toBe('en')
    expect(pickLanguage(undefined, ['ja'])).toBe('en')
  })

  it('中文排在后面也算 —— navigator.languages 是一个偏好列表', () => {
    expect(pickLanguage(undefined, ['en-US', 'zh-CN'])).toBe('zh')
  })

  it('拿不到浏览器语言时回落默认值，不抛错', () => {
    expect(pickLanguage(undefined, [])).toBe('zh')
  })
})
