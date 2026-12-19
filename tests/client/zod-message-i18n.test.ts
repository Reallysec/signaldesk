// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import en from '@/locales/en'
import zh from '@/locales/zh'

/**
 * 静态守卫：zod schema 的校验消息必须是 i18n key，不能写死中文。
 *
 * why 不在 schema 里调 t()：schema 是模块级常量，渲染前就求值了，那里没有
 * language context。所以约定是 message 写 'validation.*' key，由
 * components/ui/form.tsx 的 FormMessage 这唯一出口翻译。
 *
 * why 要钉：写死中文时 tsc / build / eslint 全过，只有把界面切到英文、
 * 再把某个字段留空，才看得见弹出来的是中文 —— 没人会为了这个专门去点一遍。
 */
const ROOT = join(import.meta.dirname, '..', '..')
const SCAN = join(ROOT, 'app')
const CJK = /[一-龥]/
// zod 的几种给消息的方式：min/max/length/email/regex 的第二参、message:、error: 回调
const ZOD_MESSAGE =
  /(?:\b(?:min|max|length|email|url|regex|startsWith|endsWith)\([^)]*?|message:\s*|error:[^\n]*?\?\s*)'([^']+)'/g

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.tsx?$/.test(entry.name)) out.push(full)
  }
  return out
}

describe('zod 校验消息走 i18n', () => {
  it('schema 里没有写死的中文校验消息', () => {
    const hits: string[] = []
    for (const file of walk(SCAN)) {
      if (file.includes('locales')) continue
      const src = readFileSync(file, 'utf8')
      if (!src.includes('z.')) continue
      src.split(/\r?\n/).forEach((line, i) => {
        for (const m of line.matchAll(ZOD_MESSAGE)) {
          if (CJK.test(m[1])) hits.push(`${file.slice(ROOT.length + 1)}:${i + 1} → ${m[1]}`)
        }
      })
    }
    expect(hits).toEqual([])
  })

  it('用到的 validation.* key 在 zh / en 两份字典里都有', () => {
    const missing: string[] = []
    for (const file of walk(SCAN)) {
      if (file.includes('locales')) continue
      for (const m of readFileSync(file, 'utf8').matchAll(/'(validation\.[A-Za-z0-9_]+)'/g)) {
        if (!(m[1] in zh) || !(m[1] in en)) {
          missing.push(`${file.slice(ROOT.length + 1)}: ${m[1]}`)
        }
      }
    }
    expect(missing).toEqual([])
  })
})

/**
 * 顺带钉住 placeholder：它和校验消息是同一类坑 —— 写死中文时英文界面照样显示中文，
 * 而 placeholder 是灰字示例值，扫一眼很容易略过去。
 * 实测漏过 5 处（新建用户的「张三」、租户显示名的「ACME 公司」、SSO 名称、
 * 通知模板正文、剧本粘贴清单）。
 */
describe('placeholder 走 i18n', () => {
  it('JSX 里没有写死中文的 placeholder', () => {
    const hits: string[] = []
    for (const file of walk(SCAN)) {
      if (file.includes('locales')) continue
      readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .forEach((line, i) => {
          const m = line.match(/placeholder=(?:'([^']*)'|\{'([^']*)'\}|"([^"]*)")/)
          const text = m?.[1] ?? m?.[2] ?? m?.[3]
          if (text && CJK.test(text)) hits.push(`${file.slice(ROOT.length + 1)}:${i + 1} → ${text}`)
        })
    }
    expect(hits).toEqual([])
  })
})
