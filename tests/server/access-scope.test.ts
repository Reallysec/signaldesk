// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { purgeAuditLogs } from '../helpers/audit-log'

/**
 * 记录级可见范围（5-3）的回归测试。
 *
 * 这一项的头号风险不是「收得不够紧」，是**收错了把现有工作方式打断**。
 * 所以第一组用例专门钉「默认配置下行为与改动前逐字相同」——
 * 那是这次改动能不能安全上线的唯一前提。
 *
 * 其次才是收紧本身：开了 GROUP 之后谁看得到什么、管理层为什么必须豁免、
 * 报单人为什么不能被租户配置放宽。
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
let authUser: any = { userId: 'u', name: 'U', role: 'OPS_ADMIN', assignmentGroups: [] }
vi.mock('../../server/middleware/auth', async () => {
  const { assertReporterAllowed } = await import('../../server/middleware/reporter-guard')
  return {
    auth: () => async (c: any, next: any) => {
      const user = { ...authUser, tenantId: authTenantId }
      assertReporterAllowed(user, c.req.path, c.req.method)
      c.set('tenantId', authTenantId)
      c.set('user', user)
      await next()
    },
    requireRoles: () => async (_c: any, next: any) => next(),
  }
})

const { resolveTicketScope, scopeToTicketWhere, scopeToTicketSql, buildTicketScopeWhere } = await import(
  '../../server/services/access-scope'
)

// ============================ 纯函数层 ============================

const analyst = { userId: 'a1', role: 'L1_ANALYST', assignmentGroups: ['l1-triage'] }
const manager = { userId: 'm1', role: 'SOC_MANAGER', assignmentGroups: ['soc-team'] }
const admin = { userId: 'ad1', role: 'OPS_ADMIN', assignmentGroups: [] }
const customer = { userId: 'c1', role: 'CUSTOMER_USER', assignmentGroups: [] }

describe('范围解析', () => {
  it('默认（未配置 / TENANT）下，所有内部角色都是全租户 —— 与改动前一致', () => {
    for (const v of [undefined, null, 'TENANT']) {
      expect(resolveTicketScope(analyst, v)).toBe('TENANT')
      expect(resolveTicketScope(manager, v)).toBe('TENANT')
      expect(resolveTicketScope(admin, v)).toBe('TENANT')
    }
  })

  it('非法值回落到 TENANT，而不是把人锁死在空视图里', () => {
    expect(resolveTicketScope(analyst, 'group')).toBe('TENANT') // 大小写不对
    expect(resolveTicketScope(analyst, 'OWN')).toBe('TENANT') // 不是合法取值
    expect(resolveTicketScope(analyst, '')).toBe('TENANT')
  })

  it('开了 GROUP：分析师收窄，管理层豁免', () => {
    expect(resolveTicketScope(analyst, 'GROUP')).toBe('GROUP')
    expect(resolveTicketScope(manager, 'GROUP')).toBe('TENANT')
    expect(resolveTicketScope(admin, 'GROUP')).toBe('TENANT')
  })

  it('报单人恒为 OWN —— 租户配置放宽不了它', () => {
    for (const v of [undefined, 'TENANT', 'GROUP', '乱写']) {
      expect(resolveTicketScope(customer, v)).toBe('OWN')
    }
  })
})

describe('范围翻成 where', () => {
  it('TENANT 不加任何条件', () => {
    expect(scopeToTicketWhere('TENANT', analyst)).toEqual({})
  })

  it('OWN 只按创建人', () => {
    expect(scopeToTicketWhere('OWN', customer)).toEqual({ createdById: 'c1' })
  })

  it('GROUP 是并集：本组的 + 指派给我的 + 我建的', () => {
    expect(scopeToTicketWhere('GROUP', analyst)).toEqual({
      OR: [
        { assigneeId: 'a1' },
        { createdById: 'a1' },
        { assignmentGroup: { in: ['l1-triage'] } },
      ],
    })
  })

  it('没进任何组的人在 GROUP 下只看与自己直接相关的', () => {
    expect(scopeToTicketWhere('GROUP', { userId: 'x', assignmentGroups: [] })).toEqual({
      OR: [{ assigneeId: 'x' }, { createdById: 'x' }],
    })
  })

  it('SQL 写法与 where 逐条对应，值走参数绑定', () => {
    expect(scopeToTicketSql('TENANT', analyst).sql).toBe('TRUE')
    const own = scopeToTicketSql('OWN', customer, 't')
    expect(own.text).toBe('t."createdById" = $1')
    expect(own.values).toEqual(['c1'])
    const grp = scopeToTicketSql('GROUP', analyst, 't')
    expect(grp.text).toBe('(t."assigneeId" = $1 OR t."createdById" = $2 OR t."assignmentGroup" IN ($3))')
    expect(grp.values).toEqual(['a1', 'a1', 'l1-triage'])
    expect(scopeToTicketSql('GROUP', { userId: 'x', assignmentGroups: [] }).values).toEqual(['x', 'x'])
  })

  it('buildTicketScopeWhere 把两步串起来', () => {
    expect(buildTicketScopeWhere(analyst, 'TENANT')).toEqual({})
    expect(buildTicketScopeWhere(analyst, 'GROUP')).toHaveProperty('OR')
  })
})

// ============================ 真库层 ============================

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let app: any
let tenantId = ''
const ids: Record<string, string> = {}

function asUser(userId: string, role: string, groups: string[]) {
  authUser = { userId, name: 'T', role, assignmentGroups: groups }
}

async function mkUser(name: string, role: string, groups: string[]) {
  const stamp = `${name}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  const u = await prisma.user.create({
    data: {
      tenantId, username: `as-${stamp}`, email: `as-${stamp}@test.local`,
      password: 'x', name, role: role as never, assignmentGroups: groups,
    },
    select: { id: true },
  })
  return u.id
}

async function mkTicket(title: string, extra: any = {}) {
  return (
    await prisma.ticket.create({
      data: {
        tenantId,
        ticketNumber: `TKT-AS-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
        title, description: 'x', priority: 'P3', source: 'API', status: 'NEW',
        ...extra,
      },
      select: { id: true },
    })
  ).id
}

async function setVisibility(v: string) {
  await prisma.tenant.update({ where: { id: tenantId }, data: { ticketVisibility: v } })
}

async function listIds() {
  const res = await app.request('/api/tickets?limit=100')
  expect(res.status).toBe(200)
  return (await res.json()).data.items.map((t: any) => t.id)
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  const { Hono } = await import('hono')
  const { errorHandler } = await import('../../server/middleware/error-handler')
  const { ticketRoutes } = await import('../../server/routes/tickets')

  app = new Hono()
  app.onError(errorHandler)
  app.route('/api/tickets', ticketRoutes)

  const t = await prisma.tenant.create({ data: { name: 'as-test ' + Date.now() }, select: { id: true } })
  tenantId = t.id
  authTenantId = tenantId

  ids.l1 = await mkUser('L1', 'L1_ANALYST', ['l1-triage'])
  ids.l2 = await mkUser('L2', 'L2_ANALYST', ['l2-investigation'])
  ids.mgr = await mkUser('Manager', 'SOC_MANAGER', ['soc-team'])

  ids.inL1Group = await mkTicket('L1 组的单', { assignmentGroup: 'l1-triage' })
  ids.inL2Group = await mkTicket('L2 组的单', { assignmentGroup: 'l2-investigation' })
  ids.assignedToL1 = await mkTicket('升到 L2 组但指派给 L1 的人', {
    assignmentGroup: 'l2-investigation',
    assigneeId: ids.l1,
  })
  ids.createdByL1 = await mkTicket('L1 自己建的，分派到别的组', {
    assignmentGroup: 'l2-investigation',
    createdById: ids.l1,
  })
  ids.unrelated = await mkTicket('跟 L1 完全无关的单', { assignmentGroup: 'ir-warroom' })
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  await prisma.ticketTimeline.deleteMany({ where: { ticket: { tenantId } } })
  await prisma.ticket.deleteMany({ where: { tenantId } })
  await purgeAuditLogs(prisma, { tenantId })
  await prisma.user.deleteMany({ where: { tenantId } })
  await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('默认配置行为不变（真库）', () => {
  it('TENANT 下 L1 看得到全部五张 —— 这是本次改动前的行为', async () => {
    await setVisibility('TENANT')
    asUser(ids.l1, 'L1_ANALYST', ['l1-triage'])
    const got = await listIds()
    expect(got).toEqual(
      expect.arrayContaining([
        ids.inL1Group, ids.inL2Group, ids.assignedToL1, ids.createdByL1, ids.unrelated,
      ])
    )
  })

  it('租户字段被写成非法值时，仍按 TENANT 放行（不会突然全空）', async () => {
    await setVisibility('随便写的值')
    asUser(ids.l1, 'L1_ANALYST', ['l1-triage'])
    expect((await listIds()).length).toBe(5)
    await setVisibility('TENANT')
  })
})

describe.skipIf(!hasDb)('开启 GROUP 后的收窄（真库）', () => {
  it('L1 看得到本组 + 指派给他的 + 他建的，看不到无关的', async () => {
    await setVisibility('GROUP')
    try {
      asUser(ids.l1, 'L1_ANALYST', ['l1-triage'])
      const got = await listIds()
      expect(got).toEqual(
        expect.arrayContaining([ids.inL1Group, ids.assignedToL1, ids.createdByL1])
      )
      expect(got).not.toContain(ids.unrelated)
      expect(got).not.toContain(ids.inL2Group)
    } finally {
      await setVisibility('TENANT')
    }
  })

  it('筛选参数盖不过范围：按别人的 assigneeId / createdById 筛，仍只出范围内的单', async () => {
    const hidden = await mkTicket('L2 的单', {
      assignmentGroup: 'l2-investigation', assigneeId: ids.l2, createdById: ids.l2,
    })
    await setVisibility('GROUP')
    try {
      asUser(ids.l1, 'L1_ANALYST', ['l1-triage'])
      for (const q of [`assigneeId=${ids.l2}`, `createdById=${ids.l2}`]) {
        const body = await (await app.request(`/api/tickets?limit=100&${q}`)).json()
        expect(body.data.items.map((t: any) => t.id)).not.toContain(hidden)
      }
    } finally {
      await setVisibility('TENANT')
      await prisma.ticketTimeline.deleteMany({ where: { ticketId: hidden } })
      await prisma.ticket.delete({ where: { id: hidden } })
    }
  })

  it('管理层豁免 —— 否则谁都看不到全局，运营当场瘫痪', async () => {
    await setVisibility('GROUP')
    try {
      asUser(ids.mgr, 'SOC_MANAGER', ['soc-team'])
      expect((await listIds()).length).toBe(5)
    } finally {
      await setVisibility('TENANT')
    }
  })

  it('详情与列表同一套范围：列表里没有的，按 id 直取也是 404', async () => {
    await setVisibility('GROUP')
    try {
      asUser(ids.l1, 'L1_ANALYST', ['l1-triage'])
      expect((await app.request(`/api/tickets/${ids.unrelated}`)).status).toBe(404)
      expect((await app.request(`/api/tickets/${ids.inL1Group}`)).status).toBe(200)
    } finally {
      await setVisibility('TENANT')
    }
  })

  it('看不到的单子也留不了言 —— 写路径不能绕过读范围', async () => {
    await setVisibility('GROUP')
    try {
      asUser(ids.l1, 'L1_ANALYST', ['l1-triage'])
      const res = await app.request(`/api/tickets/${ids.unrelated}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '插一脚' }),
      })
      expect(res.status).toBe(404)
    } finally {
      await setVisibility('TENANT')
    }
  })
})
