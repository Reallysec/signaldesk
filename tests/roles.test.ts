// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { isManager } from '@/lib/roles'

describe('isManager', () => {
  it('管理员角色返回 true', () => {
    expect(isManager('SOC_MANAGER')).toBe(true)
    expect(isManager('OPS_ADMIN')).toBe(true)
  })

  it('低权/其他角色返回 false', () => {
    expect(isManager('L1_ANALYST')).toBe(false)
    expect(isManager('CUSTOMER_USER')).toBe(false)
  })

  it('空值(未加载/无角色)返回 false', () => {
    expect(isManager(undefined)).toBe(false)
    expect(isManager(null)).toBe(false)
    expect(isManager('')).toBe(false)
  })
})
