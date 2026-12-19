// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import pino from 'pino'
import pinoPretty from 'pino-pretty'

const isProd = process.env.NODE_ENV === 'production'
const level = process.env.LOG_LEVEL || (isProd ? 'info' : 'debug')

/**
 * 开发环境把 pino-pretty 作为**同步 destination** 传进去，而不是用 transport。
 *
 * why：transport 会把格式化放进 worker 线程（thread-stream）。Node 26 上那个
 * worker 在启动后立刻抛 `Error: this should not happen: undefined` 并把主进程
 * 一起带走 —— 服务先打印出 "API server running"，随后整个进程退出，
 * 看起来像启动成功后莫名其妙崩溃，实际是日志管道死了。
 *
 * 同步 destination 没有 worker，格式一模一样。代价是格式化在主线程做，
 * 开发环境的日志量下可以忽略；生产本来就不走 pretty。
 */
export const logger = isProd
  ? pino({ level })
  : pino({ level }, pinoPretty({ colorize: true, translateTime: 'HH:MM:ss' }))
