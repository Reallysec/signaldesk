// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { purgeAuditLogs } from '../helpers/audit-log'

/**
 * 真库集成：技能匹配的两处配置（成员的技能、规则的所需技能）能存能读。
 * 1.4.0 及以前接口静默丢掉 skillRequirements，技能匹配规则实际等于最低负载。
 *
 * 需要可达的 Postgres（TEST_DATABASE_URL 或 DATABASE_URL），否则整组跳过。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

let authTenantId = ''
let authUserId = ''
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', authTenantId)
    c.set('user', { userId: authUserId, stUserId: authUserId, name: 'Admin', role: 'OPS_ADMIN', tenantId: authTenantId })
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))
vi.mock('../../server/services/license', async (orig) => ({
  ...(await orig<typeof import('../../server/services/license')>()),
  hasFeature: () => true,
}))

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

let prisma: any
let app: any

const req = async (path: string, method = 'GET', body?: unknown) => {
  const res = await app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, data: res.ok ? (await res.json()).data : null }
}

describe.skipIf(!hasDb)('技能匹配的配置（真库）', () => {
  beforeAll(async () => {
    ;({ prisma } = await import('../../server/lib/prisma'))
    const { Hono } = await import('hono')
    const { configRoutes } = await import('../../server/routes/configs')
    const { userRoutes } = await import('../../server/routes/users')
    app = new Hono().route('/configs', configRoutes).route('/users', userRoutes)
    const stamp = `${Date.now()}`
    const tenant = await prisma.tenant.create({ data: { name: `skill-${stamp}`, displayName: 'skill' } })
    authTenantId = tenant.id
    const admin = await prisma.user.create({
      data: { tenantId: tenant.id, username: `a-${stamp}`, email: `a-${stamp}@example.com`, password: 'x', name: 'Admin', role: 'OPS_ADMIN' },
    })
    authUserId = admin.id
  })

  afterAll(async () => {
    if (!authTenantId) return
    await prisma.assignmentRule.deleteMany({ where: { tenantId: authTenantId } })
    await purgeAuditLogs(prisma, { tenantId: authTenantId })
    await prisma.user.deleteMany({ where: { tenantId: authTenantId } })
    await prisma.tenant.delete({ where: { id: authTenantId } })
  })

  it('成员技能：新建、修改、清空，列表与详情都读得到', async () => {
    const stamp = `${Date.now()}`
    const created = await req('/users', 'POST', {
      username: `s-${stamp}`, email: `s-${stamp}@example.com`, password: 'Passw0rd1', name: 'S', role: 'L1_ANALYST',
      skills: [' forensics ', 'Forensics', 'edr'],
    })
    expect(created.status).toBe(201)
    const id = created.data.id
    expect((await req(`/users/${id}`)).data.skills).toEqual(['forensics', 'edr'])

    await req(`/users/${id}`, 'PATCH', { name: 'S2' })
    const list = (await req('/users?limit=100')).data.items
    expect(list.find((u: any) => u.id === id).skills).toEqual(['forensics', 'edr'])

    await req(`/users/${id}`, 'PATCH', { skills: [] })
    expect((await req(`/users/${id}`)).data.skills).toEqual([])
  })

  it('只改名字时，旧的 { name, level } 技能原样保留，也不记成技能改动', async () => {
    const stamp = `${Date.now()}`
    const skills = [{ name: 'forensics', level: 'expert' }]
    const { id } = await prisma.user.create({
      data: { tenantId: authTenantId, username: `o-${stamp}`, email: `o-${stamp}@example.com`, password: 'x', name: 'O', role: 'L1_ANALYST', skills },
    })
    // 编辑表单会把读到的技能名一起带回来
    expect((await req(`/users/${id}`, 'PATCH', { name: 'O2', skills: ['forensics'] })).status).toBe(200)
    expect((await prisma.user.findUnique({ where: { id } })).skills).toEqual(skills)
    await vi.waitFor(async () => {
      const log = await prisma.auditLog.findFirst({ where: { tenantId: authTenantId, resourceId: id, type: 'USER_UPDATE' } })
      expect(log?.action).toBe('更新用户（name）')
    })
  })

  it('规则的所需技能能存能改；技能匹配不能没有技能', async () => {
    const base = { name: 'skill', strategy: 'SKILL_MATCH', targetGroup: 'g1' }
    expect((await req('/configs/assignment-rules', 'POST', base)).status).toBe(400)

    const created = await req('/configs/assignment-rules', 'POST', { ...base, skillRequirements: ['forensics'] })
    expect(created.status).toBe(201)
    const url = `/configs/assignment-rules/${created.data.id}`
    expect((await req('/configs/assignment-rules')).data[0].skillRequirements).toEqual(['forensics'])

    expect((await req(url, 'PATCH', { skillRequirements: [] })).status).toBe(400)
    expect((await req(url, 'PATCH', { skillRequirements: ['aws', 'iam'] })).status).toBe(200)
    // 不带技能的局部更新不能把已存的技能清掉
    expect((await req(url, 'PATCH', { name: 'renamed' })).status).toBe(200)
    expect((await req('/configs/assignment-rules')).data[0].skillRequirements).toEqual(['aws', 'iam'])
  })

  it('1.4.0 存下的空技能规则仍可停用；旧的对象写法读出来是技能名', async () => {
    const legacy = await prisma.assignmentRule.create({
      data: { tenantId: authTenantId, name: 'legacy', strategy: 'SKILL_MATCH', targetGroup: 'g1', priority: 99 },
    })
    const url = `/configs/assignment-rules/${legacy.id}`
    expect((await req(url, 'PATCH', { isActive: false })).status).toBe(200)
    // 换成技能匹配、或动到策略时，没有技能就拦下
    expect((await req(url, 'PATCH', { strategy: 'SKILL_MATCH' })).status).toBe(400)

    await prisma.assignmentRule.update({ where: { id: legacy.id }, data: { skillRequirements: [{ skill: 'aws', weight: 3 }] } })
    expect((await req('/configs/assignment-rules')).data[0].skillRequirements).toEqual(['aws'])
    expect((await req(url, 'PATCH', { name: 'legacy2' })).data.skillRequirements).toEqual(['aws'])
  })
})
