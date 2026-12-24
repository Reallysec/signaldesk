// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { Context, Next } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { isDemoMode } from '../lib/demo'

/**
 * 演示模式下放行的写接口，其余写请求一律 403。
 *
 * why 用白名单：访客共用一个账号，改口令、开 2FA、配外发渠道、在线更新、上传文件，
 * 任何一条漏掉都会影响后来的人或让演示机往外发请求。以后新增的写接口默认就是拦住的。
 *
 * why 不放行删除工单 / 告警 / 知识：数据每天才重置一次，删空了当天的演示就没内容可看。
 */
export const DEMO_ALLOWED_WRITES: readonly string[] = [
  // 会话
  'POST /api/auth/signin',
  'POST /api/auth/signout',
  'POST /api/auth/refresh',
  // 工单处置
  'POST /api/tickets',
  'PATCH /api/tickets/:id',
  'PATCH /api/tickets/:id/status',
  'POST /api/tickets/bulk',
  'POST /api/tickets/:id/escalate',
  'POST /api/tickets/:id/comments',
  'POST /api/tickets/:id/playbook',
  'PATCH /api/tickets/:id/playbook/step',
  'DELETE /api/tickets/:id/playbook',
  'POST /api/tickets/:id/worklogs',
  'PATCH /api/tickets/:id/worklogs/:worklogId',
  'DELETE /api/tickets/:id/worklogs/:worklogId',
  'POST /api/tickets/:id/watchers',
  'DELETE /api/tickets/:id/watchers/:userId',
  'POST /api/tickets/:id/relations',
  'DELETE /api/tickets/:id/relations/:relationId',
  // AI（用量由企业版的每日额度封顶）
  'POST /api/tickets/:id/re-triage',
  'POST /api/tickets/:id/ai-analyze',
  'POST /api/tickets/:id/closing-report',
  // 告警
  'PATCH /api/alerts/:id',
  'POST /api/alerts/bulk',
  // 审批
  'POST /api/approvals',
  'POST /api/approvals/:id/steps/:stepIndex/decide',
  'POST /api/approvals/:id/cancel',
  // 问题与变更
  'POST /api/itsm/problems',
  'PATCH /api/itsm/problems/:id',
  'PATCH /api/itsm/problems/:id/status',
  'POST /api/itsm/changes',
  'PATCH /api/itsm/changes/:id',
  'PATCH /api/itsm/changes/:id/status',
  // 值班：确认呼叫与交接班
  'POST /api/oncall/pages/ack-mine',
  'POST /api/oncall/pages/:id/ack',
  'PATCH /api/oncall/handovers/:id',
  'POST /api/oncall/handovers/:id/submit',
  'POST /api/oncall/handovers/:id/accept',
  // 个人收藏、通知、反馈
  'POST /api/favorites',
  'DELETE /api/favorites/:type/:targetId',
  'PATCH /api/notifications/:id/read',
  'PATCH /api/notifications/read-all',
  'POST /api/knowledge/:id/feedback',
  'POST /api/playbooks/:id/use',
  'POST /api/templates/:id/use',
]

const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS'])

const ALLOWED = DEMO_ALLOWED_WRITES.map(
  (entry) => new RegExp(`^${entry.replace(/:[A-Za-z]+/g, '[^/]+')}$`)
)

export function demoAllows(method: string, path: string): boolean {
  if (READ_METHODS.has(method)) return true
  return ALLOWED.some((pattern) => pattern.test(`${method} ${path}`))
}

export const demoGuard = () => async (c: Context, next: Next) => {
  if (isDemoMode() && !demoAllows(c.req.method, c.req.path)) {
    throw new HTTPException(403, { message: '演示环境不支持此操作' })
  }
  return next()
}
