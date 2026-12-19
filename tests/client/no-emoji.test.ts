// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, it, expect } from 'vitest'

/**
 * 产品内不使用 emoji 图标 —— 需要图形符号一律走 lucide-react 组件。
 *
 * why 连 seed / 日志一起管：emoji 一旦进了仓库，就会被人从日志或种子数据复制到
 * 界面文案里。统一在源头拦掉，比事后逐处清理便宜。
 *
 * 例外是 © ® ™ 这类排版符号：它们属于文字排印，不是图标。
 */
const ROOT = join(import.meta.dirname, '..', '..')
const SCAN_DIRS = ['app', 'server', 'prisma']
const EXT = /\.(tsx?|jsx?|css|html|json|md)$/
const TYPOGRAPHIC = new Set(['©', '®', '™'])

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) {
      if (!/^(node_modules|\.git|dist)$/.test(e.name)) walk(p, out)
    } else if (EXT.test(e.name)) out.push(p)
  }
  return out
}

describe('产品内不出现 emoji', () => {
  it('src / server / prisma 下没有 emoji 字符', () => {
    const re = /\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]|\u{FE0F}/gu
    const hits: string[] = []

    for (const d of SCAN_DIRS) {
      const dir = join(ROOT, d)
      try {
        if (!statSync(dir).isDirectory()) continue
      } catch {
        continue
      }
      for (const f of walk(dir)) {
        readFileSync(f, 'utf8')
          .split('\n')
          .forEach((line, i) => {
            const found = line.match(re)?.filter((c) => !TYPOGRAPHIC.has(c))
            if (found?.length) {
              hits.push(
                `${relative(ROOT, f).replace(/\\/g, '/')}:${i + 1} [${[...new Set(found)].join('')}]`
              )
            }
          })
      }
    }

    expect(hits, `发现 emoji，请改用 lucide 图标：\n${hits.join('\n')}`).toEqual(
      []
    )
  })
})
