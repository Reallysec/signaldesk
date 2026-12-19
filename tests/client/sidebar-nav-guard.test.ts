// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { NAV_MAIN, filterNav } from '@/features/app-shell/components/data'

/**
 * 回归护栏：报单人（CUSTOMER_USER）的侧栏是 fail-closed 白名单。
 *
 * 这条曾经是一次全面越权 —— 内部十来个入口只靠各自的 roles 字段挡，
 * 漏配一个报单人就能点进去。后端对这个角色是白名单式拒绝
 * （server/middleware/reporter-guard.ts），前端必须同源。
 *
 * app-shell 的过滤是纯函数 filterNav，侧栏 NavMain 与全局搜索的页面组都走它。
 * 这份用例钉住：新增导航项默认对报单人不可见。
 */
const paths = (role: string) => filterNav(NAV_MAIN, role).map((i) => i.to)

describe('侧栏导航角色门禁', () => {
  it('报单人只看得到服务门户', () => {
    expect(paths('CUSTOMER_USER')).toEqual(['/portal'])
  })

  it('新增的内部入口默认对报单人不可见', () => {
    const withNewEntry = [...NAV_MAIN, { id: 'siem', label: 'siem', to: '/siem', icon: null }]
    expect(filterNav(withNewEntry, 'CUSTOMER_USER').map((i) => i.to)).not.toContain('/siem')
  })

  it('分析师看不到仅限管理角色的入口，管理员看得到', () => {
    const analyst = paths('L1_ANALYST')
    expect(analyst).toContain('/tickets')
    expect(analyst).not.toContain('/reports')
    expect(analyst).not.toContain('/automation')
    expect(analyst).not.toContain('/integrations')

    const admin = paths('OPS_ADMIN')
    expect(admin).toContain('/reports')
    expect(admin).toContain('/automation')
    expect(admin).toContain('/integrations')
  })
})
