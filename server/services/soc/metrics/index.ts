// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 运营指标子模块：结案码分布、AI 与人工判定一致率、调查抽检、处置误封、MTTA / MTTR、告警量与建单率。
 * 只读，挂 /api/soc/metrics。数据来源：Ticket.closureCode、AiInvestigation.humanVerdict / reviewResult、
 * ResponseAction、Alert。
 */
import type { SocModule } from '../module'
import { metricsRoutes } from './routes'

export { computeSocMetrics, socMetricsToCsv } from './service'

export const metricsModule: SocModule = {
  name: 'metrics',
  routes: metricsRoutes,
}
