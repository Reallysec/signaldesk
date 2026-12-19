// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * `server/routes/open.ts` 的认证姿态必须是「默认拒绝，显式豁免」。
 *
 * why 用静态用例钉：这个文件放在公网上，里面既有 API Key 认证的集成端点，
 * 也有一条有意无认证的满意度评价端点。把认证改成按路径挂（`use('/tickets', …)`）
 * 时，**今天的行为完全正确**——两条 /tickets 端点照样受保护。问题在以后：
 * 谁加一条 `openRoutes.post('/alerts', …)`，它就是静默无认证的，
 * 而 review 时看不出异常，新增路由本身长得很正常。
 *
 * 所以这里钉两件事：`use('*')` 还在（新路由默认要 API Key），
 * 以及豁免名单还是那一条。名单要加东西是可以的 —— 但必须同时改这个用例，
 * 那正是让它成为一个 review 动作的意义。
 */

const RAW = readFileSync(resolve(__dirname, '../../server/routes/open.ts'), 'utf8')

/**
 * 扫描前先剥注释。
 * why：上面那段说明里就举了 `openRoutes.post('/alerts', ...)` 当反例，
 * 不剥的话用例会把自己的举例当成一条真路由报出来。
 */
const SRC = RAW.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')

describe('open.ts 认证姿态', () => {
  it('认证中间件挂在 * 上，不是按路径挂', () => {
    expect(SRC).toMatch(/openRoutes\.use\(\s*'\*'/)

    // 按路径挂 apiKeyAuth 就是把姿态翻成 fail-open
    const perPath = [...SRC.matchAll(/openRoutes\.use\(\s*'([^*][^']*)'\s*,\s*apiKeyAuth/g)].map(
      (m) => m[1]
    )
    expect(perPath, '认证不要按路径挂，改用 PUBLIC_PREFIXES 豁免').toEqual([])
  })

  it('公开豁免名单就是满意度评价这一条', () => {
    const block = SRC.match(/const PUBLIC_PREFIXES[^=]*=\s*\[([^\]]*)\]/)
    expect(block, '找不到 PUBLIC_PREFIXES').not.toBeNull()

    const prefixes = [...block![1].matchAll(/'([^']+)'/g)].map((m) => m[1])
    expect(prefixes).toEqual(['/survey'])
  })

  it('每条路由要么在豁免名单里，要么受 * 中间件保护', () => {
    const paths = [...SRC.matchAll(/openRoutes\.(?:get|post|patch|put|delete)\(\s*'([^']+)'/g)].map(
      (m) => m[1]
    )
    expect(paths.length).toBeGreaterThan(0)

    // 目前的九条：七条集成端点（建单、增量拉取、查单、写评论、改状态、拉追问、追问报失败）+ 两条评价端点
    expect(paths.sort()).toEqual([
      '/followups',
      '/followups/:id/fail',
      '/survey/:token',
      '/survey/:token',
      '/tickets',
      '/tickets',
      '/tickets/:id',
      '/tickets/:idOrNumber/comments',
      '/tickets/:idOrNumber/status',
    ])
  })
})
