// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { getRedisConnection } from '../lib/redis'
import { logger } from '../lib/logger'
import { FEATURES, hasFeature } from './license'

/**
 * 实例心跳：每个 App 进程定期在 Redis 里续一个带 TTL 的键，数一数现在有几个实例在跑。
 *
 * why：跨实例实时推送是企业版高可用（high_availability），开源版事件总线只在进程内
 * 分发（lib/event-bus.ts）。社区版多开副本时功能看着都在，只是实时面板对一部分用户
 * 不刷新——没人能从现象猜到原因。这里发现第二个实例就打警告，许可证页也据此提示。
 * 只提示、不拦：BullMQ 队列、Redis 锁、限流在多实例下照样正确，拦了反而误伤滚动升级
 * （新旧实例会短暂并存）。
 */

const PREFIX = 'signaldesk:instance:'
const INTERVAL_MS = 30_000
// 三个周期没续上就算下线：容得下一次 Redis 抖动，进程被杀后一分半内从计数里消失
const TTL_SECONDS = 90

const instanceId = randomUUID()
let timer: ReturnType<typeof setInterval> | null = null
let lastCount = 1
let warnedAt = 0
let lastWarnedCount = 0

async function countInstances(): Promise<number> {
  const redis = getRedisConnection()
  let cursor = '0'
  let count = 0
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', `${PREFIX}*`, 'COUNT', 100)
    cursor = next
    count += keys.length
  } while (cursor !== '0')
  return count
}

async function tick() {
  try {
    const info = JSON.stringify({ host: hostname(), pid: process.pid, at: new Date().toISOString() })
    await getRedisConnection().set(`${PREFIX}${instanceId}`, info, 'EX', TTL_SECONDS)
    lastCount = Math.max(1, await countInstances())
  } catch (err) {
    // 心跳只服务提示，Redis 不可用时别的地方会报，这里降到 debug 免得刷屏
    logger.debug({ err: err instanceof Error ? err.message : String(err) }, '[Instances] 心跳失败')
    return
  }
  // 每小时最多提醒一次，实例数变化（多开了一个）时立刻再提醒
  const status = getInstanceStatus()
  if (!status.needsLicense) return
  const now = Date.now()
  if (now - warnedAt < 60 * 60 * 1000 && status.count === lastWarnedCount) return
  warnedAt = now
  lastWarnedCount = status.count
  logger.warn(
    `[Instances] 检测到 ${status.count} 个 App 实例共用同一个 Redis。跨实例实时推送属于企业版（high_availability），` +
      '当前每个实例只推送本实例产生的事件，部分用户的看板不会实时刷新。请缩回单实例，或导入带该特征的许可证。'
  )
}

export function startInstanceHeartbeat() {
  if (timer) return
  void tick()
  timer = setInterval(() => void tick(), INTERVAL_MS)
  timer.unref?.()
}

/** 停机时调用：停定时器并删掉自己的键，滚动升级时计数能马上降回来 */
export function stopInstanceHeartbeat() {
  if (!timer) return
  clearInterval(timer)
  timer = null
  getRedisConnection()
    .del(`${PREFIX}${instanceId}`)
    .catch(() => {})
}

export interface InstanceStatus {
  /** 最近一次心跳看到的实例数（含自己） */
  count: number
  /** 多实例但许可证不含 high_availability */
  needsLicense: boolean
}

export function getInstanceStatus(): InstanceStatus {
  return { count: lastCount, needsLicense: lastCount > 1 && !hasFeature(FEATURES.HIGH_AVAILABILITY) }
}
