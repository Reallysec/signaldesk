// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

/**
 * 站内公告的回归测试。
 *
 * 重点全在**可见性判定**上：它同时是展示逻辑和访问控制（未生效 / 已过期 /
 * 不对本角色开放的公告，任何角色都不该拿到）。三个条件各自的边界都钉在这里，
 * 因为判错的症状是「少弹一条公告」或「多给一个角色看见一条内部通知」——
 * 前者没人报，后者没人当场发现。
 *
 * 另外钉住报单人门禁：/api/announcements 是第一条对 CUSTOMER_USER 开放的
 * 非工单读路径，只读这件事必须由门禁本身保证，而不是靠写路由记得挂 requireRoles。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

vi.mock('../../server/lib/queue', () => {
  const fake = {
    add: vi.fn(async () => ({ id: 'job' })),
    upsertJobScheduler: vi.fn(async () => ({})),
    removeJobScheduler: vi.fn(async () => true),
  }
  return {
    slaAttachQueue: fake, slaCheckQueue: fake, notificationQueue: fake,
    aiTriageQueue: fake, ldapSyncQueue: fake, retentionQueue: fake,
    automationQueue: fake, reportQueue: fake,
  }
})

let authTenantId = ''
let authRole = 'OPS_ADMIN'
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', authTenantId)
    c.set('user', { userId: 'test-user', name: 'Tester', role: authRole, tenantId: authTenantId })
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const { visibleWhere } = await import('../../server/services/announcement')
const { isReporterAllowedPath, isReporterReadonlyPath, assertReporterAllowed } = await import(
  '../../server/middleware/reporter-guard'
)

// ============================ 纯函数层 ============================

describe('可见性 where 子句', () => {
  const now = new Date('2026-01-01T00:00:00.000Z')
  const w = visibleWhere('t1', 'L1_ANALYST', now) as any

  it('永远带 tenantId', () => {
    expect(w.tenantId).toBe('t1')
  })

  it('发布时间用 lte —— 到点那一刻就该可见', () => {
    expect(w.publishAt).toEqual({ lte: now })
  })

  it('过期用 gt，且 null 视为永不过期', () => {
    expect(w.AND[0]).toEqual({ OR: [{ expireAt: null }, { expireAt: { gt: now } }] })
  })

  it('角色：空数组=全员，否则必须包含当前角色', () => {
    expect(w.AND[1]).toEqual({
      OR: [{ audienceRoles: { isEmpty: true } }, { audienceRoles: { has: 'L1_ANALYST' } }],
    })
  })
})

describe('报单人门禁', () => {
  it('公告读路径对报单人开放', () => {
    expect(isReporterAllowedPath('/api/announcements')).toBe(true)
    expect(isReporterAllowedPath('/api/announcements/abc')).toBe(true)
    expect(() => assertReporterAllowed({ role: 'CUSTOMER_USER' }, '/api/announcements', 'GET'))
      .not.toThrow()
  })

  it('写方法一律拒绝 —— 不依赖路由自己挂 requireRoles', () => {
    expect(isReporterReadonlyPath('/api/announcements')).toBe(true)
    for (const m of ['POST', 'PATCH', 'DELETE']) {
      expect(() =>
        assertReporterAllowed({ role: 'CUSTOMER_USER' }, '/api/announcements/abc', m)
      ).toThrow()
    }
  })

  it('前缀不能误伤相邻路径', () => {
    expect(isReporterAllowedPath('/api/announcements-admin')).toBe(false)
  })

  it('非报单人不受影响', () => {
    expect(() =>
      assertReporterAllowed({ role: 'SOC_MANAGER' }, '/api/announcements', 'POST')
    ).not.toThrow()
  })
})

// ============================ 真库层 ============================

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

let prisma: any
let listVisibleAnnouncements: any
let listAllAnnouncements: any
let updateAnnouncement: any
let deleteAnnouncement: any
let announcementRoutes: any
let tenantId = ''
let otherTenantId = ''
const ids: Record<string, string> = {}

const NOW = new Date()
const past = (min: number) => new Date(NOW.getTime() - min * 60_000)
const future = (min: number) => new Date(NOW.getTime() + min * 60_000)

async function mk(tid: string, title: string, extra: any = {}) {
  const a = await prisma.announcement.create({
    data: { tenantId: tid, title, content: title + ' body', ...extra },
    select: { id: true },
  })
  return a.id
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ listVisibleAnnouncements, listAllAnnouncements, updateAnnouncement, deleteAnnouncement } =
    await import('../../server/services/announcement'))
  ;({ announcementRoutes } = await import('../../server/routes/announcements'))

  const t = await prisma.tenant.create({ data: { name: 'an-test ' + Date.now() }, select: { id: true } })
  tenantId = t.id
  authTenantId = tenantId
  const o = await prisma.tenant.create({ data: { name: 'an-other ' + Date.now() }, select: { id: true } })
  otherTenantId = o.id

  ids.live = await mk(tenantId, 'live-all', { publishAt: past(60) })
  ids.future = await mk(tenantId, 'not-yet', { publishAt: future(60) })
  ids.expired = await mk(tenantId, 'expired', { publishAt: past(120), expireAt: past(60) })
  ids.expiring = await mk(tenantId, 'expiring-soon', { publishAt: past(60), expireAt: future(60) })
  ids.mgrOnly = await mk(tenantId, 'managers-only', {
    publishAt: past(60), audienceRoles: ['SOC_MANAGER', 'OPS_ADMIN'], level: 'CRITICAL',
  })
  ids.reporter = await mk(tenantId, 'portal-notice', {
    publishAt: past(60), audienceRoles: ['CUSTOMER_USER'],
  })
  ids.other = await mk(otherTenantId, 'other-tenant', { publishAt: past(60) })
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  for (const tid of [tenantId, otherTenantId]) {
    await prisma.announcement.deleteMany({ where: { tenantId: tid } })
    await prisma.tenant.delete({ where: { id: tid } }).catch(() => {})
  }
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('可见性（真库）', () => {
  const titles = async (role: string) =>
    (await listVisibleAnnouncements(tenantId, role)).map((a: any) => a.title).sort()

  it('全员公告对任何角色可见；未发布与已过期的都不出现', async () => {
    const got = await titles('L1_ANALYST')
    expect(got).toContain('live-all')
    expect(got).toContain('expiring-soon')
    expect(got).not.toContain('not-yet')
    expect(got).not.toContain('expired')
  })

  it('角色定向公告只给列出的角色', async () => {
    expect(await titles('L1_ANALYST')).not.toContain('managers-only')
    expect(await titles('SOC_MANAGER')).toContain('managers-only')
  })

  it('报单人能看到点名给他的公告，看不到内部的', async () => {
    const got = await titles('CUSTOMER_USER')
    expect(got).toContain('portal-notice')
    expect(got).toContain('live-all') // 全员公告同样包含报单人
    expect(got).not.toContain('managers-only')
  })

  it('过期边界：expireAt 到点即不可见（gt 而非 gte）', async () => {
    const at = await listVisibleAnnouncements(tenantId, 'OPS_ADMIN', future(60))
    expect(at.map((a: any) => a.title)).not.toContain('expiring-soon')
  })

  it('发布边界：publishAt 那一刻起可见', async () => {
    const at = await listVisibleAnnouncements(tenantId, 'OPS_ADMIN', future(60))
    expect(at.map((a: any) => a.title)).toContain('not-yet')
  })

  it('别的租户的公告不会串过来', async () => {
    for (const role of ['OPS_ADMIN', 'CUSTOMER_USER']) {
      expect(await titles(role)).not.toContain('other-tenant')
    }
    // 管理端列表同样按租户隔离
    const all = await listAllAnnouncements(tenantId)
    expect(all.map((a: any) => a.title)).not.toContain('other-tenant')
  })

  it('管理端列表包含未生效与已过期的，否则管不了', async () => {
    const all = (await listAllAnnouncements(tenantId)).map((a: any) => a.title)
    expect(all).toEqual(expect.arrayContaining(['not-yet', 'expired']))
  })

  it('跨租户改删是 no-op（返回 null，不是改到别人家）', async () => {
    expect(await updateAnnouncement(tenantId, ids.other, { title: 'hijacked' })).toBeNull()
    expect(await deleteAnnouncement(tenantId, ids.other)).toBeNull()
    const victim = await prisma.announcement.findUnique({ where: { id: ids.other } })
    expect(victim.title).toBe('other-tenant')
  })
})

describe.skipIf(!hasDb)('路由', () => {
  it('GET / 只返回当前角色此刻可见的公告', async () => {
    authRole = 'L1_ANALYST'
    const res = await announcementRoutes.request('/')
    const body = await res.json()
    const got = body.data.map((a: any) => a.title)
    expect(got).toContain('live-all')
    expect(got).not.toContain('managers-only')
    expect(got).not.toContain('not-yet')
  })

  it('POST 创建后立即出现在可见列表里', async () => {
    authRole = 'OPS_ADMIN'
    const res = await announcementRoutes.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'fresh', content: 'hello', level: 'WARNING' }),
    })
    expect(res.status).toBe(201)
    const created = (await res.json()).data
    expect(created.audienceRoles).toEqual([])

    const list = await announcementRoutes.request('/')
    expect((await list.json()).data.map((a: any) => a.title)).toContain('fresh')

    const del = await announcementRoutes.request(`/${created.id}`, { method: 'DELETE' })
    expect(del.status).toBe(200)
  })

  it('改/删不存在的公告返回 404', async () => {
    authRole = 'OPS_ADMIN'
    const res = await announcementRoutes.request('/no-such-id', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'x' }),
    })
    expect(res.status).toBe(404)
  })
})
