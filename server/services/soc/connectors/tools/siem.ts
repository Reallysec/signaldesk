// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * siem_search：在客户的 Splunk 里查关联日志（oneshot 搜索，只读）。
 *
 * 三道上限：SPL 只读校验（splunk.ts，宏先在我们这边展开再查）、时间范围 ≤ 7 天、结果 ≤ 100 行；
 * 每行只留前若干个字段、每个值截短 —— 原始事件 _raw 往往很长且多半是攻击者可控内容。
 */
import { z } from 'zod'
import { listEnabledConnectors } from '../store'
import { searchSplunk, splPrecheckError } from '../splunk'
import { defineTool, isoTime, resolveRange, ToolInputError } from './common'

const MAX_FIELDS_PER_ROW = 25
const MAX_VALUE_CHARS = 400

const schema = z.strictObject({
  query: z
    .string()
    .min(1)
    .max(2000)
    .describe(
      'Splunk SPL search, e.g. `index=proxy src_ip=203.0.113.7 | stats count by dest`. Read-only: commands that write, send, run scripts or run saved searches are rejected, including inside macros. The query and every subsearch must start with a search or a read-only generating command (tstats, inputlookup, makeresults, ...). Always name the index explicitly; index=* is rejected. Macros such as `notable` are allowed (eval-based macros are not). Do not use inline earliest/latest.'
    ),
  earliest: isoTime.optional().describe('ISO 8601 start; default 24h before latest; range capped at 7 days'),
  latest: isoTime.optional().describe('ISO 8601 end; default now'),
  maxResults: z.number().int().min(1).max(100).default(20).describe('Max result rows (1-100)'),
})

function compactRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  // Splunk 的内部字段（_bkt、_cd、_si、_serial…）对调查没用，只留 _time 与 _raw
  const entries = Object.entries(row).filter(([k]) => !k.startsWith('_') || k === '_time' || k === '_raw')
  for (const [k, v] of entries.slice(0, MAX_FIELDS_PER_ROW)) {
    const s = Array.isArray(v) ? v.slice(0, 10).join(', ') : typeof v === 'string' ? v : JSON.stringify(v)
    out[k] = s && s.length > MAX_VALUE_CHARS ? `${s.slice(0, MAX_VALUE_CHARS)}…` : s
  }
  return out
}

export const siemSearchTool = defineTool({
  name: 'siem_search',
  description:
    'Run a read-only Splunk SPL search over a bounded time range (max 7 days, max 100 rows) to find logs correlated with the alert, e.g. other events from the same source IP, user or host.',
  schema,
  kind: 'SPLUNK',
  maxMs: 45_000,
  async run(ctx, args, signal, budgetMs) {
    // 先预检再去库里找连接器：看得见的写命令不该产生任何外部请求。宏展开后的完整校验在 searchSplunk 里
    const rejected = splPrecheckError(args.query)
    if (rejected) throw new ToolInputError(rejected)

    const [conn] = await listEnabledConnectors(ctx.tenantId, 'SPLUNK')
    if (!conn) throw new ToolInputError('No enabled Splunk connector')
    const range = resolveRange(args.earliest, args.latest, { defaultHours: 24, maxHours: 24 * 7 })

    const rows = await searchSplunk(conn, {
      spl: args.query,
      earliest: range.start,
      latest: range.end,
      maxResults: args.maxResults,
      // 给网络往返留 3 秒，Splunk 端先停
      maxTimeSec: Math.max(1, Math.floor(budgetMs / 1000) - 3),
      signal,
    })

    return {
      data: {
        connector: conn.name,
        range: { start: range.start, end: range.end, clamped: range.clamped },
        count: rows.length,
        results: rows.map(compactRow),
      },
      summary: `siem_search (${conn.name}): ${rows.length} rows`,
    }
  },
})
