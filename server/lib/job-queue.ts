// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Queue, type Job } from 'bullmq'
import { logger } from './logger'

/**
 * 断连时不挂住调用方的队列。
 *
 * why：共享连接开着 ioredis 离线队列且不限重试（BullMQ 要求 maxRetriesPerRequest: null），
 * Redis 断开时 add() 既不成功也不报错，建单、评论接口会一直等到 Redis 恢复。
 * 断连时命令仍然进离线队列、重连后补投，只是不再等它；此时返回 undefined，
 * 需要读返回 job 的地方请用普通 Queue。
 */
export class JobQueue extends Queue {
  override async add(...args: Parameters<Queue['add']>): Promise<Job> {
    const pending = super.add(...args)
    const status = (this.opts?.connection as { status?: unknown } | undefined)?.status
    if (typeof status !== 'string' || status === 'ready') return pending
    logger.warn({ queue: this.name, job: args[0] }, '[Queue] Redis 未连接，任务待重连后补投')
    pending.catch((err: Error) => logger.error({ queue: this.name, err: err.message }, '[Queue] 补投失败'))
    return undefined as unknown as Job
  }
}
