// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * cloudtrail_lookup：谁在什么时候调了什么 API（CloudTrail LookupEvents，只读）。
 * LookupEvents 只覆盖最近 90 天的管理事件，一次只能按一个属性过滤。
 */
import { z } from 'zod'
import { CloudTrailClient, LookupEventsCommand, type LookupAttributeKey } from '@aws-sdk/client-cloudtrail'
import { withAwsClient } from '../aws'
import { defineTool, isoTime, resolveRange } from './common'
import { accountIdArg, pickAwsConnector, regionArg } from './aws-shared'

const ATTRIBUTE_KEYS = [
  'Username',
  'AccessKeyId',
  'EventName',
  'EventSource',
  'ResourceName',
  'ResourceType',
  'EventId',
  'ReadOnly',
] as const

const schema = z.strictObject({
  accountId: accountIdArg,
  region: regionArg,
  attributeKey: z.enum(ATTRIBUTE_KEYS).describe('Which CloudTrail lookup attribute to filter on'),
  attributeValue: z.string().min(1).max(256).describe('Value of the lookup attribute, e.g. an IAM user name or access key ID'),
  startTime: isoTime.optional().describe('ISO 8601 start; default 24h before endTime; range capped at 7 days'),
  endTime: isoTime.optional().describe('ISO 8601 end; default now'),
  maxResults: z.number().int().min(1).max(50).default(20).describe('Max events to return (1-50)'),
})

interface TrailRecord {
  sourceIPAddress?: string
  userAgent?: string
  errorCode?: string
  errorMessage?: string
  awsRegion?: string
  userIdentity?: { type?: string; arn?: string; principalId?: string; invokedBy?: string }
  requestParameters?: unknown
}

function parseRecord(raw: string | undefined): TrailRecord {
  if (!raw) return {}
  try {
    return JSON.parse(raw) as TrailRecord
  } catch {
    return {}
  }
}

export const cloudtrailLookupTool = defineTool({
  name: 'cloudtrail_lookup',
  description:
    'Look up AWS CloudTrail management events (last 90 days) filtered by one attribute, e.g. all API calls made by an IAM user or access key. Answers: who called which AWS API, when, from which IP.',
  schema,
  kind: 'AWS',
  maxMs: 20_000,
  async run(ctx, args, signal) {
    const { conn, accountId, region } = await pickAwsConnector(ctx.tenantId, args.accountId, args.region)
    const range = resolveRange(args.startTime, args.endTime, { defaultHours: 24, maxHours: 24 * 7, maxAgeDays: 90 })

    const out = await withAwsClient(CloudTrailClient, conn, { region, signal }, (client) =>
      client.send(
        new LookupEventsCommand({
          LookupAttributes: [{ AttributeKey: args.attributeKey as LookupAttributeKey, AttributeValue: args.attributeValue }],
          StartTime: range.start,
          EndTime: range.end,
          MaxResults: args.maxResults,
        }),
        { abortSignal: signal }
      )
    )

    const events = (out.Events ?? []).map((e) => {
      const rec = parseRecord(e.CloudTrailEvent)
      return {
        eventTime: e.EventTime,
        eventName: e.EventName,
        eventSource: e.EventSource,
        username: e.Username,
        accessKeyId: e.AccessKeyId,
        readOnly: e.ReadOnly,
        identityType: rec.userIdentity?.type,
        identityArn: rec.userIdentity?.arn,
        sourceIp: rec.sourceIPAddress,
        userAgent: rec.userAgent,
        region: rec.awsRegion,
        errorCode: rec.errorCode,
        errorMessage: rec.errorMessage,
        resources: (e.Resources ?? []).map((r) => ({ type: r.ResourceType, name: r.ResourceName })),
      }
    })

    return {
      data: {
        accountId,
        region,
        filter: { [args.attributeKey]: args.attributeValue },
        range: { start: range.start, end: range.end, clamped: range.clamped },
        count: events.length,
        hasMore: !!out.NextToken,
        events,
      },
      summary: `cloudtrail_lookup ${args.attributeKey}=${args.attributeValue} (${accountId}/${region}): ${events.length} events`,
    }
  },
})
