// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi } from 'vitest'

/**
 * 回归护栏：triggerNotification 永不 reject。
 *
 * 9 个调用点原本各自挂一句 .catch()，其中两处写成 .catch(() => {})，批量操作的
 * 通知失败连日志都没有。规则收进 triggerNotification 内部后，调用点不再写 catch
 * —— 那就必须钉住「内部异常一律吞掉并记日志」，否则任何一次通道查询失败都会变成
 * 未捕获的 Promise rejection，把「通知没发出去」升级成「建单接口 500」。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const BOOM = new Error('数据库连不上')

vi.mock('../../server/lib/prisma', () => ({
  prisma: {
    notificationChannel: { findMany: vi.fn(async () => { throw BOOM }) },
  },
}))
vi.mock('../../server/lib/queue', () => ({ notificationQueue: { add: vi.fn(async () => {}) } }))

const errorLog = vi.fn()
vi.mock('../../server/lib/logger', () => ({
  logger: { error: errorLog, info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

const { triggerNotification } = await import('../../server/services/notification')

const ticket = {
  id: 't1',
  tenantId: 'tenant-1',
  ticketNumber: 'INC-000001',
  title: '测试工单',
  priority: 'P1',
  status: 'NEW',
}

describe('triggerNotification 是 fire-and-forget', () => {
  it('内部抛错不 reject，且落日志', async () => {
    await expect(triggerNotification('TICKET_CREATED', ticket)).resolves.toBeUndefined()
    expect(errorLog).toHaveBeenCalled()
    expect(errorLog.mock.calls.at(-1)?.[1]).toContain('TICKET_CREATED')
  })
})
