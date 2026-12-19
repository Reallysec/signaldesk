// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'

import zh from '@/locales/zh'
import en from '@/locales/en'
import { handoverScheduleLabel, pastFraction } from '@/features/oncall/labels'

/**
 * 值班界面的两个展示口径：
 *  - 交接单所属值班表被删后，「班次」列显示存下来的表名并标「已删除」，连名字都没有时给通用文案，不显示「—」；
 *  - 日历从今天 0 点画起，今天已过去的部分按比例置灰。
 */
const tOf = (dict: Record<string, string>) => (key: string, ...args: string[]) =>
  args.reduce((s, a, i) => s.replace(`{${i}}`, a), dict[key] ?? key)

describe('handoverScheduleLabel', () => {
  const live = new Map([['s1', 'SOC 一线']])
  const t = tOf(zh)

  it('值班表还在：显示表名', () => {
    expect(handoverScheduleLabel({ scheduleId: 's1', scheduleName: 'SOC 一线', scheduleDeleted: false }, live, t)).toBe('SOC 一线')
  })

  it('值班表已软删：显示后端带回的表名并标已删除', () => {
    expect(handoverScheduleLabel({ scheduleId: 's2', scheduleName: '旧表', scheduleDeleted: true }, live, t)).toBe('旧表（已删除）')
    expect(handoverScheduleLabel({ scheduleId: 's2', scheduleName: 'Old', scheduleDeleted: true }, live, tOf(en))).toBe('Old (deleted)')
  })

  it('连名字都查不到：通用文案，不是「—」', () => {
    expect(handoverScheduleLabel({ scheduleId: 's3', scheduleName: null, scheduleDeleted: true }, live, t)).toBe('（已删除的值班表）')
    expect(handoverScheduleLabel({ scheduleId: 's3', scheduleName: null, scheduleDeleted: true }, live, tOf(en))).toBe('(Deleted schedule)')
  })
})

describe('pastFraction', () => {
  const day = 86_400_000
  it('按此刻在窗口里的位置算，裁剪到 0..1', () => {
    expect(pastFraction(13.5 * 3_600_000, 0, 14 * day)).toBeCloseTo(13.5 / (14 * 24))
    expect(pastFraction(-1, 0, day)).toBe(0)
    expect(pastFraction(2 * day, 0, day)).toBe(1)
    expect(pastFraction(5, 0, 0)).toBe(0)
  })
})
