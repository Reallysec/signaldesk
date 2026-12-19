// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { prisma } from '../lib/prisma'
import { getRedisConnection } from '../lib/redis'
import { APP_VERSION } from '../lib/version'

export const healthRoutes = new Hono()

type Check = { status: string; latency?: number }

const PING_TIMEOUT_MS = 2000

async function checkDatabase(): Promise<Check> {
  const start = Date.now()
  try {
    await prisma.$queryRaw`SELECT 1`
    return { status: 'healthy', latency: Date.now() - start }
  } catch {
    return { status: 'unhealthy', latency: Date.now() - start }
  }
}

/**
 * Redis 探测。ioredis 配了 maxRetriesPerRequest: null（BullMQ 要求）且默认开离线队列，
 * 断连时 ping() 会挂在队列里等重连、永不 reject，try/catch 抓不到。
 * 所以先看连接状态，不是 ready 直接判不健康；ping 再套 2 秒超时兜底。
 */
async function checkRedis(): Promise<Check> {
  const start = Date.now()
  const redis = getRedisConnection()
  if (redis.status !== 'ready') {
    return { status: 'unhealthy', latency: 0 }
  }
  try {
    await Promise.race([
      redis.ping(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('redis ping timeout')), PING_TIMEOUT_MS).unref()
      ),
    ])
    return { status: 'healthy', latency: Date.now() - start }
  } catch {
    return { status: 'unhealthy', latency: Date.now() - start }
  }
}

/**
 * GET /api/health - 存活探针（liveness）
 * 只要进程在运行就返回 200。不探 Redis：Redis 断连时进程仍能服务 DB-only 请求，
 * 让编排器反复重启进程没有意义。
 */
healthRoutes.get('/', async (c) => {
  const checks = { database: await checkDatabase() }
  const allHealthy = checks.database.status === 'healthy'

  return c.json(
    {
      status: allHealthy ? 'healthy' : 'degraded',
      version: APP_VERSION,
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      checks,
    },
    200
  )
})

/**
 * GET /api/health/ready - 就绪探针（readiness）
 * 仅当所有依赖服务（db + redis）都健康时返回 200
 */
healthRoutes.get('/ready', async (c) => {
  const [database, redis] = await Promise.all([checkDatabase(), checkRedis()])
  const checks = { database, redis }
  const allHealthy = Object.values(checks).every((ch) => ch.status === 'healthy')

  return c.json(
    {
      status: allHealthy ? 'ready' : 'not_ready',
      checks,
    },
    allHealthy ? 200 : 503
  )
})
