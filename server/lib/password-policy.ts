// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { z } from 'zod'

interface ValidationResult {
  valid: boolean
  errors: string[]
}

const RULES: Array<{ test: (pw: string) => boolean; message: string }> = [
  { test: (pw) => pw.length >= 8, message: '密码长度至少 8 个字符' },
  { test: (pw) => /[A-Z]/.test(pw), message: '需要至少 1 个大写字母' },
  { test: (pw) => /[a-z]/.test(pw), message: '需要至少 1 个小写字母' },
  { test: (pw) => /\d/.test(pw), message: '需要至少 1 个数字' },
  {
    // 字符类里 [ 和 / 不需要转义（] 和 \ 需要，- 放在非首尾位置也需要）
    test: (pw) => /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(pw),
    message: '需要至少 1 个特殊字符',
  },
]

/**
 * 验证密码强度，返回所有不满足的规则
 */
export function validatePassword(password: string): ValidationResult {
  const errors: string[] = []

  for (const rule of RULES) {
    if (!rule.test(password)) {
      errors.push(rule.message)
    }
  }

  return { valid: errors.length === 0, errors }
}

/**
 * Zod schema：带密码强度校验的字符串
 */
export const passwordSchema = z.string().superRefine((val, ctx) => {
  const { errors } = validatePassword(val)
  for (const message of errors) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message,
    })
  }
})
