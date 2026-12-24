// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 公开演示模式（DEMO_MODE=true，默认关）。
 * 所有访客共用同一个账号，所以只放行工单处置类操作，见 middleware/demo-guard.ts。
 */
export const isDemoMode = (): boolean => process.env.DEMO_MODE === 'true'

/** 登录页预填的公开账号。会下发给未登录访客，只在演示模式下返回；两项缺一就不预填。 */
export function demoLogin(): { email: string; password: string } | null {
  if (!isDemoMode()) return null
  const email = process.env.DEMO_LOGIN_EMAIL
  const password = process.env.DEMO_LOGIN_PASSWORD
  return email && password ? { email, password } : null
}
