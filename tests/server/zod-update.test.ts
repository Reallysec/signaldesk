// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { partialWithoutDefaults } from '../../server/lib/zod-update'

/** 局部更新 schema：未传字段不能被默认值填回（联调 D6） */

describe('partialWithoutDefaults', () => {
  const create = z.object({
    name: z.string().min(1),
    enabled: z.boolean().default(true),
    timezone: z.string().default('Asia/Shanghai'),
    tags: z.array(z.string()).prefault([]),
    nested: z.object({ a: z.number().default(1) }).optional(),
  })

  it('对照：Zod 4 的 .partial() 会把默认值填回（这就是缺陷本身）', () => {
    expect(create.partial().parse({ name: 'x' })).toMatchObject({ enabled: true, timezone: 'Asia/Shanghai' })
  })

  it('未传字段不出现在结果里；传了的照常校验', () => {
    const patch = partialWithoutDefaults(create)
    expect(patch.parse({ name: 'x' })).toEqual({ name: 'x' })
    expect(patch.parse({})).toEqual({})
    expect(patch.parse({ enabled: false })).toEqual({ enabled: false })
    expect(patch.safeParse({ name: '' }).success).toBe(false)
    expect(patch.safeParse({ enabled: 'yes' }).success).toBe(false)
  })

  it('嵌套对象整块替换：传了就按完整对象解析，内部默认值照常生效', () => {
    expect(partialWithoutDefaults(create).parse({ nested: {} })).toEqual({ nested: { a: 1 } })
  })

  it('处理不了的写法直接抛错：默认值那层带校验 / 默认值被 optional、nullable 包着', () => {
    expect(() => partialWithoutDefaults(z.object({ a: z.string().default('x').refine(() => true) }))).toThrow(/带校验/)
    expect(() => partialWithoutDefaults(z.object({ a: z.string().default('x').optional() }))).toThrow(/包着/)
    expect(() => partialWithoutDefaults(z.object({ a: z.string().default('x').nullable() }))).toThrow(/包着/)
    expect(() => partialWithoutDefaults(z.object({ a: z.string().default('x').nullable().optional() }))).toThrow(/包着/)
    // 默认值在最外层、校验在里面的写法可以处理，且校验保留
    const ok = partialWithoutDefaults(
      z.object({ a: z.string().refine((v) => v !== 'bad').default('x'), b: z.string().nullable().optional() })
    )
    expect(ok.parse({})).toEqual({})
    expect(ok.safeParse({ a: 'bad' }).success).toBe(false)
  })

  it('保留 strict 等对象配置，可以继续 extend', () => {
    const patch = partialWithoutDefaults(create.strict()).extend({ isActive: z.boolean().optional() })
    expect(patch.safeParse({ unknown: 1 }).success).toBe(false)
    expect(patch.parse({ isActive: false })).toEqual({ isActive: false })
  })
})

describe('仓库里不再直接对 create schema 用 .partial() 做 PATCH', () => {
  // 守护：新增的局部更新路由忘了用 partialWithoutDefaults，默认值会悄悄覆盖库里的值。
  // 下列是已核对过、schema 里没有 .default() 的例外（新增前请确认同样没有）
  const ALLOWED = new Set([
    'server/ee/routes/sso.ts',
    'server/routes/knowledge.ts',
    'server/routes/playbooks.ts',
    'server/routes/tickets.ts',
    // assets：updateSchema 由不带默认值的 assetFields 组成；批量导入是新建，要默认值
    'server/routes/assets.ts',
  ])

  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) walk(p, out)
      else if (p.endsWith('.ts')) out.push(p.replace(/\\/g, '/'))
    }
    return out
  }

  it('.partial() 只出现在核对过的文件里', () => {
    const offenders = walk('server')
      .filter((f) => !ALLOWED.has(f) && f !== 'server/lib/zod-update.ts')
      // 带 mask 的 .partial({ a: true }) 同样会留下默认值，一并拦
      .filter((f) => /\.partial\(/.test(readFileSync(f, 'utf8')))
    expect(offenders).toEqual([])
  })
})
