#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 生成 THIRD-PARTY-NOTICES.md。
 *
 * 闭源分发不减轻上游依赖的署名义务 —— MIT / Apache-2.0 / ISC / BSD 都要求
 * 随二进制附带其许可证文本。发版前跑一次,产物随镜像 ship。
 *
 * 用法: npm run notices
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8'))

// 排除自身 —— 本仓库不是第三方组件,它的许可证在 LICENSE 里。
const self = `${pkg.name}@${pkg.version}`

// why 用 shell 起 npx：Node 22 起在 Windows 上直接 spawn `.cmd` 会 EINVAL
// （CVE-2024-27980 的修复收紧了批处理文件的调用），本机因此跑不了这个脚本，
// 只有 Linux CI 能生成 NOTICES —— 改依赖后本地无法复核，等于没有守卫。
const isWindows = process.platform === 'win32'
const body = execFileSync(
  isWindows ? 'npx.cmd' : 'npx',
  [
    '--yes',
    'license-checker-rseidelsohn',
    '--production',
    '--plainVertical',
    '--excludePackages',
    self,
  ],
  {
    cwd: root,
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
    shell: isWindows,
  }
)

if (!body.trim()) {
  console.error('[notices] license-checker 无输出 —— 先跑 npm ci,不要写出空 NOTICES')
  process.exit(1)
}

const outFile = join(root, 'THIRD-PARTY-NOTICES.md')
const header = readFileSync(join(root, 'scripts', 'notices-header.md'), 'utf-8')

/**
 * 从 plainVertical 输出里抽出「包@版本 → 许可证」的集合。
 *
 * why 比集合而不是比字节：license-checker 的输出取决于本机 node_modules 的实际
 * 布局，Windows 与 Linux 上做不到逐字相等（实测 CI 上 496 行进 496 行出，
 * 而依赖集合完全一样）。署名义务关心的只有「哪些包、什么许可证」，
 * 那才是要守的不变量；格式差异不是,拿它当门禁只会逼人反复空转。
 */
// 原生二进制包按平台分发（msgpackr-extract-win32-x64、@esbuild/linux-x64、
// lightningcss-linux-x64-gnu 之类）。比对时整条跳过，只比它们的主包：
// - 名字随平台变，带作用域的（@esbuild/<平台>）前面是 / 不是 -；
// - 装不装也随平台变：开发依赖 lightningcss 1.32.0 的 Linux 二进制在 Linux 上被
//   license-checker 算进 --production，Windows 上不会（1.1.0 发版流水线踩过）。
// 归一成同名条目解决不了「有没有」的差别。主包照比，真多出一个包、或换了许可证照样拦得住；
// 进包的 NOTICES 由流水线在构建机上重生成，平台二进制的署名一条不少。
const PLATFORM_PKG =
  /[-/](linux|win32|darwin|freebsd|openbsd|sunos|android)-(x64|arm64|ia32|arm|s390x|ppc64|riscv64|loong64)(-musl|-gnu|-gnueabihf|-msvc)?$/

// 名字里看不出平台的也有（napi-windows-process-start-time 只在 Windows 上装，1.4.6 发版流水线踩过）：
// 锁文件里写了 os / cpu 限制的同样跳过
const platformOnly = new Set(
  Object.entries(JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf-8')).packages)
    .filter(([, p]) => p.os || p.cpu)
    .map(([path, p]) => `${path.split('node_modules/').pop()}@${p.version}`)
)

function entries(text) {
  const set = new Set()
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length - 1; i++) {
    const m = lines[i].match(/^(\S+) (\d[^\s]*)$/)
    if (!m || !lines[i + 1].trim()) continue
    if (PLATFORM_PKG.test(m[1]) || platformOnly.has(`${m[1]}@${m[2]}`)) continue
    set.add(`${m[1]}@${m[2]} :: ${lines[i + 1].trim()}`)
  }
  return set
}

if (process.argv.includes('--check')) {
  const fresh = entries(body)
  const old = entries(readFileSync(outFile, 'utf-8'))
  const added = [...fresh].filter((x) => !old.has(x))
  const removed = [...old].filter((x) => !fresh.has(x))
  if (added.length || removed.length) {
    console.error('[notices] THIRD-PARTY-NOTICES.md 与当前依赖不一致,本地跑 npm run notices 并提交。')
    for (const x of added.slice(0, 20)) console.error(`  + ${x}`)
    for (const x of removed.slice(0, 20)) console.error(`  - ${x}`)
    if (added.length + removed.length > 40) console.error('  …(已截断)')
    process.exit(1)
  }
  console.log(`[notices] 依赖署名一致(${fresh.size} 个包)`)
  process.exit(0)
}

writeFileSync(outFile, header + body, 'utf-8')

const count = (body.match(/\n\n/g) || []).length
console.log(`[notices] THIRD-PARTY-NOTICES.md 已生成(约 ${count} 个条目)`)
