// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import IORedis from 'ioredis'
import { DEV_REDIS_URL } from './env'
import { logger } from './logger'

// 默认值取 lib/env.ts 的单一真源，不在这里另写一份（更不放口令）
const REDIS_URL = process.env.REDIS_URL || DEV_REDIS_URL

// BullMQ 需要 IORedis 实例
// 用单例模式避免重复连接
let _connection: IORedis | undefined

export function getRedisConnection(): IORedis {
  if (!_connection) {
    _connection = new IORedis(REDIS_URL, {
      maxRetriesPerRequest: null, // BullMQ 要求
    })
    _connection.on('error', (err) => {
      logger.error({ err: err.message }, '[Redis] 连接错误')
    })
  }
  return _connection
}
