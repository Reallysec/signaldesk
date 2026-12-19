// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 静态守卫：不许把颜色令牌套进 hsl() / rgb()。
 *
 * base-nova 主题的令牌是 `oklch(0.922 0 0)` 这种完整颜色值，不是 shadcn 早期
 * 那种 `222 47% 11%` 的裸通道数。套进 `hsl(var(--x))` 得到 `hsl(oklch(...))`，
 * 语法非法 —— 浏览器把整条声明的颜色部分丢掉，阴影/边框直接不画。
 *
 * 这类错误一声不吭：tsc、vite build、eslint 全过，只有在真实渲染里盯着看才发现。
 * 实际留了一处 —— sidebar.tsx 的 outline 变体，两条 box-shadow 都不生效，
 * 因为那个变体全仓 0 处调用，肉眼也看不见。
 *
 * 从 shadcn 老版本抄组件、或者 CLI 重新生成时最容易带回来，所以钉在这里。
 */
const ROOT = join(import.meta.dirname, '..', '..')
const SCAN = join(ROOT, 'app')
const EXT = ['.ts', '.tsx', '.css']
const BAD = /\b(hsla?|rgba?)\(\s*var\(--/

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (EXT.some((e) => entry.name.endsWith(e))) out.push(full)
  }
  return out
}

describe('颜色令牌不套 hsl() / rgb()', () => {
  it('app 下没有 hsl(var(--…)) 这类无效颜色值', () => {
    const hits: string[] = []
    for (const file of walk(SCAN)) {
      const lines = readFileSync(file, 'utf8').split(/\r?\n/)
      lines.forEach((line, i) => {
        if (BAD.test(line)) {
          hits.push(`${file.slice(ROOT.length + 1)}:${i + 1}`)
        }
      })
    }
    expect(hits).toEqual([])
  })
})
