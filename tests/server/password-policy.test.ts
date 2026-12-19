// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { validatePassword } from '../../server/lib/password-policy'

describe('validatePassword', () => {
  it('rejects passwords shorter than 8 characters', () => {
    const result = validatePassword('Ab1!xy')
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('密码长度至少 8 个字符')
  })

  it('rejects passwords without uppercase letters', () => {
    const result = validatePassword('abcdefg1!')
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('需要至少 1 个大写字母')
  })

  it('rejects passwords without lowercase letters', () => {
    const result = validatePassword('ABCDEFG1!')
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('需要至少 1 个小写字母')
  })

  it('rejects passwords without digits', () => {
    const result = validatePassword('Abcdefgh!')
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('需要至少 1 个数字')
  })

  it('rejects passwords without special characters', () => {
    const result = validatePassword('Abcdefg1')
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('需要至少 1 个特殊字符')
  })

  it('returns all error messages at once for a completely weak password', () => {
    const result = validatePassword('abc')
    expect(result.valid).toBe(false)
    // too short, no uppercase, no digit, no special char
    expect(result.errors.length).toBeGreaterThanOrEqual(3)
    expect(result.errors).toContain('密码长度至少 8 个字符')
    expect(result.errors).toContain('需要至少 1 个大写字母')
    expect(result.errors).toContain('需要至少 1 个数字')
    expect(result.errors).toContain('需要至少 1 个特殊字符')
  })

  it('accepts a strong password that meets all rules', () => {
    const result = validatePassword('MyP@ssw0rd!')
    expect(result.valid).toBe(true)
    expect(result.errors).toHaveLength(0)
  })

  it('accepts another strong password', () => {
    const result = validatePassword('Str0ng!Pass')
    expect(result.valid).toBe(true)
    expect(result.errors).toHaveLength(0)
  })
})
