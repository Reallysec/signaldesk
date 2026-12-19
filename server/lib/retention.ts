// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 数据保留策略(纯逻辑,无副作用 —— 便于单测,不触碰 Redis/Prisma)
 *
 * AIAudit / AuditLog / McpQuery / RuleExecutionLog / Notification 都是
 * append-only,永不清理会无限增长。此处集中定义各表保留天数:
 * 默认值 + 环境变量覆盖。保留天数 <= 0 表示「永久保留」(跳过清理)。
 *
 * AuditLog 保留最久(审计合规,默认一年);通知/查询日志较短。
 */

export interface RetentionPolicy {
  /** 表名(仅用于日志) */
  label: string
  /** 覆盖保留天数的环境变量名 */
  envKey: string
  /** 默认保留天数 */
  defaultDays: number
}

export const RETENTION_POLICIES = {
  auditLog: { label: 'AuditLog', envKey: 'RETENTION_AUDIT_LOG_DAYS', defaultDays: 365 },
  aiAudit: { label: 'AIAudit', envKey: 'RETENTION_AI_AUDIT_DAYS', defaultDays: 180 },
  mcpQuery: { label: 'McpQuery', envKey: 'RETENTION_MCP_QUERY_DAYS', defaultDays: 90 },
  ruleExecutionLog: { label: 'RuleExecutionLog', envKey: 'RETENTION_RULE_EXEC_DAYS', defaultDays: 90 },
  notification: { label: 'Notification', envKey: 'RETENTION_NOTIFICATION_DAYS', defaultDays: 90 },
} as const satisfies Record<string, RetentionPolicy>

export type RetentionTable = keyof typeof RETENTION_POLICIES

/**
 * 解析某策略的实际保留天数:环境变量覆盖优先,非法值回退默认。
 * 返回 <= 0 表示禁用清理(永久保留)。
 */
export function resolveRetentionDays(
  policy: RetentionPolicy,
  env: NodeJS.ProcessEnv = process.env
): number {
  const raw = env[policy.envKey]
  if (raw === undefined || raw.trim() === '') return policy.defaultDays
  const parsed = Number(raw)
  // 非数字/NaN 视为配置错误,回退默认,避免「意外清空全表」
  if (!Number.isFinite(parsed)) return policy.defaultDays
  return Math.trunc(parsed)
}

/**
 * 由保留天数算出清理截止时间:早于此时间的记录应删除。
 * days <= 0 返回 null,表示永久保留、跳过清理。
 */
export function retentionCutoff(days: number, now: Date): Date | null {
  if (days <= 0) return null
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000)
}
