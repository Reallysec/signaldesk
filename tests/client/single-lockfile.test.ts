// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 静态守卫：仓库只留一个锁文件，且必须是 npm 的。
 *
 * why：Dockerfile、CI（ci.yml / release.yml）、scripts/build-release.sh 一律跑
 * `npm ci` —— 它只认 package-lock.json。仓库里曾同时躺着一份 pnpm-lock.yaml，
 * 停更几周后与 package.json 已经对不上（依赖多的多、少的少），谁误信它跑一次
 * `pnpm install` 就会装出一套和线上不一样的依赖树，而且不报任何错。
 */
const ROOT = join(import.meta.dirname, '..', '..')

describe('包管理器锁文件', () => {
  it('只有 package-lock.json，没有其它包管理器的锁文件', () => {
    expect(existsSync(join(ROOT, 'package-lock.json'))).toBe(true)
    for (const stray of ['pnpm-lock.yaml', 'yarn.lock', 'bun.lockb']) {
      expect(existsSync(join(ROOT, stray))).toBe(false)
    }
  })
})
