// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi } from 'vitest'

/**
 * 版本推断（2026-10-01 起两档）：无任何付费键是社区版；有任一付费键就是企业版，
 * 包括只带原专业版 7 项之一的老证，不会再出现「专业版」。
 *
 * LICENSE_DEV_FEATURES 在 license.ts 导入时读一次，每个用例重新导入模块。
 */

vi.mock('../../server/lib/prisma', () => ({ prisma: {} }))

async function editionWith(devFeatures: string): Promise<string> {
  vi.resetModules()
  process.env.LICENSE_DEV_FEATURES = devFeatures
  const { getEdition } = await import('../../server/services/license')
  return getEdition()
}

describe('版本推断', () => {
  it('无许可、无付费键 → 社区版', async () => {
    expect(await editionWith('')).toBe('COMMUNITY')
  })

  it('只有原专业版的一项（ai_triage）→ 企业版', async () => {
    expect(await editionWith('ai_triage')).toBe('ENTERPRISE')
  })

  it('有 sso → 企业版', async () => {
    expect(await editionWith('sso')).toBe('ENTERPRISE')
  })
})
