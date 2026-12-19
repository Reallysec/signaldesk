// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, expect, it } from 'vitest'
import { hardLineBreaks } from '../../app/features/shared/markdown'

const legacy = (s: string) => s.replace(/(?<!\n)\n(?!\n)/g, '  \n')

describe('hardLineBreaks 单换行转硬换行', () => {
  it('没有围栏时与原来的正则逐字一致', () => {
    const cases = ['', 'a', 'a\nb', 'a\n\nb', 'a\n', '\na', '\n', '\n\n', 'a\n\n\nb\nc\n', '- x\n- y\n\n## h\np', 'a\r\nb']
    for (const s of cases) expect(hardLineBreaks(s)).toBe(legacy(s))
  })

  it('围栏代码块里的行不补空格，围栏外照旧', () => {
    const s = '## 原始描述\n```json\n{\n  "a": 1\n}\n```\nafter\nmore'
    expect(hardLineBreaks(s)).toBe('## 原始描述  \n```json\n{\n  "a": 1\n}\n```  \nafter  \nmore')
  })

  it('更长的围栏：里面较短的 ``` 不算闭合', () => {
    const s = '`````text\nx\n```\ny\n`````\nz\nw'
    expect(hardLineBreaks(s)).toBe('`````text\nx\n```\ny\n`````  \nz  \nw')
  })

  it('~~~ 围栏，以及未闭合的围栏一直到文末', () => {
    expect(hardLineBreaks('~~~\na\nb\n~~~\nc\nd')).toBe('~~~\na\nb\n~~~  \nc  \nd')
    expect(hardLineBreaks('p\nq\n```\na\nb')).toBe('p  \nq  \n```\na\nb')
  })

  it('信息串里带反引号的不是围栏（是行内代码）', () => {
    const s = '```a`b\nc'
    expect(hardLineBreaks(s)).toBe(legacy(s))
  })
})
