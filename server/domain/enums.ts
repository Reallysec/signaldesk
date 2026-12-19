// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 领域枚举的唯一真源 —— 前后端共用。
 *
 * why 单独一个零依赖模块：这些常量此前前后端各存一份（问题/变更状态、资产类型、
 * 通知事件与渠道、报表类型与格式、工单关联类型，共 10 组）。两份手工同步的结局
 * 是下拉框列出后端会拒的值（用户点了才 400），或者后端加了值而界面永远选不到 ——
 * 本轮就抓到一处：渠道白名单里后端多一个 SMS，而 SMS 根本没有投递实现。
 *
 * 放在 server/domain 而不是 src/：领域定义归后端，前端跟着它走。放在这里而不是
 * server/services 里各自的模块，是因为那些模块 import 了 prisma / hono，前端
 * bundle 不动。这个文件**必须保持零 import** —— 前端直接 import 它
 * （同 server/services/ticket-state-machine 的既有做法）。
 */

// ========== 问题（ITIL Problem） ==========

export const PROBLEM_STATUSES = [
  'NEW', 'INVESTIGATING', 'KNOWN_ERROR', 'RESOLVED', 'CLOSED',
] as const
export type ProblemStatus = (typeof PROBLEM_STATUSES)[number]

// ========== 变更（ITIL Change） ==========

export const CHANGE_STATUSES = [
  'DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED',
  'IN_PROGRESS', 'COMPLETED', 'FAILED', 'ROLLED_BACK', 'CANCELLED',
] as const
export type ChangeStatus = (typeof CHANGE_STATUSES)[number]

export const CHANGE_TYPES = ['STANDARD', 'NORMAL', 'EMERGENCY'] as const
export type ChangeType = (typeof CHANGE_TYPES)[number]

export const CHANGE_RISKS = ['LOW', 'MEDIUM', 'HIGH'] as const

// ========== 资产台账 ==========

export const ASSET_TYPES = [
  'SERVER', 'WORKSTATION', 'NETWORK_DEVICE', 'FIREWALL', 'DATABASE',
  'APPLICATION', 'CLOUD_RESOURCE', 'CONTAINER', 'IOT_DEVICE', 'OTHER',
] as const
export const ASSET_STATUSES = ['ACTIVE', 'INACTIVE', 'MAINTENANCE', 'DECOMMISSIONED'] as const
export const ASSET_CRITICALITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const

// ========== 通知模板 ==========

/**
 * 事件类型在库里是 String 列而不是枚举，新增事件无需迁移。
 * 这份白名单跟着 services/notification 的 NotificationEvent 走。
 */
export const NOTIFICATION_EVENTS = [
  'TICKET_CREATED',
  'TICKET_ASSIGNED',
  'TICKET_RESOLVED',
  'TICKET_COMMENTED',
  'TICKET_ESCALATED',
  'SLA_WARNING',
  'SLA_BREACHED',
] as const

/**
 * 可配模板的外部通道。
 * - 没有 IN_APP：站内信不是外部通道，不走模板。
 * - 没有 SMS：渠道侧没有短信投递实现，建了也永远渲染不到。
 */
export const NOTIFICATION_TEMPLATE_CHANNELS = [
  'EMAIL', 'TEAMS', 'FEISHU', 'DINGTALK', 'WECOM', 'SLACK', 'WEBHOOK',
] as const

// ========== 报表 ==========

export const REPORT_TYPES = ['DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM'] as const
export const REPORT_FORMATS = ['CSV', 'JSON'] as const

// ========== 工单关联 ==========

export const RELATION_TYPES = [
  'BLOCKS', 'BLOCKED_BY', 'RELATES_TO', 'DUPLICATES', 'DUPLICATED_BY', 'PARENT_OF', 'CHILD_OF',
] as const
export type RelationType = (typeof RELATION_TYPES)[number]

// ========== 工单与告警的状态 / 优先级 ==========
//
// why 也收进来：/api/metrics 要在计数为 0 时补出零值样本 —— 一条 gauge 在没有
// 数据时整个消失，会让「没有告警」和「采集挂了」变得无法区分，基于它的告警规则
// 也跟着静默失效。补零就必须知道全集，而全集此前只存在于 schema.prisma。

export const TICKET_STATUSES = [
  'NEW', 'TRIAGE', 'IN_PROGRESS', 'PENDING', 'RESOLVED', 'CLOSED', 'REOPENED',
] as const
export type TicketStatusValue = (typeof TICKET_STATUSES)[number]

export const TICKET_PRIORITIES = ['P1', 'P2', 'P3', 'P4'] as const
export type TicketPriorityValue = (typeof TICKET_PRIORITIES)[number]

export const ALERT_STATUSES = [
  'NEW', 'ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED', 'FALSE_POSITIVE',
] as const
export type AlertStatusValue = (typeof ALERT_STATUSES)[number]

// ========== 结案码与调查抽检 ==========
//
// why 人工码与系统码分开列：关单对话框与人工接口只认前者，系统自动关闭路径写后者。
// 让人选到 AUTO_RECOVERED 会把「人判的」混进「系统判的」，误报率与 AI 一致率就失真了。

export const HUMAN_CLOSURE_CODES = [
  'TRUE_POSITIVE', 'BENIGN_TRUE_POSITIVE', 'FALSE_POSITIVE', 'DUPLICATE', 'OPS_RESOLVED', 'NO_ACTION_NEEDED',
] as const
export const SYSTEM_CLOSURE_CODES = ['AUTO_RECOVERED', 'AUTO_CLOSED'] as const
export const CLOSURE_CODES = [...HUMAN_CLOSURE_CODES, ...SYSTEM_CLOSURE_CODES] as const
export type ClosureCodeValue = (typeof CLOSURE_CODES)[number]
export type HumanClosureCodeValue = (typeof HUMAN_CLOSURE_CODES)[number]

export const INVESTIGATION_REVIEW_RESULTS = ['CORRECT', 'PARTIAL', 'WRONG'] as const
export type InvestigationReviewValue = (typeof INVESTIGATION_REVIEW_RESULTS)[number]

/**
 * 审计日志 type 的固定集合。此前是自由字符串，代码里写了 50 种、前端下拉只列 8 种。
 * 新增类型必须加在这里：AuditEntry.type 与路由筛选都绑定它，
 * 前端 reports/audit 的下拉与字典键 audit.type.<TYPE> 也从这里来。
 */
export const AUDIT_TYPES = [
  'LOGIN',
  'LOGIN_FAILED',
  'SECURITY',
  'TICKET_CREATE',
  'TICKET_UPDATE',
  'TICKET_STATUS',
  'TICKET_DELETE',
  'TICKET_BULK',
  'TICKET_RELATION',
  'ALERT_BULK_STATUS',
  'ALERT_DELETE',
  'APPROVAL_CREATE',
  'APPROVAL_DECIDE',
  'APPROVAL_CANCEL',
  'PROBLEM_CREATE',
  'PROBLEM_UPDATE',
  'PROBLEM_STATUS',
  'CHANGE_CREATE',
  'CHANGE_UPDATE',
  'CHANGE_STATUS',
  'KB_CREATE',
  'KB_UPDATE',
  'KB_DELETE',
  'PLAYBOOK_CREATE',
  'PLAYBOOK_UPDATE',
  'PLAYBOOK_DELETE',
  'ASSET_CREATE',
  'ASSET_UPDATE',
  'ASSET_DELETE',
  'ASSET_SYNC',
  'USER_CREATE',
  'USER_UPDATE',
  'USER_DISABLE',
  'USER_DELETE',
  'USER_PASSWORD_RESET',
  'TENANT_CREATE',
  'TENANT_UPDATE',
  'TENANT_DELETE',
  'TENANT_SETTINGS_UPDATE',
  'TENANT_LOGO_UPDATE',
  'CONFIG_CREATE',
  'CONFIG_UPDATE',
  'CONFIG_DELETE',
  'ANNOUNCEMENT_CREATE',
  'ANNOUNCEMENT_UPDATE',
  'ANNOUNCEMENT_DELETE',
  'REPORT_GENERATE',
  'AI_QUOTA_EXCEEDED',
  'AUTOMATION_LOOP',
  'AI_INVESTIGATION_REVIEW',
  // ----- 审计防篡改与敏感访问（见 services/audit-view.ts 的覆盖清单）-----
  'USER_ROLE_CHANGE',
  'DATA_VIEW',
  'DATA_EXPORT',
  'AUDIT_ACCESS',
  'AUDIT_EXPORT',
  'AUDIT_VERIFY',
  'AUDIT_RETENTION',
  // ----- 值班排班、呼叫与交接班-----
  'ONCALL_SCHEDULE_CREATE',
  'ONCALL_SCHEDULE_UPDATE',
  'ONCALL_SCHEDULE_DELETE',
  'ONCALL_OVERRIDE_CREATE',
  'ONCALL_OVERRIDE_DELETE',
  'ONCALL_PAGE_ACK',
  'ONCALL_PAGE_EXHAUSTED',
  'ONCALL_HANDOVER',
  // ----- 系统 -----
  'SYSTEM_UPDATE',
] as const
export type AuditType = (typeof AUDIT_TYPES)[number]
