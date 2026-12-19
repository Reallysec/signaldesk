// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { HAS_SERVER_EE } from '../helpers/ee'

/**
 * 静态守卫：每个商业特征键都必须真的被强制，前后端两份键表必须一致。
 *
 * 只声明、不强制的键没有任何运行期症状，版本对照与实际行为会悄悄对不上，所以用测试守住。
 *
 * 断言：每个键在 server/ 里至少有一处**真正的**强制点：hasFeature / requireFeature /
 * assertFeature(FEATURES.X) 调用，或密封加载（调 loadSealedModule 且带该键字面量的文件）。
 * license.ts 与 middleware/feature.ts 不算 —— 后者的 FEATURE_LABELS 一张表就引用了所有键，
 * 以前只查「出现过 FEATURES.X」，这张表单独就能让每个键通过，守卫形同虚设。
 *
 * 付费模块在 server/ee/，一部分键的强制点只在 ee 里，这些键一样必须有强制点。社区版源码不带
 * ee/，这一组跳过。
 *
 * 旧前端 src/lib/license.ts 曾有一份镜像表并在这里逐字比对；新前端 app/ 不再
 * 镜像键表，按接口 402/403 降级（app/features/team/api.ts），那条比对随之去掉。
 * 键的**取值**改名会作废已发出的许可证（payload 里烧死了这些字符串）。
 */

const ROOT = join(import.meta.dirname, '..', '..')
const SERVER_LICENSE = join(ROOT, 'server', 'services', 'license.ts')
const SERVER_ROOT = join(ROOT, 'server')
const EE_ROOT = join(SERVER_ROOT, 'ee')
/** 只登记展示名、不做判断的文件：引用了键，但不是强制点 */
const NOT_ENFORCEMENT = [
  join(SERVER_ROOT, 'services', 'license.ts'),
  join(SERVER_ROOT, 'middleware', 'feature.ts'),
]

/** 从 `export const FEATURES = { ... } as const` 里抽出 名→值 */
function parseFeatures(file: string): Record<string, string> {
  const src = readFileSync(file, 'utf8')
  const block = /export const FEATURES = \{([\s\S]*?)\} as const/.exec(src)
  if (!block) throw new Error(`${file} 里找不到 FEATURES 定义`)
  const out: Record<string, string> = {}
  for (const m of block[1].matchAll(/^\s*([A-Z0-9_]+):\s*'([a-z0-9_]+)'/gm)) {
    out[m[1]] = m[2]
  }
  return out
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) return walk(p)
    return /\.tsx?$/.test(entry.name) ? [p] : []
  })
}

const serverFeatures = parseFeatures(SERVER_LICENSE)

const sources = walk(SERVER_ROOT)
  .filter((f) => !NOT_ENFORCEMENT.includes(f))
  .map((f) => ({ inEe: f.startsWith(EE_ROOT), src: readFileSync(f, 'utf8') }))

function isEnforced(name: string, value: string, src: string): boolean {
  const call = new RegExp(`\\b(hasFeature|requireFeature|assertFeature)\\((?:c,\\s*)?FEATURES\\.${name}\\)`)
  // 密封特征传的是字面量（assignment.ts 里 const FEATURE = 'auto_assignment'），不是 FEATURES.X
  const sealed = src.includes('loadSealedModule(') && src.includes(`'${value}'`)
  return call.test(src) || sealed
}

const enforcedIn = (name: string, value: string, inEe: boolean) =>
  sources.some((s) => s.inEe === inEe && isEnforced(name, value, s.src))

describe('商业特征键', () => {
  it('至少有一个键（否则说明解析挂了，上一条会假通过）', () => {
    expect(Object.keys(serverFeatures).length).toBeGreaterThan(5)
  })

  it('强制点识别没挂：核心里的已知强制点能认出来', () => {
    expect(enforcedIn('AUTO_ASSIGNMENT', 'auto_assignment', false)).toBe(true)
  })

  const entries = Object.entries(serverFeatures)
  const eeOnly = entries.filter(([n, v]) => !enforcedIn(n, v, false))

  ;(HAS_SERVER_EE ? it : it.skip).each(eeOnly)('%s 在 server/ee 有强制点', (name, value) => {
    expect(enforcedIn(name, value, true)).toBe(true)
  })
})

describe('密封特征', () => {
  // 社区版源码不带 dist-premium/，没有密封核可比对
  it.runIf(existsSync(join(ROOT, 'dist-premium')))('注释标「密封」的键，dist-premium 下有对应的 .sealed', () => {
    const src = readFileSync(SERVER_LICENSE, 'utf8')
    const sealed = [...src.matchAll(/^\s*([A-Z0-9_]+):\s*'([a-z0-9_]+)',\s*\/\/\s*密封/gm)].map(
      (m) => m[2]
    )
    const onDisk = readdirSync(join(ROOT, 'dist-premium'))
      .filter((f) => f.endsWith('.sealed'))
      .map((f) => f.replace(/\.sealed$/, ''))
    expect(sealed.filter((f) => !onDisk.includes(f))).toEqual([])
  })
})
