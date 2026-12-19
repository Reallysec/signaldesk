// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 静态守卫：前端自己抛的 Error 不许写死中文。
 *
 * 这些消息大多直接落进 `toast.error(err.message)` 或 `{(error as Error).message}` ——
 * 中间没有任何翻译环节，写死中文就是英文界面弹中文。和 zod 校验消息是同一类坑，
 * 区别是它连红色输入框都没有，只闪一下 toast，更不容易被发现。
 *
 * 两种写法都合规：
 *   组件里 —— `throw new Error(t('detail.assignFailed'))`
 *   模块里 —— `throw new Error(tr('common.serverUnavailable'))`
 *             （lib/auth.ts 那种非组件函数，用 currentLanguage() + translate()）
 *
 * 后端返回的整句报错（`data.message`）不在此列：服务端按 cookie 里的语言本地化过了。
 */
const ROOT = join(import.meta.dirname, '..', '..')
const SCAN = join(ROOT, 'app')
const CJK = /[一-龥]/
const THROWN = /throw new Error\(\s*'([^']*)'/g

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.tsx?$/.test(entry.name)) out.push(full)
  }
  return out
}

describe('前端抛出的错误走 i18n', () => {
  it('app 下没有 throw new Error(中文字面量)', () => {
    const hits: string[] = []
    for (const file of walk(SCAN)) {
      const src = readFileSync(file, 'utf8')
      src.split(/\r?\n/).forEach((line, i) => {
        for (const m of line.matchAll(THROWN)) {
          if (CJK.test(m[1])) hits.push(`${file.slice(ROOT.length + 1)}:${i + 1} → ${m[1]}`)
        }
      })
    }
    expect(hits).toEqual([])
  })
})
