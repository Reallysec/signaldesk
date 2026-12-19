// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 外部连接器子模块：AWS / Splunk 连接器的配置面（/api/soc/connectors）
 * 与基于它们的只读调查工具。
 *
 * 本模块不实现任何会改变客户环境状态的调用；处置动作在 actions 子模块。
 * 唯一的写操作是 ES notable 状态回写与认领（siem-sync.ts）：改的是 SIEM 里的工单状态 / 负责人，
 * 不是客户业务环境。
 */
import type { SocModule } from '../module'
import { registerTool } from '../registry'
import { connectorRoutes } from './routes'
import { CONNECTOR_TOOLS } from './tools'
import { enqueueSiemClaim, enqueueSiemSync, startSiemSyncWorker } from './siem-sync'

export const connectorsModule: SocModule = {
  name: 'connectors',
  register() {
    for (const tool of CONNECTOR_TOOLS) registerTool(tool)
  },
  routes: connectorRoutes,
  async start() {
    startSiemSyncWorker()
  },
  async onTicketStatusChanged(tenantId, ticketId, from, to) {
    await enqueueSiemSync({ tenantId, ticketId, from, to })
  },
  // 建单后延迟认领 notable（ES 里把负责人改成 SignalDesk），见 siem-sync.ts claimTicketNotables
  async onTicketCreated(tenantId, ticketId) {
    await enqueueSiemClaim({ tenantId, ticketId })
  },
  // 告警并入已有工单（重复触发去重、同实体归并）：它带来的新 notable 也要认领，否则只有建单
  // 那一条归 SignalDesk。按工单防抖，风暴时不会每条告警排一个任务
  async onAlertLinked(tenantId, ticketId) {
    await enqueueSiemClaim({ tenantId, ticketId }, { debounce: true })
  },
}

// 给处置框架等兄弟模块复用的底座（只换凭据、只读解析，不含任何写调用）
export { getAwsCredentials, awsClient, withAwsClient, invalidateAwsCredentials, type AwsRoleKind } from './aws'
export { listEnabledConnectors, hasEnabledConnector } from './store'
export { readAwsConfig, readSplunkConfig } from './schemas'
export { CONNECTOR_TOOLS } from './tools'
