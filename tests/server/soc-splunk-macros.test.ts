// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import {
  expandSplMacros,
  splitMacroArgs,
  splPrecheckError,
  type MacroDefinition,
} from '../../server/services/soc/connectors/splunk'

/**
 * SPL 宏展开。why 守着：宏定义在客户 Splunk 上，可能含写命令；只读校验必须看展开后的
 * 结果，而且提交给 Splunk 的就是这份结果。展开逻辑一旦漏了某种写法，写命令就能藏进宏里。
 */
function lookupOf(defs: Record<string, Partial<MacroDefinition>>) {
  const calls: string[] = []
  const lookup = async (stanza: string) => {
    calls.push(stanza)
    const d = defs[stanza]
    return d ? { definition: d.definition ?? '', args: d.args ?? [], isEval: d.isEval ?? false } : null
  }
  return { lookup, calls }
}

describe('expandSplMacros', () => {
  it('没有宏原样返回，不查任何定义', async () => {
    const { lookup, calls } = lookupOf({})
    expect(await expandSplMacros('index=main | stats count', lookup)).toBe('index=main | stats count')
    expect(calls).toEqual([])
  })

  it('嵌套展开，带参数的宏按 name(N) 查', async () => {
    const { lookup, calls } = lookupOf({
      notable: { definition: '`notable_by_id("*")`' },
      'notable_by_id(1)': { definition: '`idx` | search event_id="$event_id$"', args: ['event_id'] },
      idx: { definition: 'index=notable' },
    })
    expect(await expandSplMacros('`notable` | head 1', lookup)).toBe('index=notable | search event_id="*" | head 1')
    expect(calls).toEqual(['notable', 'notable_by_id(1)', 'idx'])
  })

  it('同一个宏多次出现只查一次', async () => {
    const { lookup, calls } = lookupOf({ idx: { definition: 'index=a' } })
    expect(await expandSplMacros('`idx` OR `idx`', lookup)).toBe('index=a OR index=a')
    expect(calls).toEqual(['idx'])
  })

  it('多个参数：括号和引号里的逗号不切开', async () => {
    const { lookup } = lookupOf({
      'pair(2)': { definition: 'eval x=$a$, y=$b$', args: ['a', 'b'] },
    })
    expect(await expandSplMacros('`pair(coalesce(p, q), "1,2")`', lookup)).toBe('eval x=coalesce(p, q), y=1,2')
  })

  const rejections: Array<[string, Record<string, Partial<MacroDefinition>>, string, RegExp]> = [
    ['宏不存在', {}, '`missing`', /macro not found/],
    ['iseval 宏', { e: { definition: 'x', isEval: true } }, '`e`', /eval-based/],
    ['参数个数不符', { 'm(1)': { definition: '$a$', args: ['a', 'b'] } }, '`m(1)`', /expects 2 arguments/],
    ['循环引用', { a: { definition: '`b`' }, b: { definition: '`a`' } }, '`a`', /macro cycle: a -> b -> a/],
    ['自引用', { a: { definition: 'x `a`' } }, '`a`', /macro cycle/],
    ['反引号不成对', {}, 'index=x `oops', /unbalanced/],
    ['非法宏调用', {}, '`a b`', /invalid macro call/],
  ]
  it.each(rejections)('拒绝：%s', async (_name, defs, spl, re) => {
    await expect(expandSplMacros(spl, lookupOf(defs).lookup)).rejects.toThrow(re)
  })

  it('嵌套超过 10 层拒绝', async () => {
    const defs: Record<string, Partial<MacroDefinition>> = {}
    for (let i = 0; i < 12; i++) defs[`m${i}`] = { definition: '`m' + (i + 1) + '`' }
    defs.m12 = { definition: 'index=x' }
    await expect(expandSplMacros('`m0`', lookupOf(defs).lookup)).rejects.toThrow(/nesting exceeds 10/)
  })

  it('展开后超长拒绝（防止指数级展开）', async () => {
    const defs: Record<string, Partial<MacroDefinition>> = { leaf: { definition: 'x'.repeat(500) } }
    for (let i = 0; i < 8; i++) {
      const child = i === 0 ? 'leaf' : 'l' + (i - 1)
      defs['l' + i] = { definition: '`' + child + '` `' + child + '`' }
    }
    await expect(expandSplMacros('`l7`', lookupOf(defs).lookup)).rejects.toThrow(/exceeds 20000 characters/)
  })
})

describe('splitMacroArgs', () => {
  it('引号里的转义引号不结束字符串', () => {
    expect(splitMacroArgs('"a\\"b,c", d')).toEqual(['"a\\"b,c"', 'd'])
  })
})

describe('splPrecheckError：展开前看得见的部分', () => {
  it('宏外面的写命令直接拒，不必去读宏定义', () => {
    expect(splPrecheckError('`notable` | collect index=x')).toMatch(/collect/)
  })

  it('只有宏、看不见写命令时放行到展开阶段', () => {
    expect(splPrecheckError('`notable` | stats count')).toBeNull()
  })
})
