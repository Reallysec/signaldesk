// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'

/**
 * AI 护栏（3-4）核心部分的回归测试。配额闸门在 ee，见 tests/ee/ai-quota.test.ts。
 *
 * 两条不变式，全部写成测试：
 *  1. 低置信度结果不自动改单（当前行为，锁住防回归）；高置信度也只在
 *     租户显式打开开关后才改
 *  2. 敏感词 / 长度约束对 AI 输出真实生效
 */

const {
  parseGuardFeatures,
  sanitizeAiOutput,
  decideAutoApply,
} = await import('../../server/services/ai-guardrail')

// ============================ 纯函数层 ============================

describe('配置解析', () => {
  it('自动改单默认关闭，阈值被钳在 [0,1]', () => {
    expect(parseGuardFeatures(null).autoApplyTriage).toEqual({ enabled: false, minConfidence: 0.9 })
    // 只有 === true 才算打开：'yes' / 1 这类脏值不该把危险开关打开
    expect(parseGuardFeatures({ autoApplyTriage: { enabled: 'yes' } }).autoApplyTriage.enabled).toBe(false)
    expect(parseGuardFeatures({ autoApplyTriage: { enabled: 1 } }).autoApplyTriage.enabled).toBe(false)
    expect(parseGuardFeatures({ autoApplyTriage: { enabled: true, minConfidence: 5 } }).autoApplyTriage.minConfidence).toBe(1)
    expect(parseGuardFeatures({ autoApplyTriage: { enabled: true, minConfidence: -3 } }).autoApplyTriage.minConfidence).toBe(0)
  })

  it('sensitiveWords 过滤掉非字符串与空串', () => {
    const g = parseGuardFeatures({ sensitiveWords: ['a', '', '  ', 3, null, 'b'] })
    expect(g.sensitiveWords).toEqual(['a', 'b'])
  })
})

describe('输出护栏', () => {
  const guard = parseGuardFeatures({
    maxOutputChars: 50,
    sensitiveWords: ['internal.corp', '身份证'],
  })

  it('敏感词被打码（大小写不敏感），而不是整条丢弃', () => {
    const r = sanitizeAiOutput('访问 Internal.Corp 拿到用户身份证号', guard)
    expect(r.text).toContain('[已脱敏]')
    expect(r.text).not.toContain('Internal.Corp')
    expect(r.text).not.toContain('身份证')
    expect(r.redactedWords.sort()).toEqual(['internal.corp', '身份证'])
    // 没被打码的部分仍然留着 —— 一次分诊的价值不该因为一个词全丢
    expect(r.text).toContain('访问')
  })

  it('超长输出被截断并留下提示', () => {
    const r = sanitizeAiOutput('x'.repeat(500), guard)
    expect(r.truncated).toBe(true)
    expect(r.text.startsWith('x'.repeat(50))).toBe(true)
    expect(r.text).toContain('已达输出长度上限')
  })

  it('敏感词含正则元字符不会炸，也不会误伤', () => {
    const g = parseGuardFeatures({ sensitiveWords: ['a.b', 'c*d', '(x)'], maxOutputChars: 0 })
    const r = sanitizeAiOutput('a.b axb c*d cd (x) x', g)
    expect(r.text).toBe('[已脱敏] axb [已脱敏] cd [已脱敏] x')
  })

  it('maxOutputChars=0 表示不限；无敏感词时原样返回', () => {
    const g = parseGuardFeatures({ maxOutputChars: 0 })
    const r = sanitizeAiOutput('y'.repeat(1000), g)
    expect(r.truncated).toBe(false)
    expect(r.text).toHaveLength(1000)
    expect(r.redactedWords).toEqual([])
  })
})

describe('置信度阈值 → 是否自动改单', () => {
  const current = { priority: 'P3', category: '未分类', knownCategories: ['未分类', '钓鱼邮件'] }
  const suggestion = { suggestedPriority: 'P1', suggestedCategory: '钓鱼邮件', confidence: 0.99 }

  it('默认关闭 → 永远只写建议，不改单（现状，锁住防回归）', () => {
    const g = parseGuardFeatures({})
    expect(decideAutoApply(g, suggestion, current)).toEqual({ apply: false, reason: 'DISABLED' })
  })

  it('打开但置信度低于阈值 → 不改单', () => {
    const g = parseGuardFeatures({ autoApplyTriage: { enabled: true, minConfidence: 0.9 } })
    expect(decideAutoApply(g, { ...suggestion, confidence: 0.5 }, current)).toEqual({
      apply: false, reason: 'BELOW_THRESHOLD',
    })
  })

  it('模型没给置信度 → 按最保守处理，不改单（不能当成 1.0）', () => {
    const g = parseGuardFeatures({ autoApplyTriage: { enabled: true, minConfidence: 0.9 } })
    for (const c of [undefined, NaN, null as never, 'high' as never]) {
      expect(decideAutoApply(g, { ...suggestion, confidence: c }, current)).toEqual({
        apply: false, reason: 'NO_CONFIDENCE',
      })
    }
  })

  it('打开且达标 → 应用，且只碰 priority / category', () => {
    const g = parseGuardFeatures({ autoApplyTriage: { enabled: true, minConfidence: 0.9 } })
    const d = decideAutoApply(g, suggestion, current)
    expect(d).toEqual({ apply: true, priority: 'P1', category: '钓鱼邮件' })
  })

  it('建议与现状一致 → 不产生无意义的改动', () => {
    const g = parseGuardFeatures({ autoApplyTriage: { enabled: true, minConfidence: 0.5 } })
    expect(
      decideAutoApply(g, { suggestedPriority: 'P3', suggestedCategory: '未分类', confidence: 1 }, current)
    ).toEqual({ apply: false, reason: 'NOTHING_TO_APPLY' })
  })

  it('恰好等于阈值算达标', () => {
    const g = parseGuardFeatures({ autoApplyTriage: { enabled: true, minConfidence: 0.8 } })
    expect(decideAutoApply(g, { ...suggestion, confidence: 0.8 }, current).apply).toBe(true)
  })

  // 提示词注入：正文能诱导模型输出任意建议，自动应用只能往「更保守」的方向走
  const open = parseGuardFeatures({ autoApplyTriage: { enabled: true, minConfidence: 0.5 } })

  it('降级永远只是建议：P3 → P4 不自动应用', () => {
    expect(decideAutoApply(open, { suggestedPriority: 'P4', confidence: 1 }, current)).toEqual({
      apply: false, reason: 'NOTHING_TO_APPLY',
    })
    // 降级 + 合法分类：只应用分类，优先级不动
    expect(decideAutoApply(open, { suggestedPriority: 'P4', suggestedCategory: '钓鱼邮件', confidence: 1 }, current))
      .toEqual({ apply: true, priority: undefined, category: '钓鱼邮件' })
  })

  it('升级可以自动应用：P3 → P2', () => {
    expect(decideAutoApply(open, { suggestedPriority: 'P2', confidence: 1 }, current))
      .toEqual({ apply: true, priority: 'P2', category: undefined })
  })

  it('分类只接受租户已有的值；没传白名单一律不改', () => {
    expect(decideAutoApply(open, { suggestedCategory: '模型编的新分类', confidence: 1 }, current))
      .toEqual({ apply: false, reason: 'NOTHING_TO_APPLY' })
    expect(decideAutoApply(open, { suggestedCategory: '钓鱼邮件', confidence: 1 }, { priority: 'P3', category: null }))
      .toEqual({ apply: false, reason: 'NOTHING_TO_APPLY' })
  })
})
