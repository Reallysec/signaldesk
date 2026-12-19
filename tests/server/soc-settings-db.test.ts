// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'

/**
 * updateAiSocSettings 的真库测试：读改写整段 Tenant.settings，并发保存不能互相覆盖。
 * 设置页上「模式 / 脱敏」（核心）与「自动处置」（企业版）是两个保存按钮，Telegram 暂停也走同一个函数。
 *
 * 需要可达的 Postgres（TEST_DATABASE_URL 或 DATABASE_URL），否则跳过，同 api-key.test.ts。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)
// prisma 单例构造时读连接串，必须在导入前落定
if (hasDb) process.env.DATABASE_URL = DB_URL

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let settings: typeof import('../../server/services/soc/settings')
let tenantId = ''
const SUFFIX = Date.now().toString(36)

beforeAll(async () => {
  if (!hasDb) return
  ;({ prisma } = await import('../../server/lib/prisma'))
  settings = await import('../../server/services/soc/settings')
  tenantId = (
    await prisma.tenant.create({ data: { name: 'soc-set ' + SUFFIX, settings: { keep: 1 } }, select: { id: true } })
  ).id
})

afterAll(async () => {
  if (!hasDb) return
  await prisma.tenant.deleteMany({ where: { id: tenantId } }).catch(() => {})
})

describe.skipIf(!hasDb)('updateAiSocSettings（真库）', () => {
  it('不同字段的并发保存都落库，租户其他设置不丢', async () => {
    await Promise.all([
      settings.updateAiSocSettings(tenantId, { mode: 'LIVE' }),
      settings.updateAiSocSettings(tenantId, { masking: { mode: 'strict' } }),
      settings.updateAiSocSettings(tenantId, { paused: true }),
      settings.updateAiSocSettings(tenantId, { allowlist: { ips: ['10.0.0.1'] } }),
      settings.updateAiSocSettings(tenantId, { limits: { maxAutoActionsPerHour: 3 } }),
    ])
    const s = await settings.getAiSocSettings(tenantId)
    expect(s.mode).toBe('LIVE')
    expect(s.masking.mode).toBe('strict')
    expect(s.paused).toBe(true)
    expect(s.allowlist.ips).toEqual(['10.0.0.1'])
    expect(s.limits.maxAutoActionsPerHour).toBe(3)
    const row = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } })
    expect(row.settings.keep).toBe(1)
  })

  it('改前值在锁内读：并发保存时每次的 before → after 只差自己改的那一项', async () => {
    await settings.updateAiSocSettings(tenantId, { mode: 'SHADOW', masking: { mode: 'pii' }, paused: false })
    const results = await Promise.all([
      settings.updateAiSocSettingsWithBefore(tenantId, { mode: 'LIVE' }),
      settings.updateAiSocSettingsWithBefore(tenantId, { masking: { mode: 'off' } }),
      settings.updateAiSocSettingsWithBefore(tenantId, { paused: true }),
    ])
    const changed = results.map(({ before, after }) =>
      (['mode', 'masking', 'paused'] as const).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    )
    expect(changed).toEqual([['mode'], ['masking'], ['paused']])
  })
})
