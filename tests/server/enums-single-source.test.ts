// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, sep } from 'node:path'

/**
 * 静态守卫：领域枚举只能在 server/domain/enums.ts 里定义。
 *
 * 这些常量此前前后端各存一份（问题/变更状态、资产类型与危急度、通知事件与渠道、
 * 报表类型与格式、工单关联类型）。两份手工同步的失败方式很安静：下拉框列出一个
 * 后端会拒的值，用户点了才 400；或者后端加了值而界面永远选不到。
 * 实际抓到过一处 —— 渠道白名单里后端多一个 SMS，而 SMS 根本没有投递实现。
 *
 * 这条用例只钉「不许出现第二处定义」。取值本身由各自的路由用例覆盖。
 */

const ROOT = join(import.meta.dirname, '..', '..')
const SOURCE_OF_TRUTH = join('server', 'domain', 'enums.ts')
const SCAN_DIRS = [join(ROOT, 'server'), join(ROOT, 'app')]

/** 这些名字只允许出现在唯一真源里 */
const GUARDED = [
  'PROBLEM_STATUSES',
  'CHANGE_STATUSES',
  'CHANGE_TYPES',
  'CHANGE_RISKS',
  'ASSET_TYPES',
  'ASSET_STATUSES',
  'ASSET_CRITICALITIES',
  'NOTIFICATION_EVENTS',
  'NOTIFICATION_TEMPLATE_CHANNELS',
  'REPORT_TYPES',
  'REPORT_FORMATS',
  'RELATION_TYPES',
]

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) return walk(p)
    return /\.tsx?$/.test(entry.name) ? [p] : []
  })
}

describe('领域枚举只有一份定义', () => {
  it.each(GUARDED)('%s 只在 server/domain/enums.ts 里定义', (name) => {
    // `const X = [` / `export const X = [` —— re-export（`export { X } from`）不算定义
    const defines = new RegExp(`(?:export\\s+)?const\\s+${name}\\s*(?::[^=]+)?=`)
    const offenders = SCAN_DIRS.flatMap(walk)
      .filter((f) => !f.endsWith(sep + SOURCE_OF_TRUTH))
      .filter((f) => defines.test(readFileSync(f, 'utf8')))
    expect(offenders).toEqual([])
  })
})
