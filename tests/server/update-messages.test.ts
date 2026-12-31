// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { toEnglish } from '../../server/lib/messages'

/**
 * 静态守卫：更新过程中会显示在后台的每一句中文都有英文版。
 * 翻不到时页面照样显示中文、没有任何报错，所以只能扫源码来钉。
 */
const ROOT = join(import.meta.dirname, '..', '..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const CJK = /[一-鿿]/

/** 从 start（开引号之后）读完一个 bash 双引号串，变量与 $(…) 换成 7；${x:-默认} 取默认值 */
function bashString(src: string, start: number): string {
  let out = ''
  for (let i = start; i < src.length; i++) {
    const ch = src[i]
    if (ch === '"') return out
    if (ch === '\\') {
      i++
      if (src[i] !== '\n') out += src[i]
    } else if (ch === '$' && src[i + 1] === '(') {
      let depth = 0
      let quote = ''
      for (i++; i < src.length; i++) {
        const c = src[i]
        if (quote) {
          if (c === '\\' && quote === '"') i++
          else if (c === quote) quote = ''
        } else if (c === '"' || c === "'") quote = c
        else if (c === '(') depth++
        else if (c === ')' && --depth === 0) break
      }
      out += '7'
    } else if (ch === '$') {
      const m = /^\$(?:\{[^}]*?(?::-([^}]*))?\}|[A-Za-z_]\w*|\d)/.exec(src.slice(i))
      if (!m) throw new Error(`看不懂的变量: ${src.slice(i, i + 30)}`)
      out += m[1] || '7'
      i += m[0].length - 1
    } else out += ch
  }
  throw new Error('引号没有闭合')
}

function shellMessages(): string[] {
  const src = read('scripts/rst-update.sh')
  // --prune-old 不写状态文件，它的报错只在终端里
  const end = src.indexOf('\ndo_prune_old() {')
  expect(end).toBeGreaterThan(0)
  return [...src.slice(0, end).matchAll(/(?:\bdie|\bphase [a-z_]+) "/g)].map((m) =>
    bashString(src, m.index + m[0].length)
  )
}

/** JS / TS 里的字符串字面量，插值换成 7；`…` + `…` 拼起来 */
function jsMessages(file: string, call: RegExp): string[] {
  return [...read(file).matchAll(call)].map((m) =>
    [...m[1].matchAll(/(['`])((?:\\.|(?!\1)[^\\])*)\1/g)]
      .map((s) => s[2].replace(/\$\{[^{}]*\}/g, '7'))
      .join('')
  )
}
const LITERAL = String.raw`(?:'[^'\n]*'|\x60[^\x60]*\x60)`
const ERRORS = new RegExp(String.raw`Error\(\s*(${LITERAL}(?:\s*\+\s*${LITERAL})*)`, 'g')

const untranslated = (texts: string[]) => texts.filter((t) => CJK.test(t) && CJK.test(toEnglish(t)))

describe('更新文案都有英文版', () => {
  it('rst-update.sh', () => {
    const texts = shellMessages().filter((t) => CJK.test(t))
    expect(texts.length).toBeGreaterThan(40)
    expect(untranslated(texts)).toEqual([])
  })

  it('updater 侧车', () => {
    // 退出原因那条是嵌套模板，下面单独断言
    const texts = jsMessages('docker/updater/server.mjs', /(?:message: |\bfail\()(`(?:[^`$]|\$\{[^{}`]*\})*`|'[^'\n]*')/g)
    expect(texts.filter((t) => CJK.test(t)).length).toBeGreaterThanOrEqual(5)
    expect(untranslated(texts)).toEqual([])
    expect(read('docker/updater/server.mjs')).toContain(
      '`安装进程异常退出(${signal ? `信号 ${signal}` : `退出码 ${code}`}),停在「${s?.state ?? \'queued\'}」阶段`'
    )
    expect(toEnglish('安装进程异常退出(信号 SIGKILL),停在「installing」阶段')).toBe(
      'The install process was killed (signal SIGKILL) while installing'
    )
    expect(toEnglish('安装进程异常退出(退出码 127),停在「queued」阶段')).toBe(
      'The install process exited unexpectedly (exit code 127) while queued'
    )
  })

  it('install.sh', () => {
    const src = read('scripts/install.sh')
    const texts = [...src.matchAll(/write_update_status (?:healthy|failed) "/g)].map((m) =>
      bashString(src, m.index + m[0].length)
    )
    expect(texts.some((t) => CJK.test(t))).toBe(true)
    expect(untranslated(texts)).toEqual([])
  })

  it.each(['staged-verify', 'release-store', 'tar-extract'])('更新包校验 %s', (f) => {
    const texts = jsMessages(`server/lib/rstlic/${f}.ts`, ERRORS)
    expect(texts.some((t) => CJK.test(t))).toBe(true)
    expect(untranslated(texts)).toEqual([])
  })
})

describe('更新文案的翻译', () => {
  it('值原样搬过去，相近的句子不串', () => {
    expect(toEnglish('安装 1.4.5')).toBe('Installing 1.4.5')
    expect(toEnglish("安装 1.4.5 被中断且新版本不健康,已回滚到 '1.4.4' 并确认健康")).toBe(
      'The 1.4.5 install was interrupted and the new version was unhealthy. Rolled back to 1.4.4, which is healthy'
    )
    expect(toEnglish('另一个 rst-update 正在运行(锁 /opt/x/lock,持有者 未知);中止')).toBe(
      'Another rst-update is running (lock /opt/x/lock, held by unknown). Aborted'
    )
  })

  it('嵌在里面的原因也翻', () => {
    const out = toEnglish(
      '复核未通过:交付包 sha256 与签名 manifest 不符。暂存的更新可能被篡改或损坏:不要用 rst-update.sh 手动安装它。在宿主删除 data/release/current.json 与 data/release/staging 后,到后台重新下载'
    )
    expect(out).toMatch(/^Verification failed: the package sha256 does not match the signed manifest\. /)
    expect(out).not.toMatch(CJK)
  })
})
