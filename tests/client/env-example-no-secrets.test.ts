// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 静态守卫：.env.example 里的口令必须是占位符，不能是能直接用的值。
 *
 * why：DEPLOY.md 两处都写 `cp .env.example .env`。填好的示例口令会被原样带进
 * 生产 —— Postgres 和 Redis 照常启动、健康检查照常绿，唯一的问题是口令全世界
 * 都知道，而没有任何机制会提醒操作者。留成占位符则容器起不来
 * （实测 `--requirepass` 拿到含空格的值会 FATAL CONFIG FILE ERROR），
 * 在第一次 `docker compose up` 就暴露，而不是上线三个月后。
 *
 * 写法与 secrets/signaldesk.prod.env.example 一致：`<generate-with: ...>`。
 */
const ROOT = join(import.meta.dirname, '..', '..')
const SECRET_VARS = ['DB_PASSWORD', 'REDIS_PASSWORD']

describe('.env.example 不提供可用口令', () => {
  const text = readFileSync(join(ROOT, '.env.example'), 'utf8')

  it.each(SECRET_VARS)('%s 是占位符而不是真值', (name) => {
    const line = text.split(/\r?\n/).find((l) => l.startsWith(`${name}=`))
    expect(line, `${name} 不在 .env.example 里`).toBeDefined()
    const value = line!.slice(name.length + 1).trim()
    expect(value).toMatch(/^<.*>$/)
  })

  it('连接串里没有内联的明文口令', () => {
    for (const line of text.split(/\r?\n/)) {
      if (!/^(DATABASE_URL|REDIS_URL)=/.test(line)) continue
      // 形如 scheme://user:pass@host —— 口令段必须是 <...> 占位符
      const m = line.match(/:\/\/[^:@\s"']*:([^@\s"']*)@/)
      if (m) expect(m[1], line).toMatch(/^<.*>$/)
    }
  })
})
