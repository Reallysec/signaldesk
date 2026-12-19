// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, afterAll } from 'vitest'
import { z } from 'zod'
import { applyZodLocale } from '@/context/language-provider'

/**
 * 回归护栏：zod 内置报错跟着界面语言走。
 *
 * schema 里没显式给 message 的校验用的是 zod 默认文案，默认是英文 —— 中文界面
 * 会弹 "Too small: expected string to have >=1 characters"。全仓十几个字段这样
 * （新建工单标题/描述、租户配额、API Key 名称、个人资料用户名……）。
 *
 * why 钉住：这条链子有三段都可能悄悄断 —— applyZodLocale 忘了在 setLanguage 里调、
 * zod 升级后 locales 里没了 zhCN、或者有人把 z.config 换成别的写法。
 * 断了不报错，只是中文界面又开始弹英文，而没人会专门去点一遍所有裸校验字段。
 */
const bareRequired = z.string().min(1)
const bareNumber = z.coerce.number().max(65535)

const messageOf = (schema: z.ZodType, input: unknown) =>
  schema.safeParse(input).error!.issues[0].message

// 别把全局配置留给同一进程里的其它测试文件
afterAll(() => applyZodLocale('en'))

describe('zod 内置报错本地化', () => {
  it('中文下是中文', () => {
    applyZodLocale('zh')
    expect(messageOf(bareRequired, '')).toMatch(/[一-龥]/)
    expect(messageOf(bareNumber, 70000)).toMatch(/[一-龥]/)
  })

  it('英文下是英文', () => {
    applyZodLocale('en')
    expect(messageOf(bareRequired, '')).toBe(
      'Too small: expected string to have >=1 characters'
    )
    expect(messageOf(bareNumber, 70000)).not.toMatch(/[一-龥]/)
  })

  it('来回切换都生效，不是只认第一次', () => {
    applyZodLocale('zh')
    const zhMsg = messageOf(bareRequired, '')
    applyZodLocale('en')
    const enMsg = messageOf(bareRequired, '')
    applyZodLocale('zh')
    expect(messageOf(bareRequired, '')).toBe(zhMsg)
    expect(zhMsg).not.toBe(enMsg)
  })
})
