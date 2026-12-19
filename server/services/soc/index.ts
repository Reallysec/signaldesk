// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * AI 值班助手入口：统一注册、启动、挂路由、分发工单钩子。
 */
import { Hono } from 'hono'
import type { AppEnv } from '../../types'
import { logger } from '../../lib/logger'
import type { SocModule, StatusChangeDetail } from './module'
import { telegramModule } from './telegram'
import { connectorsModule } from './connectors'
import { metricsModule } from './metrics'
import { socSettingsRoutes } from './settings-routes'

// 顺序有意义：连接器先注册工具与动作的底座，处置框架再注册审批入口，最后是消费它们的模块。
// 指标模块只读、无钩子，放最后。
// 处置框架（actions）与调查（investigation）是企业版模块，由 server/ee 加载时经 registerSocModule
// 插到 telegram 之前，完整顺序：connectors → actions → investigation → telegram → metrics
const MODULES: SocModule[] = [connectorsModule, telegramModule, metricsModule]

let registered = false

/**
 * 企业版注册 SOC 子模块。必须在 startSoc() 之前调用（server/index.ts 先 loadEe 再 startSoc）。
 * 注意：socRoutes 在 import 时已建好，这里插进来的模块的路由不会挂到 /soc 下 ——
 * 企业版自己在 ee/route-table.ts 挂到 /soc/<name>，URL 不变。
 */
export function registerSocModule(module: SocModule, opts: { before: string }): void {
  if (registered) throw new Error(`SOC 模块必须在 startSoc 之前注册: ${module.name}`)
  if (MODULES.some((m) => m.name === module.name)) throw new Error(`SOC 模块重复注册: ${module.name}`)
  const i = MODULES.findIndex((m) => m.name === opts.before)
  if (i < 0) throw new Error(`SOC 模块 ${module.name} 的插入点不存在: ${opts.before}`)
  MODULES.splice(i, 0, module)
}

/** 启动时调用一次。注册是同步的，worker 启动失败只记日志，不拖垮主进程 */
export async function startSoc(): Promise<void> {
  if (!registered) {
    for (const m of MODULES) m.register?.()
    registered = true
  }
  for (const m of MODULES) {
    await m.start?.().catch((err) => logger.error({ err: err?.message, module: m.name }, '[SOC] 模块启动失败'))
  }
}

/** 挂在 /api/soc 下，各模块在 /api/soc/<name>；/api/soc/settings 是社区版也用的运行模式与脱敏 */
export const socRoutes = new Hono<AppEnv>()
socRoutes.route('/settings', socSettingsRoutes)
for (const m of MODULES) {
  if (m.routes) socRoutes.route(`/${m.name}`, m.routes)
}

export async function socAfterTicketCreated(tenantId: string, ticketId: string): Promise<void> {
  for (const m of MODULES) {
    await m.onTicketCreated?.(tenantId, ticketId).catch((err) =>
      logger.error({ err: err?.message, module: m.name, ticketId }, '[SOC] 建单钩子失败')
    )
  }
}

export async function socAfterAlertLinked(tenantId: string, ticketId: string, alertId: string): Promise<void> {
  for (const m of MODULES) {
    await m.onAlertLinked?.(tenantId, ticketId, alertId).catch((err) =>
      logger.error({ err: err?.message, module: m.name, ticketId, alertId }, '[SOC] 告警并入钩子失败')
    )
  }
}

export async function socAfterTicketStatusChanged(
  tenantId: string,
  ticketId: string,
  from: string,
  to: string,
  detail?: StatusChangeDetail
): Promise<void> {
  for (const m of MODULES) {
    await m.onTicketStatusChanged?.(tenantId, ticketId, from, to, detail).catch((err) =>
      logger.error({ err: err?.message, module: m.name, ticketId }, '[SOC] 状态钩子失败')
    )
  }
}
