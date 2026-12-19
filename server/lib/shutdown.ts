// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { Worker } from 'bullmq'

/**
 * 进程内所有 BullMQ Worker 的登记表。Worker 在各自模块顶层 new 出来、不导出,
 * 停机时没有别的办法拿到它们,所以建的时候就登记一下(见 trackWorker)。
 */
export const workers: Worker[] = []

export function trackWorker<T extends Worker>(worker: T): T {
  workers.push(worker)
  return worker
}

interface Closable {
  close(): Promise<unknown>
}

export interface ShutdownDeps {
  server: {
    close(cb?: (err?: Error) => void): unknown
    closeIdleConnections?(): void
    closeAllConnections?(): void
  }
  workers: Closable[]
  queues: Closable[]
  disconnectDb: () => Promise<unknown>
  quitRedis: () => Promise<unknown>
  /** 停掉授权心跳之类的定时器 */
  stopTimers?: () => void
  log: { info(msg: string): void }
  /** 在途 HTTP 请求的收尾窗口,超过就强切剩余连接 */
  drainMs?: number
}

/**
 * 优雅停机的顺序,独立成纯函数方便用假对象验证顺序:
 *   1. 停止接受新连接,等在途请求收尾
 *   2. 关 Worker(BullMQ 的 close 会等正在跑的 job 结束,不会半路杀掉)
 *   3. 关 Queue
 *   4. 最后才断 Prisma / Redis,此时已经没有人再用它们
 *
 * why 先关 Worker 再断库:反过来的话 job 跑到一半 Prisma 已断,attempts: 1 的
 * automation 动作直接丢失;why server.close 不能傻等:SSE 长连接永远不会自己
 * 结束,drainMs 之后必须 closeAllConnections,否则停机只能靠超时兜底。
 */
export async function runShutdown(deps: ShutdownDeps): Promise<void> {
  const { server, log, drainMs = 3_000 } = deps

  deps.stopTimers?.()

  const closed = new Promise<void>((resolve) => server.close(() => resolve()))
  server.closeIdleConnections?.()
  let drainTimer: NodeJS.Timeout | undefined
  const forced = new Promise<void>((resolve) => {
    drainTimer = setTimeout(() => {
      server.closeAllConnections?.()
      resolve()
    }, drainMs)
  })
  await Promise.race([closed, forced])
  clearTimeout(drainTimer)
  // closeAllConnections 之后 close 回调才会触发,再等它一下拿到确定的关闭
  await closed
  log.info('[Shutdown] HTTP 服务器已关闭')

  await Promise.all(deps.workers.map((w) => w.close()))
  log.info(`[Shutdown] ${deps.workers.length} 个 Worker 已关闭`)

  await Promise.all(deps.queues.map((q) => q.close()))
  log.info('[Shutdown] 队列已关闭')

  await deps.disconnectDb()
  log.info('[Shutdown] 数据库连接已关闭')

  await deps.quitRedis()
  log.info('[Shutdown] Redis 连接已关闭')
}
