// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'

import { AI_PROMPTS, DATE_LOCALE, FIELD_LABELS } from '../../server/services/ai-prompts'

/**
 * AI 提示词的语言守卫。
 *
 * 三处提示词此前全是中文，而且**显式命令模型用中文回答**（`请使用中文回答`、
 * `用 2-3 句中文概括事件`、结案报告的`使用中文`）。英文客户买了 AI 分诊，
 * AI 用中文回答他 —— 界面字典翻得再全也盖不住。
 *
 * 这类问题很安静：提示词写错语言不会报错，只会让模型说错语言，
 * 而跑一次 AI 要花钱、CI 里不会有人发现。所以钉成静态断言。
 */

const CJK = /[一-鿿]/
const KINDS = ['triage', 'analysis', 'closingReport'] as const

describe('AI 提示词', () => {
  it.each(KINDS)('%s 的英文版里不含中文', (kind) => {
    expect(CJK.test(AI_PROMPTS[kind]('en'))).toBe(false)
  })

  it.each(KINDS)('%s 的中文版确实是中文', (kind) => {
    expect(CJK.test(AI_PROMPTS[kind]('zh'))).toBe(true)
  })

  it.each(KINDS)('%s 两版都不是空的、也不是同一份', (kind) => {
    const zh = AI_PROMPTS[kind]('zh')
    const en = AI_PROMPTS[kind]('en')
    expect(zh.length).toBeGreaterThan(50)
    expect(en.length).toBeGreaterThan(50)
    expect(zh).not.toBe(en)
  })

  it('分诊提示词两版要求的 JSON 字段完全一致 —— 字段名换了解析就崩', () => {
    const fields = (s: string) => [...s.matchAll(/"(\w+)":/g)].map((m) => m[1]).sort()
    expect(fields(AI_PROMPTS.triage('en'))).toEqual(fields(AI_PROMPTS.triage('zh')))
  })
})

describe('字段标签', () => {
  it('两种语言的键集合一致 —— 少一个键运行时就是 undefined 拼进提示词', () => {
    expect(Object.keys(FIELD_LABELS.en).sort()).toEqual(Object.keys(FIELD_LABELS.zh).sort())
  })

  it('英文标签里不含中文', () => {
    const bad = Object.entries(FIELD_LABELS.en).filter(([, v]) => CJK.test(v))
    expect(bad).toEqual([])
  })

  it('没有空标签', () => {
    for (const lang of ['zh', 'en'] as const) {
      const empty = Object.entries(FIELD_LABELS[lang]).filter(([, v]) => !v.trim())
      expect(empty).toEqual([])
    }
  })
})

describe('日期地区', () => {
  it('两种语言都有，且能被 Intl 接受', () => {
    for (const lang of ['zh', 'en'] as const) {
      expect(() => new Date().toLocaleString(DATE_LOCALE[lang])).not.toThrow()
    }
    expect(DATE_LOCALE.zh).not.toBe(DATE_LOCALE.en)
  })
})
