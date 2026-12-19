// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 连接器配置的校验（IntegrationConnector.config）。字段与 contracts.ts 的
 * AwsConnectorConfig / SplunkConnectorConfig 一一对应。
 *
 * why 用 strictObject：config 整段会原样回给前端，多余字段一律拒掉，
 * 免得有人把 token / accessKey 塞进 config 绕开 secret 列的加密与不回显。
 */
import { z } from 'zod'
import type { AwsConnectorConfig, SplunkConnectorConfig } from '../contracts'

const ACCOUNT_ID = /^\d{12}$/
// 标准分区 + 中国区 + GovCloud，如 ap-southeast-1、cn-north-1、us-gov-west-1
const REGION = /^[a-z]{2}(-gov)?-[a-z]+-\d{1,2}$/
const ROLE_ARN = /^arn:aws(-cn|-us-gov)?:iam::(\d{12}):role\/[\w+=,.@/-]{1,512}$/
// AWS 对 ExternalId 的字符集要求：[\w+=,.@:/-]，2~1224 个字符
const EXTERNAL_ID = /^[\w+=,.@:/-]{2,1224}$/
// Splunk 索引名：小写字母、数字、下划线、连字符；内部索引以下划线开头（_internal）。不允许通配
const SPLUNK_INDEX = /^[a-z0-9_][a-z0-9_-]{0,79}$/
/** 能映射成 ES disposition 的告警状态（Alert.status，分析员手动标的） */
export const DISPOSITION_SOURCES = ['FALSE_POSITIVE', 'RESOLVED', 'CLOSED'] as const

function roleAccount(arn: string): string | null {
  return ROLE_ARN.exec(arn)?.[2] ?? null
}

/**
 * 处置动作要用的资源（§5.3-8：处置角色的权限限定到具体的 IP Set / 域名列表 / 隔离组）。
 * 不配哪一项，对应动作就 isAvailable=false。放在连接器这里而不是处置模块，
 * 是因为 config 由这里校验和录入；处置模块只读。
 */
export const respondResourcesSchema = z.strictObject({
  wafIpSets: z
    .array(
      z.strictObject({
        region: z.string().regex(REGION),
        scope: z.enum(['REGIONAL', 'CLOUDFRONT']).default('REGIONAL'),
        name: z.string().min(1).max(128),
        id: z.string().min(1).max(64),
      })
    )
    .max(20)
    .default([]),
  dnsFirewallDomainLists: z
    .array(z.strictObject({ region: z.string().regex(REGION), id: z.string().min(1).max(64) }))
    .max(20)
    .default([]),
  /** VPC id → 隔离安全组 id。隔离组必须事先建好（无入站、无出站） */
  isolationSecurityGroups: z
    .record(z.string().regex(/^vpc-[0-9a-f]+$/), z.string().regex(/^sg-[0-9a-f]+$/))
    .default({}),
})

export type RespondResources = z.infer<typeof respondResourcesSchema>

export const awsConfigSchema = z
  .strictObject({
    accountId: z.string().trim().regex(ACCOUNT_ID, 'accountId 必须是 12 位数字'),
    regions: z
      .array(z.string().trim().regex(REGION, 'Region 格式不合法'))
      .min(1)
      .max(20)
      .transform((xs) => [...new Set(xs)]),
    investigateRoleArn: z.string().trim().regex(ROLE_ARN, '角色 ARN 格式不合法'),
    respondRoleArn: z
      .string()
      .trim()
      .regex(ROLE_ARN, '角色 ARN 格式不合法')
      .optional()
      .or(z.literal('').transform(() => undefined)),
    externalId: z.string().trim().regex(EXTERNAL_ID, 'ExternalId 格式不合法'),
    respond: respondResourcesSchema.optional(),
  })
  // 角色必须建在被调查的那个账号里：填错账号时 AssumeRole 会去别人的账号，
  // 测试连接也能过（只要对方信任我们），之后查到的却是另一家的数据
  .superRefine((cfg, ctx) => {
    for (const key of ['investigateRoleArn', 'respondRoleArn'] as const) {
      const arn = cfg[key]
      if (arn && roleAccount(arn) !== cfg.accountId) {
        ctx.addIssue({ code: 'custom', path: [key], message: '角色 ARN 的账号与 accountId 不一致' })
      }
    }
  }) satisfies z.ZodType<AwsConnectorConfig>

export const splunkConfigSchema = z.strictObject({
  baseUrl: z
    .string()
    .trim()
    .url()
    .max(512)
    // 统一去掉结尾斜杠，拼路径时不出现 //services
    .transform((u) => u.replace(/\/+$/, '')),
  verifyTls: z.boolean().default(true),
  enterpriseSecurity: z.boolean().default(false),
  privateNetwork: z.boolean().default(false),
  statusMap: z.record(z.string().max(64), z.string().max(64)).optional(),
  /**
   * 模型的 siem_search 只能查这些索引（spl-guard.ts）。空数组按不限处理、存成不填，
   * 免得「清空输入框」在库里留下一个语义含糊的 []。
   */
  allowedIndexes: z
    .array(z.string().trim().toLowerCase().regex(SPLUNK_INDEX, '索引名不合法（小写字母、数字、下划线、连字符）'))
    .max(200)
    .transform((xs) => (xs.length ? [...new Set(xs)] : undefined))
    .optional(),
  /**
   * 建单后把 notable 认领给这个 ES 用户（notable_update newOwner）。不填 = 不认领。
   * 必须是 ES 里能当 notable 负责人的用户（有 ess_analyst 一类角色），否则 ES 会拒
   */
  esOwner: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_.@-]{1,100}$/, 'ES 用户名不合法')
    .optional()
    .or(z.literal('').transform(() => undefined)),
  /**
   * 告警处置结论 → ES disposition id。键是分析员在 SignalDesk 里给告警标的状态（人工操作，
   * 可信来源）；只在工单结案（RESOLVED / CLOSED）时随状态一起写。不填就不写 disposition。
   * 不按 AI 的研判结论写：模型的「误报」不能替分析员在 SIEM 里下结论
   */
  dispositionMap: z.partialRecord(z.enum(DISPOSITION_SOURCES), z.string().regex(/^\d{1,2}$/)).optional(),
}) satisfies z.ZodType<SplunkConnectorConfig, unknown>

export type ParsedAwsConfig = z.infer<typeof awsConfigSchema>
export type ParsedSplunkConfig = z.infer<typeof splunkConfigSchema>

/** 读库里的 config：脏数据返回 null，调用方按「连接器配置无效」处理，不抛 */
export function readAwsConfig(raw: unknown): ParsedAwsConfig | null {
  const r = awsConfigSchema.safeParse(raw)
  return r.success ? r.data : null
}

export function readSplunkConfig(raw: unknown): ParsedSplunkConfig | null {
  const r = splunkConfigSchema.safeParse(raw)
  return r.success ? r.data : null
}
