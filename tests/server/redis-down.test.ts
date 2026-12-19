// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Redis 断开时请求不能挂住。
 * why：ioredis 断连期间命令进离线队列、既不成功也不失败，await 它的请求会一直等到 Redis 恢复。
 * 这里的 redis 命令全部返回永不结束的 promise，谁还在等它用例就超时。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ status: 'connecting', add: vi.fn() }))
const never = () => new Promise<never>(() => {})

vi.mock('../../server/lib/redis', () => ({
  getRedisConnection: () => ({
    get status() {
      return h.status
    },
    set: never,
    get: never,
    incr: never,
    multi: never,
    eval: never,
  }),
}))
vi.mock('bullmq', () => ({
  Queue: class {
    constructor(
      public name: string,
      public opts: unknown
    ) {}
    add(...args: unknown[]) {
      return h.add(...args)
    }
  },
}))

import { checkAccountLocked, recordFailedAttempt } from '../../server/middleware/rate-limit'
import { consumeTotpCode } from '../../server/lib/totp'
import { JobQueue } from '../../server/lib/job-queue'

describe.each(['connecting', 'reconnecting', 'close'])('Redis 状态 %s', (status) => {
  beforeEach(() => {
    h.status = status
    h.add.mockReset()
  })

  it('登录失败计数走内存', async () => {
    const email = `${status}@example.com`
    for (let i = 0; i < 5; i++) await recordFailedAttempt(email)
    expect(await checkAccountLocked(email)).toBe(true)
  })

  it('TOTP 防重放走内存', async () => {
    expect(await consumeTotpCode(`u-${status}`, '123456')).toBe(true)
    expect(await consumeTotpCode(`u-${status}`, '123456')).toBe(false)
  })

  it('入队不等 Redis 恢复，任务仍交给离线队列', async () => {
    h.add.mockImplementation(never)
    await new JobQueue('q', { connection: { status } as never }).add('job', { a: 1 })
    expect(h.add).toHaveBeenCalledWith('job', { a: 1 })
  })
})

it('Redis 正常时入队照常等结果，失败照常抛出', async () => {
  const q = new JobQueue('q', { connection: { status: 'ready' } as never })
  h.add.mockResolvedValueOnce({ id: '1' })
  expect(await q.add('job', {})).toEqual({ id: '1' })
  h.add.mockRejectedValueOnce(new Error('boom'))
  await expect(q.add('job', {})).rejects.toThrow('boom')
})
