// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { z } from 'zod'
import { pageQuery, limitQuery, toSkipTake } from '../../server/lib/pagination'

/**
 * 回归护栏：列表接口的分页参数曾经能让任意登录用户打出 500。
 *
 * `z.string().default('1').transform(Number)` 对 'abc' 得到 NaN、对 '0' 得到 0，
 * 两者都会被原样交给 Prisma 的 skip/take 并直接抛异常。同一段代码在 7 个路由里
 * 各抄了一份，所以同一个 bug 有 7 个入口。limit 还完全没有上限。
 */

const schema = z.object({ page: pageQuery, limit: limitQuery(25) })

describe('pagination — 非法输入一律钳制，绝不产出 NaN/负数', () => {
  const cases: Array<[string, Record<string, string> | undefined, number, number]> = [
    ['缺省', {}, 1, 25],
    ['正常值', { page: '3', limit: '50' }, 3, 50],
    ['page=0', { page: '0' }, 1, 25],
    ['page=-1', { page: '-1' }, 1, 25],
    ['page=abc', { page: 'abc' }, 1, 25],
    ['page 空串', { page: '' }, 1, 25],
    ['limit=0', { limit: '0' }, 1, 1],
    ['limit=-5', { limit: '-5' }, 1, 1],
    ['limit=abc', { limit: 'abc' }, 1, 25],
    ['limit 超上限', { limit: '1000000' }, 1, 200],
    ['limit=1e9 科学计数', { limit: '1e9' }, 1, 200],
    ['limit 小数', { limit: '10.9' }, 1, 10],
    ['page=Infinity', { page: 'Infinity' }, 1, 25],
    ['page=NaN', { page: 'NaN' }, 1, 25],
  ]

  for (const [name, input, expPage, expLimit] of cases) {
    it(name, () => {
      const out = schema.parse(input)
      expect(out.page).toBe(expPage)
      expect(out.limit).toBe(expLimit)
      expect(Number.isSafeInteger(out.page)).toBe(true)
      expect(Number.isSafeInteger(out.limit)).toBe(true)
    })
  }

  it('产出的 skip/take 永远非负且有界', () => {
    for (const raw of ['0', '-1', 'abc', '', 'NaN', 'Infinity', '1e99', '3']) {
      const { page, limit } = schema.parse({ page: raw, limit: raw })
      const { skip, take } = toSkipTake(page, limit)
      expect(skip).toBeGreaterThanOrEqual(0)
      expect(take).toBeGreaterThan(0)
      expect(take).toBeLessThanOrEqual(200)
    }
  })

  it('自定义上限生效', () => {
    const s = z.object({ limit: limitQuery(100, 500) })
    expect(s.parse({ limit: '400' }).limit).toBe(400)
    expect(s.parse({ limit: '9999' }).limit).toBe(500)
    expect(s.parse({}).limit).toBe(100)
  })
})

/**
 * 回归护栏：映射到 Postgres int4 的整型字段必须有上界。
 *
 * `z.number().int().min(1)` 会放行 2**40 —— 它是合法的 JS 安全整数，
 * 却超出 int4 的 2147483647，最终以 500 冒出来（实测 PATCH /api/users/:id
 * 传 maxWip: 2**40 就是 500）。上界应该在 zod 层挡住，返回 400。
 */
describe('整型字段上界（防 int4 溢出打成 500）', () => {
  const maxWip = z.number().int().min(1).max(1000)

  it('接受合理值', () => {
    expect(maxWip.parse(1)).toBe(1)
    expect(maxWip.parse(1000)).toBe(1000)
  })

  it('拒绝 0、负数、小数', () => {
    for (const bad of [0, -5, 1.5]) expect(() => maxWip.parse(bad)).toThrow()
  })

  it('拒绝超出 int4 的值', () => {
    for (const bad of [1001, 2 ** 31, 2 ** 40, Number.MAX_SAFE_INTEGER]) {
      expect(() => maxWip.parse(bad)).toThrow()
    }
  })
})
