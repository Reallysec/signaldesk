// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from 'vitest'

import { HAS_SERVER_EE } from '../helpers/ee'

/**
 * 报单人门禁的守护测试：把真实挂载表（server/route-table.ts + server/ee/route-table.ts，index.ts 与 ee 都按它挂）
 * 里的每一条接口喂给门禁（:param 代入任意值），断言报单人能用的恰好是约定的那些。
 *
 * why：门禁按路径正则判定，工单前缀下新增一条「看起来像 /:id」的静态路由（如 /export、/facets）
 * 就会被详情规则误放行 —— 这两个都真出过。逐条跑全部真实路由，新增路由时这里会先红。
 */
process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

vi.mock('../../server/lib/queue', () => {
  const fake = { add: vi.fn(), upsertJobScheduler: vi.fn(), removeJobScheduler: vi.fn() }
  const names = [
    'slaAttachQueue', 'slaCheckQueue', 'escalationCheckQueue', 'notificationQueue', 'aiTriageQueue', 'ldapSyncQueue',
    'retentionQueue', 'automationQueue', 'reportQueue', 'inboundMailQueue', 'recurringTicketQueue',
  ]
  return Object.fromEntries(names.map((n) => [n, fake]))
})

const { assertReporterAllowed } = await import('../../server/middleware/reporter-guard')
const { CORE_ROUTES } = await import('../../server/route-table')
// 社区版源码不带 server/ee/，只测核心挂载表
const EE_ROUTES: typeof CORE_ROUTES = HAS_SERVER_EE ? (await import('../../server/ee/route-table')).EE_ROUTES : []

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']

/**
 * 某个挂载点下的真实接口，形如 `GET /api/tickets/:id`。
 *
 * use() 挂的中间件与 app.all() 注册的接口在路由表里都是 method=ALL，结构上分不开，按用途区分：
 *  - 路径以 * 结尾的是前缀中间件（auth、限流……），跳过；
 *  - 同一路径上另有具体方法的路由（如 use('/signup', 限流) + post('/signup')），这条 ALL 是那条接口的中间件，跳过；
 *  - 其余的 ALL 是真接口（app.all），展开成每个方法分别判定
 */
function endpoints(prefix: string, app: any): string[] {
  const out = new Set<string>()
  const routes = app.routes as Array<{ method: string; path: string }>
  const concretePaths = new Set(routes.filter((r) => r.method !== 'ALL').map((r) => r.path))
  for (const r of routes) {
    if (r.method === 'ALL' && (r.path.endsWith('*') || concretePaths.has(r.path))) continue
    const path = `/api${prefix}${r.path === '/' ? '' : r.path}`
    for (const m of r.method === 'ALL' ? METHODS : [r.method]) out.add(`${m} ${path}`)
  }
  return [...out]
}

function reporterAllowed(endpoint: string): boolean {
  const [method, path] = endpoint.split(' ')
  try {
    assertReporterAllowed({ role: 'CUSTOMER_USER' }, path.replace(/:[A-Za-z_]+/g, 'x1'), method)
    return true
  } catch {
    return false
  }
}

const ALL_ENDPOINTS = [...CORE_ROUTES, ...EE_ROUTES].flatMap(([prefix, app]) => endpoints(prefix, app))
const allowed = [...new Set(ALL_ENDPOINTS.filter(reporterAllowed))].sort()

describe('报单人门禁 × 全部真实挂载的路由', () => {
  it('挂载表读得到（防止表被清空时守护测试空跑通过）', () => {
    expect(ALL_ENDPOINTS.length).toBeGreaterThan(100)
    if (HAS_SERVER_EE) expect(ALL_ENDPOINTS).toContain('POST /api/tickets/:id/escalate')
  })

  it('/api/tickets（含 ee 挂上来的）：只放行列表、详情、提单、留言', () => {
    expect(allowed.filter((e) => e.includes(' /api/tickets'))).toEqual([
      'GET /api/tickets',
      'GET /api/tickets/:id',
      'POST /api/tickets',
      'POST /api/tickets/:id/comments',
    ])
  })

  it('/api/templates：只读，外加门户目录计数；/api/announcements：只读', () => {
    expect(allowed.filter((e) => e.includes(' /api/templates'))).toEqual(
      [...ALL_ENDPOINTS.filter((e) => e.startsWith('GET /api/templates')), 'POST /api/templates/:id/use'].sort()
    )
    expect(allowed.filter((e) => e.includes(' /api/announcements'))).toEqual(
      ALL_ENDPOINTS.filter((e) => e.startsWith('GET /api/announcements')).sort()
    )
  })

  /*
   * 报单人能调到的全部接口。整前缀开放的（自己的账号、自己的站内信、实时推送）由路由内部各自按 userId 收窄；
   * 清单钉在这里 —— 新增一条要显式更新，提醒 review 它对报单人是否安全。
   */
  it('报单人可调用的接口全集（新增需显式确认）', () => {
    expect(allowed).toMatchInlineSnapshot(`
      [
        "DELETE /api/notifications/:id",
        "GET /api/announcements",
        "GET /api/announcements/manage",
        "GET /api/auth/avatars/:filename",
        "GET /api/auth/me",
        "GET /api/auth/public-config",
        "GET /api/health",
        "GET /api/health/ready",
        "GET /api/notifications",
        "GET /api/notifications/unread-count",
        "GET /api/sse/events",
        "GET /api/templates",
        "GET /api/tickets",
        "GET /api/tickets/:id",
        "PATCH /api/auth/me",
        "PATCH /api/notifications/:id/read",
        "PATCH /api/notifications/read-all",
        "POST /api/account/2fa/disable",
        "POST /api/account/2fa/enable",
        "POST /api/account/2fa/setup",
        "POST /api/account/2fa/verify",
        "POST /api/account/change-password",
        "POST /api/auth/2fa/challenge",
        "POST /api/auth/forgot-password",
        "POST /api/auth/me/avatar",
        "POST /api/auth/refresh",
        "POST /api/auth/reset-password",
        "POST /api/auth/signin",
        "POST /api/auth/signout",
        "POST /api/auth/signup",
        "POST /api/templates/:id/use",
        "POST /api/tickets",
        "POST /api/tickets/:id/comments",
      ]
    `)
  })
})
