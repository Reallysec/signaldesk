// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { localAccountBlocked, switchedTenantUsable, tenantUsable } from '../../server/middleware/auth'

/**
 * OPS_ADMIN 切换租户后，JWT 里的作用域可以不是归属租户。
 * 切换当时要求目标是 ACTIVE；之后停用或软删必须在每个请求上再判一次。
 */
describe('作用域租户是否还能用', () => {
  it('没切换时沿用归属租户的判定，不再看一份空记录', () => {
    expect(switchedTenantUsable('home', 'home', null)).toBe(true)
  })

  it('切过去的租户被停用、软删或不存在时，会话不再可用', () => {
    expect(switchedTenantUsable('other', 'home', { status: 'SUSPENDED', isDeleted: false })).toBe(false)
    expect(switchedTenantUsable('other', 'home', { status: 'ACTIVE', isDeleted: true })).toBe(false)
    expect(switchedTenantUsable('other', 'home', null)).toBe(false)
  })

  it('切过去的租户仍在用时放行', () => {
    expect(switchedTenantUsable('other', 'home', { status: 'ACTIVE', isDeleted: false })).toBe(true)
    expect(tenantUsable({ status: 'ACTIVE', isDeleted: false })).toBe(true)
    expect(tenantUsable({ status: 'SUSPENDED', isDeleted: false })).toBe(false)
  })
})

describe('本地登录拒绝停用账号', () => {
  const active = { isActive: true, status: 'ACTIVE' }

  it('INACTIVE 即使 isActive 仍为 true 也不能登录', () => {
    expect(localAccountBlocked({ isActive: true, status: 'INACTIVE' })).toBe(true)
    expect(localAccountBlocked({ isActive: true, status: 'SUSPENDED' })).toBe(true)
    expect(localAccountBlocked({ isActive: false, status: 'ACTIVE' })).toBe(true)
  })

  it('在职和休假可以登录', () => {
    expect(localAccountBlocked(active)).toBe(false)
    expect(localAccountBlocked({ isActive: true, status: 'ON_LEAVE' })).toBe(false)
  })
})
