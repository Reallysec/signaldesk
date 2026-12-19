// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 核心业务路由的挂载表（挂在 /api 之下）。index.ts 按这张表挂载；
 * 报单人门禁的守护测试（tests/server/reporter-guard-routes.test.ts）读同一张表，不手写前缀 ——
 * 挂载改了，守护跟着变，不会出现「测的不是线上那套」。
 * 付费模块的路由在 ee/route-table.ts，由 ee 的 mountRoutes 挂在核心之后。
 */
import type { Hono } from 'hono'
import { ticketRoutes } from './routes/tickets'
import { ticketEscalationRoutes } from './routes/ticket-escalation'
import { alertRoutes } from './routes/alerts'
import { alertPolicyRoutes } from './routes/alert-policies'
import { userRoutes } from './routes/users'
import { dashboardRoutes } from './routes/dashboard'
import { healthRoutes } from './routes/health'
import { metricsRoutes } from './routes/metrics'
import { announcementRoutes } from './routes/announcements'
import { recurringTicketRoutes } from './routes/recurring-tickets'
import { inboundMailboxRoutes } from './routes/inbound-mailboxes'
import { configRoutes } from './routes/configs'
import { notificationTemplateRoutes } from './routes/notification-templates'
import { authRoutes } from './routes/auth'
import { openRoutes } from './routes/open'
import { apiKeyRoutes } from './routes/api-keys'
import { userGroupRoutes } from './routes/user-groups'
import { accountRoutes } from './routes/account'
import { tenantRoutes } from './routes/tenants'
import { auditRoutes } from './routes/audit'
import { notificationRoutes } from './routes/notifications'
import { sseRoutes } from './routes/sse'
import { knowledgeRoutes } from './routes/knowledge'
import { assetRoutes } from './routes/assets'
import { approvalRoutes } from './routes/approvals'
import { itsmRoutes } from './routes/itsm'
import { playbookRoutes } from './routes/playbooks'
import { favoriteRoutes } from './routes/favorites'
import { templateRoutes } from './routes/templates'
import { docsRoutes } from './routes/docs'
import { licenseRoutes } from './routes/license'
import { releaseRoutes } from './routes/release'
import { socRoutes } from './services/soc'
import { oncallRoutes } from './routes/oncall'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const CORE_ROUTES: ReadonlyArray<readonly [prefix: string, routes: Hono<any>]> = [
  ['/auth', authRoutes], // 登录/注册/登出/me
  ['/account', accountRoutes], // 密码修改 + 2FA
  ['/tickets', ticketRoutes],
  ['/tickets', ticketEscalationRoutes], // POST /tickets/:id/escalate 手动升级（自带鉴权）
  ['/alerts', alertRoutes],
  ['/alert-policies', alertPolicyRoutes], // 维护窗口 / 静默 / 建单阈值（读 SOC 角色，写见路由内）
  ['/users', userRoutes],
  ['/user-groups', userGroupRoutes], // 用户组配置(SOC_MANAGER|OPS_ADMIN + EE)
  ['/dashboard', dashboardRoutes],
  ['/health', healthRoutes],
  ['/metrics', metricsRoutes], // Prometheus 抓取（未设 METRICS_TOKEN 时 404）
  ['/configs', configRoutes],
  ['/recurring-tickets', recurringTicketRoutes], // 周期工单/巡检排期(SOC_MANAGER|OPS_ADMIN)
  ['/inbound-mailboxes', inboundMailboxRoutes], // 邮件建单的收件箱配置(OPS_ADMIN)
  // 公告读侧对所有登录角色开放(含报单人)、写侧 SOC_MANAGER|OPS_ADMIN。
  // 报单人的只读放行在 middleware/reporter-guard.ts 的 REPORTER_READONLY_PREFIXES,
  // 那张表按方法判 —— 以后有人加写路由忘了挂 requireRoles,报单人仍然进不来。
  ['/announcements', announcementRoutes],
  ['/notification-templates', notificationTemplateRoutes], // 通知模板(SOC_MANAGER|OPS_ADMIN)
  ['/open', openRoutes],
  ['/api-keys', apiKeyRoutes], // API Key 管理(OPS_ADMIN + EE)
  ['/tenants', tenantRoutes],
  ['/audit-logs', auditRoutes],
  ['/notifications', notificationRoutes],
  ['/sse', sseRoutes],
  ['/knowledge', knowledgeRoutes],
  ['/assets', assetRoutes], // 资产台账 / CMDB(SOC_MANAGER|OPS_ADMIN 写 + EE)
  ['/approvals', approvalRoutes], // 审批流(发起对所有人开放,批由步骤上的人/角色决定)
  ['/itsm', itsmRoutes], // 问题管理与变更管理(读需登录,写需 L3+)
  ['/playbooks', playbookRoutes],
  ['/favorites', favoriteRoutes],
  ['/templates', templateRoutes],
  ['/docs', docsRoutes],
  ['/admin/license', licenseRoutes], // 许可证只读视图(OPS_ADMIN)；激活 / 解绑在 ee
  ['/admin/release', releaseRoutes], // P2 在线更新(OPS_ADMIN)
  ['/soc', socRoutes], // AI 值班助手：Telegram / 调查 / 连接器 / 处置
  ['/oncall', oncallRoutes], // 值班排班 / 呼叫 / 交接班（读：内部角色；排班写：SOC_MANAGER|OPS_ADMIN）
]
