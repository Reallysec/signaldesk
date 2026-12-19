// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, sep } from 'node:path'

/**
 * 静态守卫：工单/实体编号只能由 server/lib/ticket-number.ts 生成。
 *
 * 起因是一次真实的回归：routes/open.ts（API Key 建单入口，SIEM 告警风暴走的就是
 * 这条路）自己抄了一份编号生成器，而且抄的是**被修掉的那个旧版本**：
 *  - INSERT 漏了 updatedAt，每次都撞 NOT NULL(23502)，计数器行永远写不进去；
 *  - 失败被 .catch() 静默降级成 count(ticket)+1，既不原子也不正确（软删仍计入）；
 *  - 没有「从历史最大序号接续」的回填，与既有编号直接撞唯一约束。
 * 并发下的表现就是大面积 500 丢单。lib 里那份把这三点全修了，open.ts 一直没跟上。
 *
 * 编号唯一性本身由 ticket-concurrency.test.ts 在真库上验证；这条用例只负责钉住
 * 「不许再出现第二份实现」—— 新抄一份比改坏现有的更难被发现。
 */

const SERVER_ROOT = join(import.meta.dirname, '..', '..', 'server')
const SOURCE_OF_TRUTH = join('lib', 'ticket-number.ts')

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) return walk(p)
    return entry.name.endsWith('.ts') ? [p] : []
  })
}

/** 除唯一真源之外的所有服务端文件 */
function otherServerFiles(): string[] {
  return walk(SERVER_ROOT).filter((f) => !f.endsWith(sep + SOURCE_OF_TRUTH))
}

const DEFINES_GENERATOR =
  /(?:export\s+)?(?:async\s+)?function\s+generate(?:Ticket|Entity)Number\b/

describe('编号生成只有一份实现', () => {
  it('没有第二个文件定义 generateTicketNumber / generateEntityNumber', () => {
    const offenders = otherServerFiles().filter((f) =>
      DEFINES_GENERATOR.test(readFileSync(f, 'utf8'))
    )
    expect(offenders).toEqual([])
  })

  it('没有文件绕过它直接往 TicketCounter 里 INSERT', () => {
    const offenders = otherServerFiles().filter((f) =>
      /INSERT\s+INTO\s+"TicketCounter"/i.test(readFileSync(f, 'utf8'))
    )
    expect(offenders).toEqual([])
  })
})
