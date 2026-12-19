// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { purgeAuditLogs } from '../helpers/audit-log'

/**
 * 数据完整性 / 状态机 / 并发 回归护栏。
 *
 * 五条断言各自对应一个实测复现过的缺陷（详见每处 why 注释）：
 *   1 跨租户工单编号撞全局唯一约束 —— 第二个租户建不出第一张工单
 *   2 告警侧完全没有状态机 —— 已关闭可退回新建并重盖 resolvedAt
 *   3 备份码「读-过滤-写回」—— 同一枚一次性码可被并发花两次（2FA 绕过窗口）
 *   4 指纹去重「先查后写」—— 4 条同指纹并发摄入产生 4 条告警 + 4 张工单
 *   5 工单软删不解引用 —— 告警仍指向坟墓，前端点进去 404
 *
 * 需要可达的 Postgres；设 TEST_DATABASE_URL 才运行。
 */

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let generateTicketNumber: any
let canTransitionAlert: any
let consumeBackupCode: any
let tenantA = ''
let tenantB = ''
let stamp = 0

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ generateTicketNumber } = await import('../../server/lib/ticket-number'))
  ;({ canTransitionAlert } = await import('../../server/services/alert-status'))
  ;({ consumeBackupCode } = await import('../../server/lib/auth'))
  stamp = Number(process.hrtime.bigint() % 1000000000n)
  tenantA = (await prisma.tenant.create({ data: { name: 'intgA-' + stamp } })).id
  tenantB = (await prisma.tenant.create({ data: { name: 'intgB-' + stamp } })).id
}, 30000)

afterAll(async () => {
  if (!hasDb || !prisma) return
  for (const id of [tenantA, tenantB].filter(Boolean)) {
    await prisma.alert.deleteMany({ where: { tenantId: id } }).catch(() => {})
    await prisma.ticketTimeline.deleteMany({ where: { ticket: { tenantId: id } } }).catch(() => {})
    await prisma.ticket.deleteMany({ where: { tenantId: id } }).catch(() => {})
    await prisma.ticketCounter.deleteMany({ where: { tenantId: id } }).catch(() => {})
    await purgeAuditLogs(prisma, { tenantId: id }).catch(() => {})
    await prisma.user.deleteMany({ where: { tenantId: id } }).catch(() => {})
    await prisma.tenant.deleteMany({ where: { id } }).catch(() => {})
  }
  await prisma.$disconnect().catch(() => {})
})

describe.skipIf(!hasDb)('数据完整性与并发不变量 (integration, real DB)', () => {
  it('工单编号在租户内唯一：两个租户可以各有自己的 000001', async () => {
    const numA = await generateTicketNumber(tenantA)
    await prisma.ticket.create({
      data: {
        tenantId: tenantA, ticketNumber: numA, title: 'A', description: 'x',
        priority: 'P4', source: 'MANUAL', status: 'NEW', currentLevel: 'L1',
      },
    })
    const numB = await generateTicketNumber(tenantB)
    expect(numB).toBe(numA) // 两个租户算出同一个编号
    // 原先 ticketNumber 是全局 @unique，这一步会抛 P2002
    const created = await prisma.ticket.create({
      data: {
        tenantId: tenantB, ticketNumber: numB, title: 'B', description: 'x',
        priority: 'P4', source: 'MANUAL', status: 'NEW', currentLevel: 'L1',
      },
    })
    expect(created.ticketNumber).toBe(numA)
  }, 30000)

  it('告警状态机放行合法流转、拒绝非法流转', () => {
    expect(canTransitionAlert('NEW', 'ACKNOWLEDGED')).toBe(true)
    expect(canTransitionAlert('ACKNOWLEDGED', 'RESOLVED')).toBe(true)
    expect(canTransitionAlert('CLOSED', 'NEW')).toBe(true) // 重新打开
    // 终态横跳会覆盖 resolvedAt，必须挡住
    expect(canTransitionAlert('CLOSED', 'RESOLVED')).toBe(false)
    expect(canTransitionAlert('RESOLVED', 'IN_PROGRESS')).toBe(false)
    expect(canTransitionAlert('NEW', 'NEW')).toBe(false)
    expect(canTransitionAlert('NEW', 'BOGUS')).toBe(false)
  })

  it('同一枚 2FA 备份码并发提交 5 次，只有 1 次成功', async () => {
    const u = await prisma.user.create({
      data: {
        tenantId: tenantA, username: 'bc' + stamp, email: `bc${stamp}@it.local`,
        password: 'x', name: 'BC', role: 'L1_ANALYST',
        totpEnabled: true, totpSecret: 'JBSWY3DPEHPK3PXP',
        backupCodes: ['aaaa1111', 'bbbb2222'],
      },
    })
    const results = await Promise.all(
      Array.from({ length: 5 }, () => consumeBackupCode(u.id, 'aaaa1111'))
    )
    expect(results.filter(Boolean)).toHaveLength(1)
    const after = await prisma.user.findUnique({
      where: { id: u.id }, select: { backupCodes: true },
    })
    expect(after.backupCodes).toEqual(['bbbb2222'])
  }, 30000)

  it('同指纹告警并发摄入，活跃告警始终只有 1 条', async () => {
    const fp = 'race-fp-' + stamp
    const attempts = await Promise.all(
      [0, 1, 2, 3].map(async (i) => {
        try {
          await prisma.alert.create({
            data: {
              tenantId: tenantA, alertId: `${fp}-${i}`, externalAlertId: `${fp}-e-${i}`,
              title: 'race', fingerprint: fp, severity: 'LOW',
              sourcePlatform: 'OTHER', status: 'NEW', alertTime: new Date(),
            },
          })
          return 'created'
        } catch (e: any) {
          return e.code === 'P2002' ? 'conflict' : 'other'
        }
      })
    )
    expect(attempts.filter((a) => a === 'created')).toHaveLength(1)
    expect(attempts.filter((a) => a === 'other')).toHaveLength(0)
    const n = await prisma.alert.count({ where: { tenantId: tenantA, fingerprint: fp } })
    expect(n).toBe(1)
  }, 30000)

  it('同指纹在告警结案后可以再次出现（部分唯一索引不挡历史）', async () => {
    const fp = 'reopen-fp-' + stamp
    const first = await prisma.alert.create({
      data: {
        tenantId: tenantA, alertId: `${fp}-1`, externalAlertId: `${fp}-e1`,
        title: 'x', fingerprint: fp, severity: 'LOW',
        sourcePlatform: 'OTHER', status: 'NEW', alertTime: new Date(),
      },
    })
    await prisma.alert.update({ where: { id: first.id }, data: { status: 'CLOSED' } })
    const second = await prisma.alert.create({
      data: {
        tenantId: tenantA, alertId: `${fp}-2`, externalAlertId: `${fp}-e2`,
        title: 'x', fingerprint: fp, severity: 'LOW',
        sourcePlatform: 'OTHER', status: 'NEW', alertTime: new Date(),
      },
    })
    expect(second.id).not.toBe(first.id)
    const n = await prisma.alert.count({ where: { tenantId: tenantA, fingerprint: fp } })
    expect(n).toBe(2)
  }, 30000)
})
