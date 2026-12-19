// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'

/**
 * UserGroup 实体（2-3）的回归测试。
 *
 * 纯函数层钉住组级闸门的边界（组未建档 = 放行，maxWip=0 = 不限，恰好到上限即拦），
 * 真库层验证组级在手量的统计口径与成员反查（成员真源是 User.assignmentGroups）。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const { checkGroupAssignable } = await import('../../server/services/user-group')

const cfg = {
  id: 'g1',
  name: 'l1-triage',
  type: 'ASSIGNMENT',
  managerId: null,
  skills: [] as string[],
  maxWip: 0,
  isActive: true,
  availableForAssignment: true,
}

describe('组级派工闸门', () => {
  it('组未建档 → 放行（保持启用实体前的行为）', () => {
    expect(checkGroupAssignable(null, 999)).toBeNull()
  })

  it('maxWip = 0 表示不限 —— 迁移出来的组默认就是 0，所以行为不变', () => {
    expect(checkGroupAssignable(cfg, 10_000)).toBeNull()
  })

  it('恰好到上限即拦，差一个仍放行', () => {
    const g = { ...cfg, maxWip: 5 }
    expect(checkGroupAssignable(g, 4)).toBeNull()
    expect(checkGroupAssignable(g, 5)).toBe('WIP_FULL')
    expect(checkGroupAssignable(g, 6)).toBe('WIP_FULL')
  })

  it('停用 / 不可派工的组一律拦下，且优先于 WIP 判定', () => {
    expect(checkGroupAssignable({ ...cfg, isActive: false }, 0)).toBe('INACTIVE')
    expect(checkGroupAssignable({ ...cfg, availableForAssignment: false }, 0)).toBe('NOT_AVAILABLE')
  })
})

// ============================ 真库层 ============================

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let countOpenTicketsByGroup: any
let listGroupMembers: any
let tenantId = ''
const GROUP = 'ug-test-group'

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ countOpenTicketsByGroup, listGroupMembers } = await import(
    '../../server/services/user-group'
  ))

  const t = await prisma.tenant.create({
    data: { name: 'ug-test ' + Date.now() },
    select: { id: true },
  })
  tenantId = t.id

  await prisma.userGroup.create({
    data: { tenantId, name: GROUP, type: 'ASSIGNMENT', maxWip: 2 },
  })
  await prisma.user.create({
    data: {
      tenantId,
      username: 'ug-member-' + Date.now(),
      email: `ug-${Date.now()}@test.local`,
      password: 'x',
      name: 'UG Member',
      role: 'L1_ANALYST',
      assignmentGroups: [GROUP],
    },
  })
  // 两张未结案 + 一张已关闭：关闭的不该计入在手量
  for (const status of ['NEW', 'IN_PROGRESS', 'CLOSED']) {
    await prisma.ticket.create({
      data: {
        tenantId,
        ticketNumber: `TKT-UG-${status}-${Date.now()}`,
        title: 'ug ' + status,
        description: 'x',
        priority: 'P3',
        source: 'API',
        status: status as never,
        assignmentGroup: GROUP,
      },
    })
  }
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  await prisma.ticket.deleteMany({ where: { tenantId } })
  await prisma.user.deleteMany({ where: { tenantId } })
  await prisma.userGroup.deleteMany({ where: { tenantId } })
  await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('组级在手量与成员（真库）', () => {
  it('只统计未结案工单，已关闭的不计入', async () => {
    const wip = await countOpenTicketsByGroup(tenantId, [GROUP])
    expect(wip.get(GROUP)).toBe(2)
  })

  it('组级在手量达到 maxWip 时闸门拦下', async () => {
    const wip = await countOpenTicketsByGroup(tenantId, [GROUP])
    const group = await prisma.userGroup.findFirst({ where: { tenantId, name: GROUP } })
    expect(checkGroupAssignable(group as any, wip.get(GROUP) ?? 0)).toBe('WIP_FULL')
  })

  it('成员按 User.assignmentGroups 反查', async () => {
    const members = await listGroupMembers(tenantId, GROUP)
    expect(members).toHaveLength(1)
    expect(members[0].name).toBe('UG Member')
  })

  it('UserGroup 上已无 memberIds 列（成员只有一处真源）', async () => {
    const cols = await prisma.$queryRawUnsafe(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'UserGroup'`
    )
    const names = (cols as any[]).map((r) => r.column_name)
    expect(names).not.toContain('memberIds')
    expect(names).toContain('maxWip')
  })
})
