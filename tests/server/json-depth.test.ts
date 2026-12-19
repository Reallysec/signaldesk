// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect } from 'vitest'
import { capDepth, DEPTH_TRUNCATED, MAX_PAYLOAD_DEPTH } from '../../server/lib/json-depth'

/** 告警报文深度截断：畸形的超深报文不能让入站 500 丢告警 */
describe('capDepth', () => {
  it('深度在上限内：原样返回同一个引用', () => {
    const v = { a: [{ b: { c: 1 } }], d: 'x' }
    expect(capDepth(v)).toBe(v)
  })

  it('超过上限：深层子树换成说明，浅层字段完整保留，1 万层也不爆栈', () => {
    let deep: any = 'leaf'
    for (let i = 0; i < 10_000; i++) deep = { d: deep }
    const out: any = capDepth({ title: 't', deep, list: [1, 2] })
    expect(out.title).toBe('t')
    expect(out.list).toEqual([1, 2])
    let cur = out.deep
    let depth = 1
    while (cur && typeof cur === 'object') {
      cur = cur.d
      depth++
    }
    expect(cur).toBe(DEPTH_TRUNCATED)
    expect(depth).toBe(MAX_PAYLOAD_DEPTH)
    expect(() => JSON.stringify(out, null, 2)).not.toThrow()
  })

  it('截断拷贝里的 "__proto__" 键仍是自有属性，不改原型', () => {
    let deep: any = 'leaf'
    for (let i = 0; i < 5; i++) deep = { d: deep }
    const parsed = JSON.parse(JSON.stringify({ x: deep }).replace('{"x"', '{"__proto__":{"evil":1},"x"'))
    const out: any = capDepth(parsed, 3)
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect(Object.getOwnPropertyDescriptor(out, '__proto__')!.value).toEqual({ evil: 1 })
    expect(out.evil).toBeUndefined()
  })

  it('类实例与基本类型不动', () => {
    const when = new Date()
    let deep: any = { when }
    for (let i = 0; i < 3; i++) deep = [deep]
    expect(capDepth(deep, 10)).toBe(deep)
  })
})
