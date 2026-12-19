// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 入站长轮询（getUpdates）。
 *
 * why 长轮询不用 webhook：SignalDesk 部署在机房内网，长轮询只需出站访问 api.telegram.org，
 * 不用向公网暴露入口。
 *
 * 约束：
 *   - 同一个 bot token 同一时刻只能有一个 getUpdates（Telegram 对并发轮询回 409），
 *     多实例部署靠 Redis 锁（带 TTL + 续期）保证只有一个实例在轮询；持锁实例挂了，
 *     锁到期后别的实例接手
 *   - offset 存 Redis：换实例接手时从上次处理到的位置继续，不重放也不丢
 *   - 每个不同的 token 一条循环；多个租户共用一个 bot 时共用一条，按 chat_id 分派
 */
import { hostname } from 'node:os'
import { randomBytes } from 'node:crypto'
import type { Worker } from 'bullmq'
import { getRedisConnection } from '../../../lib/redis'
import { logger } from '../../../lib/logger'
import { workers } from '../../../lib/shutdown'
import { errMsg, tgCall, tokenFingerprint, type TgUpdate } from './api'
import { listAllTelegramChannels, type TelegramChannel } from './channels'
import { handleUpdate, type InboundContext } from './inbound'

export const LOCK_TTL_MS = 60_000
const RENEW_EVERY_MS = 20_000
/** 抢不到锁时多久再试一次：持锁实例挂掉后最多 TTL + 这么久有人接手 */
const LOCK_RETRY_MS = 15_000
const POLL_TIMEOUT_SEC = 25
const ERROR_BACKOFF_MS = 5_000
/** token 失效（401）或被别处 webhook 占用（409）时退得更久，别刷日志 */
const FATAL_BACKOFF_MS = 60_000
const REFRESH_EVERY_MS = 60_000

const INSTANCE_ID = `${hostname()}:${process.pid}:${randomBytes(4).toString('hex')}`

export const lockKey = (fp: string) => `soc:tg:poll-lock:${fp}`
export const offsetKey = (fp: string) => `soc:tg:offset:${fp}`

// 只有锁还是自己的才续期 / 删除：TTL 到期后锁可能已经被别的实例拿走
const RENEW_LUA = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`
const RELEASE_LUA = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`

export async function acquireLock(fp: string, owner = INSTANCE_ID): Promise<boolean> {
  const res = await getRedisConnection().set(lockKey(fp), owner, 'PX', LOCK_TTL_MS, 'NX')
  return res === 'OK'
}

export async function renewLock(fp: string, owner = INSTANCE_ID): Promise<boolean> {
  const res = await getRedisConnection().eval(RENEW_LUA, 1, lockKey(fp), owner, String(LOCK_TTL_MS))
  return Number(res) === 1
}

export async function releaseLock(fp: string, owner = INSTANCE_ID): Promise<void> {
  await getRedisConnection().eval(RELEASE_LUA, 1, lockKey(fp), owner)
}

export interface PollerState {
  fp: string
  token: string
  channels: TelegramChannel[]
  owner: string
  botUsername: string | null
  hasLock: boolean
  stopped: boolean
  /** 停机时打断正在挂着的 getUpdates 与等待 */
  abort: AbortController
  renewTimer?: NodeJS.Timeout
  loop?: Promise<void>
}

export function newPollerState(token: string, channels: TelegramChannel[], owner = INSTANCE_ID): PollerState {
  return {
    fp: tokenFingerprint(token),
    token,
    channels,
    owner,
    botUsername: null,
    hasLock: false,
    stopped: false,
    abort: new AbortController(),
  }
}

/**
 * 跑一轮：没锁先抢锁，有锁就 getUpdates 并逐条处理。返回下一轮前要等的毫秒数。
 * 抽成单轮是为了能在不起真实循环的情况下测锁、offset 与退避。
 */
export async function pollOnce(state: PollerState): Promise<number> {
  if (!state.hasLock) {
    if (!(await acquireLock(state.fp, state.owner))) return LOCK_RETRY_MS
    state.hasLock = true
    startRenew(state)
    logger.info({ bot: state.fp }, '[Telegram] 已获得轮询锁')
  }

  if (!state.botUsername) {
    const me = await tgCall<{ username?: string }>(state.token, 'getMe', {}, { signal: state.abort.signal })
    if (me.ok) state.botUsername = me.result.username ?? null
  }

  const redis = getRedisConnection()
  const stored = await redis.get(offsetKey(state.fp))
  const offset = stored ? Number(stored) : undefined
  const res = await tgCall<TgUpdate[]>(
    state.token,
    'getUpdates',
    {
      ...(offset ? { offset } : {}),
      timeout: POLL_TIMEOUT_SEC,
      allowed_updates: ['message', 'callback_query'],
    },
    // 长轮询本身挂 25 秒，HTTP 超时要比它长；429 由这里的退避处理，不在 tgCall 里睡
    { signal: state.abort.signal, timeoutMs: (POLL_TIMEOUT_SEC + 10) * 1000, maxRetries: 0 }
  )
  if (!res.ok) {
    if (state.stopped) return 0
    if (res.status === 429) return Math.max(1, res.retryAfter ?? 1) * 1000
    if (res.status === 401 || res.status === 404 || res.status === 409) {
      // 401/404：token 被吊销；409：这个 bot 配了 webhook，或有本系统之外的程序在轮询
      logger.error({ bot: state.fp, status: res.status, desc: res.description }, '[Telegram] getUpdates 被拒')
      return FATAL_BACKOFF_MS
    }
    logger.warn({ bot: state.fp, status: res.status, desc: res.description }, '[Telegram] getUpdates 失败')
    return ERROR_BACKOFF_MS
  }

  const ctx: InboundContext = { token: state.token, botUsername: state.botUsername, channels: state.channels }
  for (const update of res.result) {
    if (state.stopped || !state.hasLock) break
    // 先推进 offset 再处理（至多一次）：审批回调重放一次就是重复审批，宁可丢一条也不重复执行；
    // 一条处理时抛错的坏消息也不会让轮询卡死在它上面
    await redis.set(offsetKey(state.fp), String(update.update_id + 1))
    await handleUpdate(ctx, update)
  }
  return 0
}

function startRenew(state: PollerState) {
  clearInterval(state.renewTimer)
  state.renewTimer = setInterval(() => {
    renewLock(state.fp, state.owner)
      .then((ok) => {
        if (ok) return
        // 锁丢了（Redis 抖动导致过期、被别的实例拿走）：停止处理，下一轮重新抢
        logger.warn({ bot: state.fp }, '[Telegram] 轮询锁已丢失')
        state.hasLock = false
        clearInterval(state.renewTimer)
      })
      .catch((err) => logger.warn({ err: errMsg(err), bot: state.fp }, '[Telegram] 续期轮询锁失败'))
  }, RENEW_EVERY_MS)
  state.renewTimer.unref?.()
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}

async function runLoop(state: PollerState): Promise<void> {
  while (!state.stopped) {
    let delay = ERROR_BACKOFF_MS
    try {
      delay = await pollOnce(state)
    } catch (err) {
      // Redis 断连之类：退避后重试，循环本身不能死
      logger.warn({ err: errMsg(err), bot: state.fp }, '[Telegram] 轮询出错')
    }
    await wait(delay, state.abort.signal)
  }
}

export async function stopPoller(state: PollerState): Promise<void> {
  state.stopped = true
  state.abort.abort()
  clearInterval(state.renewTimer)
  await state.loop?.catch(() => {})
  if (state.hasLock) {
    state.hasLock = false
    // 主动释放：别让接手的实例白等一个 TTL
    await releaseLock(state.fp, state.owner).catch(() => {})
  }
}

// ================================================================
// 管理器：按 token 起停循环
// ================================================================

const pollers = new Map<string, PollerState>()
let refreshTimer: NodeJS.Timeout | undefined
/** startTelegramPolling 跑过、还没 stopAllPollers：只有这时渠道变更才去刷新（没起轮询的进程不该被一次保存拉起轮询） */
let running = false
let registeredShutdown = false

/** 把渠道按 token 分组；渠道配置变了（新增 / 停用 / 换 token / 改角色）由定时刷新或 refreshPollersNow 收敛 */
export async function refreshPollers(): Promise<void> {
  const channels = await listAllTelegramChannels()
  const byToken = new Map<string, TelegramChannel[]>()
  for (const ch of channels) {
    const list = byToken.get(ch.token) ?? []
    list.push(ch)
    byToken.set(ch.token, list)
  }
  const wanted = new Set<string>()
  for (const [token, list] of byToken) {
    const fp = tokenFingerprint(token)
    wanted.add(fp)
    const existing = pollers.get(fp)
    if (existing) {
      existing.channels = list
      continue
    }
    const state = newPollerState(token, list)
    pollers.set(fp, state)
    state.loop = runLoop(state)
  }
  for (const [fp, state] of pollers) {
    if (wanted.has(fp)) continue
    pollers.delete(fp)
    await stopPoller(state)
  }
}

/**
 * 渠道配置保存后立即刷新（routes/configs.ts 在 TELEGRAM 渠道新建、更新、删除后调用）。
 * why：只靠 60 秒的定时刷新，渠道刚切成仅通知的那一分钟里告警群照样处理命令 —— 演练里一条 /bind 就这样
 * 把值班人员原来的绑定顶掉了。
 * 只刷本实例：多实例部署时，其他实例里的轮询仍按 REFRESH_EVERY_MS（60 秒）收敛。轮询锁同一时刻只在一个实例上，
 * 保存请求落到别的实例时，持锁实例最多还按旧配置处理 60 秒。
 * 本进程没起轮询时什么都不做；失败只记日志，不影响保存接口的返回。
 */
export async function refreshPollersNow(): Promise<void> {
  if (!running) return
  await refreshPollers().catch((err) => logger.warn({ err: errMsg(err) }, '[Telegram] 渠道变更后刷新轮询失败'))
}

/** 本实例里某个 bot 的轮询状态（测试与排查用） */
export function getPollerState(token: string): PollerState | undefined {
  return pollers.get(tokenFingerprint(token))
}

export async function stopAllPollers(): Promise<void> {
  running = false
  clearInterval(refreshTimer)
  refreshTimer = undefined
  const all = [...pollers.values()]
  pollers.clear()
  await Promise.all(all.map(stopPoller))
}

export async function startTelegramPolling(): Promise<void> {
  if (!registeredShutdown) {
    registeredShutdown = true
    // 停机时释放锁。why 塞进 workers：runShutdown 先关 workers 再断 Redis，正好是释放锁需要的顺序；
    // server/index.ts 不归本模块改，shutdown.ts 只认这张登记表（形状只用到 close()）
    workers.push({ close: stopAllPollers } as unknown as Worker)
  }
  running = true
  await refreshPollers()
  clearInterval(refreshTimer)
  refreshTimer = setInterval(() => {
    refreshPollers().catch((err) => logger.warn({ err: errMsg(err) }, '[Telegram] 刷新轮询渠道失败'))
  }, REFRESH_EVERY_MS)
  refreshTimer.unref?.()
}
