// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import {
  PROBLEM_STATUSES,
  CHANGE_STATUSES,
  CHANGE_TYPES,
  CHANGE_RISKS,
} from '../../server/domain/enums'
import { toKey } from '@/lib/utils'
import en from '@/locales/en'
import zh from '@/locales/zh'

/**
 * 回归护栏：问题与变更的状态标签必须有翻译。
 *
 * /itsm 的标签是拼出来的 —— `t(\`itsm.pStatus\${toKey(item.status)}\`)`。
 * 拼出来的 key 少一条不会报错，界面直接把 key 本身画出来：徽章上写着
 * 「itsm.pStatusKnownError」。类型检查、构建、eslint 全过。
 *
 * 实际发生过：这 14 条 key（问题 5 + 变更 9）从来没进过 locales，
 * 只是因为 problem / changeRequest 两张表没有种子数据，页面一直是空状态，
 * 谁也没看见。2026-09-07 补种子数据时一眼看到。
 *
 * 枚举取自唯一真源 server/domain/enums.ts —— 以后往枚举里加一个状态、
 * 忘了补翻译，这条用例会当场失败，而不是等到有数据的那天。
 */
const CASES: [string, readonly string[]][] = [
  ['itsm.pStatus', PROBLEM_STATUSES],
  ['itsm.cStatus', CHANGE_STATUSES],
  ['itsm.type', CHANGE_TYPES],
  ['itsm.risk', CHANGE_RISKS],
]

describe('问题与变更的状态标签有翻译', () => {
  for (const [prefix, values] of CASES) {
    it(`${prefix}* 覆盖全部 ${values.length} 个枚举值（中英各一份）`, () => {
      const missingZh: string[] = []
      const missingEn: string[] = []
      for (const v of values) {
        const key = `${prefix}${toKey(v)}`
        if (!(key in zh)) missingZh.push(key)
        if (!(key in en)) missingEn.push(key)
      }
      expect({ zh: missingZh, en: missingEn }).toEqual({ zh: [], en: [] })
    })
  }
})
