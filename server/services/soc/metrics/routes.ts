// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * /api/soc/metrics —— SOC 运营指标（JSON / CSV）。
 *
 * 报单人（CUSTOMER_USER）进不来：/api/soc 不在 reporter-guard 的放行前缀里，auth() 统一拦。
 * 工单类数字按查看者的可见范围算（ticketScopeFor），口径见 service.ts。
 */
import { Hono } from 'hono'
import { z } from 'zod'
import { HTTPException } from 'hono/http-exception'
import type { AppEnv } from '../../../types'
import { auth, type AuthUser } from '../../../middleware/auth'
import { ticketScopeFor } from '../../access-scope'
import { computeSocMetrics, socMetricsToCsv } from './service'

const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_DAYS = 30
/** 一年：再长的窗口聚合会扫太多行，周报 / 月报 / 季报都够用 */
const MAX_DAYS = 366

const querySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  format: z.enum(['json', 'csv']).optional(),
})

/** 解析时间窗：缺省为最近 30 天；from 晚于 to、跨度超过一年 → 400 */
export function resolveWindow(q: { from?: Date; to?: Date }, now = new Date()): { start: Date; end: Date } {
  const end = q.to ?? now
  const start = q.from ?? new Date(end.getTime() - DEFAULT_DAYS * DAY_MS)
  if (start.getTime() > end.getTime()) {
    throw new HTTPException(400, { message: '开始时间不能晚于结束时间' })
  }
  if (end.getTime() - start.getTime() > MAX_DAYS * DAY_MS) {
    throw new HTTPException(400, { message: '统计时间范围不能超过一年' })
  }
  return { start, end }
}

export const metricsRoutes = new Hono<AppEnv>()

metricsRoutes.use('*', auth())

/** GET /api/soc/metrics?from=&to=&format=json|csv */
metricsRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const parsed = querySchema.safeParse(c.req.query())
  if (!parsed.success) throw new HTTPException(400, { message: '时间范围格式不正确' })
  const { start, end } = resolveWindow(parsed.data)

  const metrics = await computeSocMetrics(tenantId, start, end, await ticketScopeFor(user, tenantId))
  const generatedAt = new Date().toISOString()

  if (parsed.data.format === 'csv') {
    const name = `signaldesk-soc-metrics-${start.toISOString().slice(0, 10)}-${end.toISOString().slice(0, 10)}.csv`
    // 带 BOM：Excel 不认无 BOM 的 UTF-8，中文规则名会乱码
    return new Response(`\uFEFF${socMetricsToCsv(metrics, generatedAt)}`, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${name}"`,
      },
    })
  }
  return c.json({ success: true, data: { generatedAt, ...metrics } })
})
