// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * flow_logs_query：这台主机在一段时间内和哪些地址通信（VPC Flow Logs → CloudWatch Logs Insights）。
 *
 * why 查询语句由我们拼、不接受模型给的自由查询：Logs Insights 本身只读，但一个宽泛的
 * 自由查询能扫上 TB 日志（按扫描量计费，成本落在客户账上）。固定模板只按一个 IP 过滤、
 * 先聚合再返回，IP 用 net.isIP 校验后才进语句，不存在注入面。
 *
 * 只调 StartQuery / GetQueryResults。超时不调 StopQuery：那要求只读角色多一个权限，
 * 而未完成的查询会被 Logs Insights 自己在 15 分钟时终止。
 */
import { isIP } from 'node:net'
import { z } from 'zod'
import { CloudWatchLogsClient, GetQueryResultsCommand, StartQueryCommand } from '@aws-sdk/client-cloudwatch-logs'
import { withAwsClient } from '../aws'
import { defineTool, isoTime, resolveRange, sleep, throwIfAborted } from './common'
import { accountIdArg, pickAwsConnector, regionArg } from './aws-shared'

const LOG_GROUP = /^[\w#/.-]{1,512}$/
const POLL_MS = 1000

const schema = z.strictObject({
  accountId: accountIdArg,
  region: regionArg,
  logGroupName: z.string().regex(LOG_GROUP).describe('CloudWatch Logs group that receives the VPC Flow Logs'),
  ip: z
    .string()
    .refine((v) => isIP(v) !== 0, 'must be an IPv4 or IPv6 address')
    .describe('Host IP to look up (matched as source or destination)'),
  startTime: isoTime.optional().describe('ISO 8601 start; default 24h before endTime; range capped at 48h'),
  endTime: isoTime.optional().describe('ISO 8601 end; default now'),
  maxResults: z.number().int().min(1).max(100).default(50).describe('Max aggregated peer rows (1-100)'),
})

export function buildFlowQuery(ip: string, limit: number): string {
  // 调用方已用 isIP 校验，这里再挡一次双引号，模板之外不可能多出任何语句
  if (isIP(ip) === 0 || ip.includes('"')) throw new Error('invalid ip')
  return [
    'fields srcAddr, dstAddr, dstPort, protocol, action, bytes',
    `| filter srcAddr = "${ip}" or dstAddr = "${ip}"`,
    '| stats sum(bytes) as totalBytes, count(*) as flows, min(@timestamp) as firstSeen, max(@timestamp) as lastSeen by srcAddr, dstAddr, dstPort, protocol, action',
    '| sort totalBytes desc',
    `| limit ${limit}`,
  ].join('\n')
}

export const flowLogsQueryTool = defineTool({
  name: 'flow_logs_query',
  description:
    'Summarize VPC Flow Logs for one IP via CloudWatch Logs Insights: which peers it talked to, on which ports/protocols, accepted or rejected, bytes and flow counts. Use to see what a host communicated with around an alert.',
  schema,
  kind: 'AWS',
  maxMs: 60_000,
  async run(ctx, args, signal) {
    const { conn, accountId, region } = await pickAwsConnector(ctx.tenantId, args.accountId, args.region)
    const range = resolveRange(args.startTime, args.endTime, { defaultHours: 24, maxHours: 48 })
    const queryString = buildFlowQuery(args.ip, args.maxResults)

    const rows = await withAwsClient(CloudWatchLogsClient, conn, { region, signal }, async (client) => {
      const started = await client.send(
        new StartQueryCommand({
          logGroupNames: [args.logGroupName],
          startTime: Math.floor(range.start.getTime() / 1000),
          endTime: Math.floor(range.end.getTime() / 1000),
          queryString,
          limit: args.maxResults,
        }),
        { abortSignal: signal }
      )
      const queryId = started.queryId
      if (!queryId) throw new Error('StartQuery returned no queryId')

      for (;;) {
        throwIfAborted(signal)
        const res = await client.send(new GetQueryResultsCommand({ queryId }), { abortSignal: signal })
        const status = res.status
        if (status === 'Complete') return res.results ?? []
        if (status === 'Failed' || status === 'Cancelled' || status === 'Timeout') {
          throw new Error(`Logs Insights query ${status}`)
        }
        await sleep(POLL_MS, signal)
      }
    })

    // Logs Insights 的结果是 [{field, value}] 的数组，转成普通对象；@ptr 是内部指针，丢掉
    const peers = rows.slice(0, args.maxResults).map((cols) => {
      const o: Record<string, string> = {}
      for (const c of cols) if (c.field && c.field !== '@ptr' && c.value !== undefined) o[c.field] = c.value
      return o
    })

    return {
      data: {
        accountId,
        region,
        ip: args.ip,
        logGroupName: args.logGroupName,
        range: { start: range.start, end: range.end, clamped: range.clamped },
        count: peers.length,
        peers,
      },
      summary: `flow_logs_query ${args.ip} (${accountId}/${region}): ${peers.length} peer rows`,
    }
  },
})
