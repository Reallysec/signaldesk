// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 静态守卫：服务端源码里不许出现带口令的连接串字面量。
 *
 * why：lib/redis.ts 曾把 `redis://:signaldesk_redis_2024@localhost:6379` 写死成默认值 ——
 * 口令进了源码，而且和 lib/env.ts 的默认值（无口令）打架，同一个 REDIS_URL 有两套默认，
 * 谁生效取决于哪个模块先读。默认值统一收在 env.ts 的 DEV_REDIS_URL，真实口令走环境变量。
 *
 * 匹配的是 `scheme://user:pass@host` 这种形态，不含口令的 `redis://localhost:6379` 不算。
 * 注释里提到历史值也会被拦 —— 这是故意的，别把口令抄回源码。
 */
const ROOT = join(import.meta.dirname, '..', '..')
// scheme://[user]:password@host —— 口令必须是字面量，${VAR} / 模板插值不算
const CREDENTIAL_URL = /\b[a-z][a-z0-9+.-]*:\/\/[^\s'"`$/]*:[^\s'"`$@/]+@/

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.name.endsWith('.ts')) out.push(full)
  }
  return out
}

describe('服务端源码不含硬编码凭据', () => {
  it('server/ 下没有带口令的连接串字面量', () => {
    const hits: string[] = []
    for (const file of walk(join(ROOT, 'server'))) {
      if (file.includes('.test.')) continue
      readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .forEach((line, i) => {
          if (CREDENTIAL_URL.test(line)) hits.push(`${file.slice(ROOT.length + 1)}:${i + 1}`)
        })
    }
    expect(hits).toEqual([])
  })
})
