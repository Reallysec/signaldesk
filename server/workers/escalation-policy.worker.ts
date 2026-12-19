// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Worker } from 'bullmq'
import { trackWorker } from '../lib/shutdown'
import { logger } from '../lib/logger'
import { getRedisConnection } from '../lib/redis'
import { escalationCheckQueue } from '../lib/queue'
import { runEscalationPolicies } from '../services/escalation-runner'

/**
 * 升级策略巡检（SlaRule.escalations 新格式），做法照 workers/sla.worker.ts 的 sla-check：
 * BullMQ job scheduler 每 60s 投一个任务，固定 scheduler id，多实例共用一份排期，
 * 每个 tick 只会被一个 worker 取走；concurrency 1 让同一实例内也不重叠。
 * 即使两轮意外重叠（任务超时被重投等），TicketEscalation 唯一键保证同一级只落一次。
 */

const connection = getRedisConnection()

/**
 * 巡检首次启用的时刻。第一次跑巡检时写入（NX，多实例只有一个写得进）。
 * why：巡检启用之前就已满足条件的存量单，不该在启用后第一分钟一起开火。
 * 键名沿用旧名：企业版时期写入的值继续有效，升级后不会重新起算。
 * Redis 被清空的后果只是从清空后那一刻重新起算 —— 方向是少触发，不会多触发。
 */
const ARMED_KEY = 'escalation-policy:armed-at'

async function armedAt(now: Date): Promise<Date | null> {
  try {
    const redis = getRedisConnection()
    await redis.set(ARMED_KEY, now.toISOString(), 'NX')
    const v = await redis.get(ARMED_KEY)
    return v ? new Date(v) : null
  } catch (err) {
    logger.warn({ err: (err as Error).message }, '[EscalationPolicy] 读取巡检启用时刻失败，按级别生效时刻判定')
    return null
  }
}

const worker = trackWorker(new Worker(
  'escalation-check',
  async () => {
    const now = new Date()
    const r = await runEscalationPolicies(now, { armedAt: await armedAt(now) })
    if (r.fired || r.failed) {
      logger.info(`[EscalationPolicy] 巡检完成: 检查 ${r.checked} 张，触发 ${r.fired} 级，失败 ${r.failed}`)
    }
    return r
  },
  { connection, concurrency: 1 }
))

worker.on('failed', (_job, err) => {
  logger.error({ err: err.message }, '[EscalationPolicy] 巡检任务失败')
})

export async function startEscalationPolicyWorker() {
  await escalationCheckQueue.upsertJobScheduler(
    'escalation-periodic-check',
    { every: 60_000 },
    { name: 'escalation-periodic-check' }
  )
  logger.info('[EscalationPolicy] Worker 已启动，巡检间隔: 60s')
}
