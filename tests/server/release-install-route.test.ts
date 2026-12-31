// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'

/**
 * POST/GET /api/admin/release/install —— 一键安装转发给 updater 侧车。
 *
 * 钉住:仅管理员(沿用 release 路由的 requireRoles('OPS_ADMIN'))、版本必须等于暂存版本、
 * updater 不可用时 503(页面退回手动提示)、进行中幂等不重复触发、真正触发时写审计,
 * 以及 UPDATER_TOKEN 只出现在发给 updater 的 Authorization 头里,不进响应、不进审计。
 * updater 用 stub 的 fetch 模拟,services/updater 走真实代码。
 */
process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'
const TOKEN = 'u'.repeat(64)

let role = 'OPS_ADMIN'
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: () => Promise<void>) => {
    c.set('user', { userId: 'u1', name: 'Admin', email: 'admin@example.com', tenantId: 't1', role })
    c.set('tenantId', 't1')
    await next()
  },
  requireRoles:
    (...roles: string[]) =>
    async (_c: unknown, next: () => Promise<void>) => {
      if (!roles.includes(role)) throw new HTTPException(403, { message: 'forbidden' })
      await next()
    },
}))

let staged: string | null = '9.9.9'
vi.mock('../../server/services/license', () => ({
  checkForUpdateNow: async () => null,
  getLicenseState: () => ({ mode: 'unlicensed', status: 'COMMUNITY' }),
  getReleaseOffer: () => null,
  isUpdateCheckEnabled: () => true,
  getReleaseStore: () => ({
    status: async () => ({ running_version: '1.2.5', staged_version: staged, artifacts: [], staged_at: null }),
  }),
}))

let history: any[] = []
const audits: any[] = []
const reconciled = vi.fn(async () => 'settled')
vi.mock('../../server/services/update-history', () => ({
  safeReconcile: reconciled,
  getUpdateHistory: async () => ({ records: history, recent: [] }),
  getUpdateNotice: async () => null,
  acknowledgeUpdateNotice: async () => {},
}))
vi.mock('../../server/services/audit', () => ({ writeAuditLog: (e: unknown) => audits.push(e) }))


type Call = { url: string; init: RequestInit }
let calls: Call[]
let updaterStatus: { code: number; body: any }
let installReply: { code: number; body: any }

let app: Hono
beforeAll(async () => {
  const { releaseRoutes } = await import('../../server/routes/release')
  app = new Hono()
  app.route('/admin/release', releaseRoutes)
  app.onError((err, c) =>
    err instanceof HTTPException ? c.json({ error: err.message }, err.status) : c.json({ error: 'x' }, 500)
  )
})

beforeEach(() => {
  role = 'OPS_ADMIN'
  staged = '9.9.9'
  audits.length = 0
  calls = []
  process.env.UPDATER_TOKEN = TOKEN
  updaterStatus = { code: 200, body: { updater_version: 3, busy: false, install: null } }
  installReply = { code: 202, body: { accepted: true, install: { state: 'queued', version: '9.9.9' } } }
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    const r = url.endsWith('/status') ? updaterStatus : installReply
    return new Response(JSON.stringify(r.body), { status: r.code })
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  delete process.env.UPDATER_TOKEN
})

const install = (body: unknown) =>
  app.request('/admin/release/install', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

describe('更新记录与提示接口', () => {
  it.each([
    ['GET', '/admin/release/history'],
    ['GET', '/admin/release/notice'],
    ['POST', '/admin/release/notice/ack'],
  ])('%s %s:仅 OPS_ADMIN', async (method, path) => {
    expect((await app.request(path, { method })).status).toBe(200)
    role = 'SOC_ANALYST'
    expect((await app.request(path, { method })).status).toBe(403)
  })
})

describe('POST /admin/release/install', () => {
  it('非管理员:403,不碰 updater', async () => {
    role = 'AGENT'
    expect((await install({ version: '9.9.9' })).status).toBe(403)
    expect(calls).toHaveLength(0)
  })

  it.each([[{}], [{ version: 'latest' }], [{ version: '9.9.9', image: 'evil:latest' }]])('参数不合法 %j:400', async (body) => {
    expect((await install(body)).status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  it('版本与暂存版本不符:409', async () => {
    const res = await install({ version: '9.9.8' })
    expect(res.status).toBe(409)
    expect(calls).toHaveLength(0)
  })

  it('没有暂存版本:409', async () => {
    staged = null
    expect((await install({ version: '9.9.9' })).status).toBe(409)
  })

  it('暂存版本不比运行版本新:409', async () => {
    staged = '1.0.0'
    expect((await install({ version: '1.0.0' })).status).toBe(409)
  })

  it('updater 未配置令牌:503,页面退回手动提示', async () => {
    delete process.env.UPDATER_TOKEN
    const res = await install({ version: '9.9.9' })
    expect(res.status).toBe(503)
    expect(((await res.json()) as any).error).toMatch(/rst-update\.sh/)
    expect(calls).toHaveLength(0)
  })

  it('updater 连不上:503', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new Error('ECONNREFUSED')
    })
    expect((await install({ version: '9.9.9' })).status).toBe(503)
  })

  it('成功:带令牌转发 {version, requestedBy},写审计,令牌不进响应与审计', async () => {
    const res = await install({ version: '9.9.9' })
    expect(res.status).toBe(202)
    const text = await res.text()
    expect(JSON.parse(text)).toMatchObject({ accepted: true, install: { state: 'queued' } })
    expect(text).not.toContain(TOKEN)

    const post = calls.find((c) => c.url.endsWith('/install'))!
    expect(post.url).toBe('http://updater:8080/install')
    expect((post.init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`)
    expect(JSON.parse(post.init.body as string)).toEqual({ version: '9.9.9', requestedBy: 'admin@example.com' })

    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({ tenantId: 't1', userId: 'u1', type: 'SYSTEM_UPDATE', resourceId: '9.9.9' })
    expect(JSON.stringify(audits)).not.toContain(TOKEN)
  })

  it('进行中重复点击:幂等返回当前进度,不再发 POST,不重复审计', async () => {
    updaterStatus = { code: 200, body: { updater_version: 3, busy: true, install: { state: 'installing', version: '9.9.9' } } }
    const res = await install({ version: '9.9.9' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ accepted: false, install: { state: 'installing' } })
    expect(calls.some((c) => c.url.endsWith('/install'))).toBe(false)
    expect(audits).toHaveLength(0)
  })

  it('状态文件停在 installing 但 updater 并没在装(busy=false):照常转发,不被陈旧状态卡死', async () => {
    updaterStatus = { code: 200, body: { updater_version: 3, busy: false, install: { state: 'installing', version: '9.9.9' } } }
    const res = await install({ version: '9.9.9' })
    expect(res.status).toBe(202)
    expect(calls.some((c) => c.url.endsWith('/install'))).toBe(true)
  })

  it('updater 返回 busy(并发点击竞态):200 accepted=false,不审计', async () => {
    installReply = { code: 200, body: { accepted: false, busy: true, install: { state: 'verifying' } } }
    const res = await install({ version: '9.9.9' })
    expect(res.status).toBe(200)
    expect(audits).toHaveLength(0)
  })

  it('updater 令牌不对:503', async () => {
    updaterStatus = { code: 401, body: { error: 'unauthorized' } }
    expect((await install({ version: '9.9.9' })).status).toBe(503)
  })
})

describe('GET /admin/release/install', () => {
  it('updater 可用:返回进度与运行版本,只挑已知字段', async () => {
    updaterStatus = {
      code: 200,
      body: {
        updater_version: 3,
        busy: false,
        install: { state: 'healthy', version: '9.9.9', log: ['a', 1, 'b'], secret: 'x' },
      },
    }
    const res = await app.request('/admin/release/install')
    expect(res.status).toBe(200)
    const body = (await res.json()) as any
    expect(body.updater).toEqual({ available: true, updaterVersion: 3, busy: false })
    expect(body.install).toMatchObject({ state: 'healthy', version: '9.9.9', log: ['a', 'b'] })
    expect(body.install.secret).toBeUndefined()
    expect(body.staged_version).toBe('9.9.9')
    expect(typeof body.running_version).toBe('string')
  })

  it('updater 不可用:available=false + 原因,install 为空', async () => {
    delete process.env.UPDATER_TOKEN
    const body = (await (await app.request('/admin/release/install')).json()) as any
    expect(body.updater).toEqual({ available: false, reason: 'not_configured' })
    expect(body.install).toBeNull()
  })

  it('非管理员:403', async () => {
    role = 'AGENT'
    expect((await app.request('/admin/release/install')).status).toBe(403)
  })
})

describe('安装进度按请求语言显示', () => {
  const running = { state: 'installing', version: '9.9.9', message: '安装 9.9.9' }
  const get = async (lang: string) =>
    ((await (await app.request('/admin/release/install', { headers: { cookie: `app-language=${lang}` } })).json()) as any)
      .install.message

  it('英文界面给英文，中文界面给原文', async () => {
    updaterStatus = { code: 200, body: { updater_version: 3, busy: true, install: running } }
    expect(await get('en')).toBe('Installing 9.9.9')
    expect(await get('zh')).toBe('安装 9.9.9')
  })

  it('更新记录里已存的中文原因也翻', async () => {
    history = [{ id: 'r1', message: 'docker load 失败;当前安装原封不动' }, { id: 'r2', message: null }]
    const res = await app.request('/admin/release/history', { headers: { cookie: 'app-language=en' } })
    expect(((await res.json()) as any).records).toEqual([
      { id: 'r1', message: 'docker load failed. The current install is unchanged' },
      { id: 'r2', message: null },
    ])
  })
})
