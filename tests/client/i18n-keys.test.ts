// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { translate } from '@/context/language-provider'
import en from '@/locales/en'
import zh from '@/locales/zh'

/**
 * 一、translate() 的兜底语义。
 *
 * 原先字典未命中时一律 `language === 'zh' ? keyOrZh : args[0]` —— 对
 * `t('nav.tickets', '工单')` 这种形态刚好反了：中文界面拿到裸 key，
 * 英文界面拿到中文。这里把两种调用形态各钉一条。
 *
 * 二、字典 key 覆盖。
 *
 * 上面的兜底只是止损，真正要防的是 key 根本没进字典。zh / en 两份必须
 * 一一对应，且源码里 t('a.b') 用到的每个 key 都得存在 —— 缺了不会报错，
 * 只会在界面上默默显示英文兜底或裸 key。
 */
const ROOT = join(import.meta.dirname, '..', '..')
const DOTTED_KEY = /\bt\(\s*'([a-zA-Z0-9_][a-zA-Z0-9_.]*)'/g

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.tsx?$/.test(entry.name)) out.push(full)
  }
  return out
}

describe('translate 兜底语义', () => {
  it('命中字典时按语言返回译文', () => {
    expect(translate('zh', 'nav.tickets')).toBe(zh['nav.tickets'])
    expect(translate('en', 'nav.tickets')).toBe(en['nav.tickets'])
  })

  it('key 缺失时两种语言都拿到兜底文案，而不是裸 key', () => {
    expect(translate('zh', 'not.in.dict', ['兜底'])).toBe('兜底')
    expect(translate('en', 'not.in.dict', ['兜底'])).toBe('兜底')
  })

  it('中文当 key 的旧形态已经不再分流 —— 那条分支删了', () => {
    // 全仓 21 处内联双语已收进字典，翻译函数不再认这种形态。
    // 万一有人写回来，下面「不许用中文当 key」那条会先拦住。
    expect(translate('zh', '工单', ['Tickets'])).toBe('Tickets')
  })

  it('数字开头的实参当占位符，不当兜底', () => {
    expect(translate('en', 'no.such.key', ['42'])).toBe('no.such.key')
  })
})

describe('不许用中文当 key', () => {
  it('t() 的第一个实参都是点分 key，没有中文原文', () => {
    const hits: string[] = []
    for (const file of walk(join(ROOT, 'app'))) {
      if (file.includes('locales') || file.includes('language-provider')) continue
      readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .forEach((line, i) => {
          const m = line.match(/t\(\s*'([^']*[一-龥][^']*)'/)
          if (m) hits.push(`${file.slice(ROOT.length + 1)}:${i + 1} → ${m[1]}`)
        })
    }
    expect(hits).toEqual([])
  })
})

describe('翻译字典完整性', () => {
  it('zh 与 en 的 key 一一对应', () => {
    const zhKeys = Object.keys(zh)
    const enKeys = Object.keys(en)
    expect(zhKeys.filter((k) => !(k in en))).toEqual([])
    expect(enKeys.filter((k) => !(k in zh))).toEqual([])
  })

  it('源码里用到的点分 key 都在字典里', () => {
    const missing = new Set<string>()
    for (const file of walk(join(ROOT, 'app'))) {
      if (file.includes('locales')) continue
      const src = readFileSync(file, 'utf8')
      for (const m of src.matchAll(DOTTED_KEY)) {
        // 只认点分形式；t('key') 这种单词形参在 provider 自身的注释/实现里出现过
        if (!m[1].includes('.')) continue
        if (!(m[1] in zh)) missing.add(`${file.slice(ROOT.length + 1)}: ${m[1]}`)
      }
    }
    expect([...missing]).toEqual([])
  })
})
