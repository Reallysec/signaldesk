// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 优雅停机顺序回归：先停 HTTP，再等 Worker 收尾，再关队列，最后才断库 / Redis。
 * 顺序反了的症状是 job 跑到一半 Prisma 已断，automation 的动作直接丢。
 */
import { describe, it, expect } from 'vitest'
import { runShutdown } from '../../server/lib/shutdown'

function fakeServer(order: string[], hangs = false) {
  let onClose: (() => void) | undefined
  return {
    close(cb?: () => void) {
      order.push('server.close')
      if (hangs) onClose = cb
      else cb?.()
    },
    closeIdleConnections() {
      order.push('closeIdle')
    },
    closeAllConnections() {
      order.push('closeAll')
      onClose?.()
    },
  }
}

const closable = (order: string[], name: string, delayMs = 0) => ({
  close: () =>
    new Promise<void>((r) =>
      setTimeout(() => {
        order.push(name)
        r()
      }, delayMs)
    ),
})

const log = { info: () => {} }

describe('runShutdown', () => {
  it('HTTP -> Worker -> Queue -> DB -> Redis，且等慢 Worker 跑完', async () => {
    const order: string[] = []
    await runShutdown({
      server: fakeServer(order),
      workers: [closable(order, 'worker-slow', 30), closable(order, 'worker-fast')],
      queues: [closable(order, 'queue')],
      stopTimers: () => order.push('timers'),
      disconnectDb: async () => {
        order.push('db')
      },
      quitRedis: async () => {
        order.push('redis')
      },
      log,
    })
    expect(order).toEqual([
      'timers',
      'server.close',
      'closeIdle',
      'worker-fast',
      'worker-slow',
      'queue',
      'db',
      'redis',
    ])
  })

  it('SSE 长连接拖着 server.close 不结束时，drainMs 后强切并继续', async () => {
    const order: string[] = []
    await runShutdown({
      server: fakeServer(order, true),
      workers: [closable(order, 'worker')],
      queues: [],
      disconnectDb: async () => {
        order.push('db')
      },
      quitRedis: async () => {
        order.push('redis')
      },
      log,
      drainMs: 20,
    })
    expect(order).toEqual(['server.close', 'closeIdle', 'closeAll', 'worker', 'db', 'redis'])
  })

  it('Worker 关不掉时错误冒泡，不静默断库', async () => {
    const order: string[] = []
    await expect(
      runShutdown({
        server: fakeServer(order),
        workers: [{ close: () => Promise.reject(new Error('stuck')) }],
        queues: [],
        disconnectDb: async () => {
          order.push('db')
        },
        quitRedis: async () => {},
        log,
      })
    ).rejects.toThrow('stuck')
    expect(order).not.toContain('db')
  })
})
