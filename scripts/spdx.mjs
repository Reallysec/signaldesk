#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * spdx.mjs —— 给源码文件加 SPDX 许可证与版权头。
 *
 *   node scripts/spdx.mjs          # 给缺头的文件补上
 *   node scripts/spdx.mjs --check  # 只检查，缺头就以 1 退出（CI 用）
 *
 * 开源核心标 AGPL-3.0-only；企业模块（server/ee、app/ee、tests/ee）标
 * LicenseRef-SignalDesk-Commercial（见 LICENSE-COMMERCIAL.md）。
 *
 * 不加头的：自动生成的文件、类型声明、数据库迁移。
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOLDER = 'Anhui Reallysec Information Technology Ltd.'
const YEAR = 2026

const SCOPE = /^(app|server|tests|scripts|prisma|docker|integrations)\/.+\.(ts|tsx|js|mjs|cjs|sh|py)$/
const SKIP = [/\.gen\.ts$/, /\.d\.ts$/, /^prisma\/migrations\//]
const COMMERCIAL = /^(server|app|tests)\/ee\//

const licenseOf = (f) => (COMMERCIAL.test(f) ? 'LicenseRef-SignalDesk-Commercial' : 'AGPL-3.0-only')
const commentOf = (f) => (/\.(sh|py)$/.test(f) ? '#' : '//')

export function header(f) {
  const c = commentOf(f)
  return `${c} SPDX-License-Identifier: ${licenseOf(f)}\n${c} SPDX-FileCopyrightText: ${YEAR} ${HOLDER}\n`
}

/** 返回加好头的内容；已有 SPDX 头（任何许可）原样返回 null。 */
export function withHeader(f, text) {
  const head = text.split('\n', 6).join('\n')
  if (head.includes('SPDX-License-Identifier:')) return null
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const h = header(f).replace(/\n/g, eol)
  // shebang 必须留在第一行
  if (text.startsWith('#!')) {
    const i = text.indexOf('\n') + 1
    return text.slice(0, i) + h + text.slice(i)
  }
  return h + text
}

export function inScope(f) {
  return SCOPE.test(f) && !SKIP.some((re) => re.test(f))
}

function main() {
  const check = process.argv.includes('--check')
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)
  const missing = []
  for (const f of files) {
    let text
    try {
      text = readFileSync(join(ROOT, f), 'utf8')
    } catch {
      continue // 已删除未提交
    }
    if (!inScope(f)) continue
    const next = withHeader(f, text)
    if (next === null) continue
    missing.push(f)
    if (!check) writeFileSync(join(ROOT, f), next)
  }
  if (check) {
    if (missing.length) {
      console.error(`spdx: ${missing.length} file(s) without an SPDX header (run: npm run spdx)`)
      for (const f of missing) console.error('  ' + f)
      process.exit(1)
    }
    console.log('spdx: all source files have an SPDX header')
  } else {
    console.log(`spdx: added headers to ${missing.length} file(s)`)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
