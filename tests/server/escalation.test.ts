// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

/**
 * 工单升级链路（3-3）的回归测试。
 *
 * 纯函数层钉住级别推进的边界：脏 currentLevel 归一到 L1、L3 到顶不再升、
 * SlaRule.escalations 的目标组解析（按级别 + 可选 SLA 节点匹配）。
 * 真库层覆盖三条事故用例：
 *  - 同一次 SLA 违约不会重复升级（escalateOnBreach 幂等）
 *  - 工单到 L3 后再违约不再升级（不会被 worker 每轮顶一次）
 *  - 升级写 TicketEscalation + TicketTimeline，并回填 SlaBreach.escalated*
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'


// 升级会异步发通知（读 NotificationChannel、进 BullMQ 队列），单测里不需要
vi.mock('../../server/services/notification', () => ({
  triggerNotification: vi.fn(async () => {}),
}))

const { normalizeLevel, nextLevel, resolveConfiguredGroup, parseEscalations, decideEscalationOwnership, settleKeptOwnership } =
  await import('../../server/services/escalation')

// ============================ 纯函数层 ============================

describe('升级级别推进', () => {
  it('null / 脏值一律归一到 L1', () => {
    expect(normalizeLevel(null)).toBe('L1')
    expect(normalizeLevel(undefined)).toBe('L1')
    expect(normalizeLevel('')).toBe('L1')
    expect(normalizeLevel('L9')).toBe('L1')
    expect(normalizeLevel('专家')).toBe('L1')
    expect(normalizeLevel('l2')).toBe('L2')
  })

  it('L1 → L2 → L3，L3 到顶返回 null', () => {
    expect(nextLevel(null)).toBe('L2')
    expect(nextLevel('L1')).toBe('L2')
    expect(nextLevel('L2')).toBe('L3')
    expect(nextLevel('L3')).toBeNull()
  })
})

describe('升级后的负责方（D4：不能升成无人负责也无组的孤儿单）', () => {
  const current = { assigneeId: 'l1-user', assignmentGroup: 'l1-triage' }

  it('目标组有组长：转给组长', () => {
    expect(decideEscalationOwnership(current, { group: 'l2', assigneeId: 'mgr', groupActiveMembers: 1 })).toEqual({
      assigneeId: 'mgr', group: 'l2', kept: false,
    })
  })

  it('目标组没组长但有在职成员：改组、清空负责人交组池', () => {
    expect(decideEscalationOwnership(current, { group: 'l2', assigneeId: null, groupActiveMembers: 3 })).toEqual({
      assigneeId: null, group: 'l2', kept: false,
    })
  })

  it('没找到目标组 / 目标组里没人：保留原负责人与组', () => {
    for (const target of [
      { group: null, assigneeId: null, groupActiveMembers: 0 },
      { group: 'l3', assigneeId: null, groupActiveMembers: 0 },
    ]) {
      expect(decideEscalationOwnership(current, target)).toEqual({ ...{ assigneeId: 'l1-user', group: 'l1-triage' }, kept: true })
    }
  })

  it('显式指定负责人：用指定的；有目标组改过去，否则保持原组', () => {
    expect(decideEscalationOwnership(current, { group: null, assigneeId: null, groupActiveMembers: 0 }, 'picked')).toEqual({
      assigneeId: 'picked', group: 'l1-triage', kept: false,
    })
    expect(decideEscalationOwnership(current, { group: 'l3', assigneeId: 'mgr', groupActiveMembers: 1 }, 'picked')).toEqual({
      assigneeId: 'picked', group: 'l3', kept: false,
    })
  })
})

describe('保留原负责方时的兜底（与升级策略 resolveOwnership 同口径）', () => {
  const lookups = (o: { active?: string[]; members?: Record<string, string[]>; dm?: { id: string; name: string } | null }) => ({
    isActiveUser: async (id: string) => (o.active ?? []).includes(id),
    groupStatus: async (g: string) => ({ exists: g in (o.members ?? {}), activeMemberIds: o.members?.[g] ?? [], managerId: null }),
    dutyManager: async () => o.dm ?? null,
  })
  const kept = { assigneeId: 'l1-user', group: 'l1-triage', kept: true }

  it('不是保留分支：原样返回', async () => {
    const moved = { assigneeId: 'mgr', group: 'l2', kept: false }
    expect(await settleKeptOwnership(moved, lookups({}))).toEqual({ ...moved, fallbackReason: null })
  })

  it('原负责人在职：保留', async () => {
    expect(await settleKeptOwnership(kept, lookups({ active: ['l1-user'] }))).toEqual({ ...kept, fallbackReason: null })
  })

  it('原负责人不在职、原组有在职成员：交回原组组池', async () => {
    expect(await settleKeptOwnership(kept, lookups({ members: { 'l1-triage': ['u2'] } }))).toEqual({
      assigneeId: null, group: 'l1-triage', kept: true, fallbackReason: null,
    })
  })

  it('原负责方都无人在职：值班主管，记 NO_OWNER；连主管都没有：保持原样，记 NO_SUPERVISOR', async () => {
    expect(await settleKeptOwnership(kept, lookups({ members: { 'l1-triage': [] }, dm: { id: 'dm', name: '主管' } }))).toEqual({
      assigneeId: 'dm', group: 'l1-triage', kept: true, fallbackReason: 'NO_OWNER', supervisorName: '主管',
    })
    expect(await settleKeptOwnership(kept, lookups({ dm: null }))).toEqual({ ...kept, fallbackReason: 'NO_SUPERVISOR' })
    // 原本就无人无组（存量孤儿单）同样转主管
    expect(
      await settleKeptOwnership({ assigneeId: null, group: null, kept: true }, lookups({ dm: { id: 'dm', name: '主管' } }))
    ).toMatchObject({ assigneeId: 'dm', fallbackReason: 'NO_OWNER' })
  })
})

describe('SlaRule.escalations 解析', () => {
  it('非数组 / 脏元素不炸，按空配置处理', () => {
    expect(parseEscalations(null)).toEqual([])
    expect(parseEscalations('[]')).toEqual([])
    expect(parseEscalations({ level: 'L2' })).toEqual([])
    expect(parseEscalations([null, 1, 'x'])).toEqual([])
  })

  it('按级别挑目标组', () => {
    const cfg = [
      { level: 'L2', targetGroup: 'g-l2' },
      { level: 'L3', targetGroup: 'g-l3' },
    ]
    expect(resolveConfiguredGroup(cfg, 'L2')).toBe('g-l2')
    expect(resolveConfiguredGroup(cfg, 'L3')).toBe('g-l3')
  })

  it('配了 node 就只对该 SLA 节点生效', () => {
    const cfg = [
      { level: 'L2', node: 'resolve', targetGroup: 'g-resolve' },
      { level: 'L2', targetGroup: 'g-any' },
    ]
    expect(resolveConfiguredGroup(cfg, 'L2', 'resolve')).toBe('g-resolve')
    // 节点不匹配 → 跳过带 node 的那条，落到通配的
    expect(resolveConfiguredGroup(cfg, 'L2', 'firstResponse')).toBe('g-any')
  })

  it('无匹配返回 null（由调用方回落 escalationLevel）', () => {
    expect(resolveConfiguredGroup([{ level: 'L3', targetGroup: 'x' }], 'L2')).toBeNull()
    expect(resolveConfiguredGroup([{ level: 'L2' }], 'L2')).toBeNull()
  })
})

// ============================ 真库层 ============================

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let escalateTicket: any
let escalateOnBreach: any
let findEscalationAssignee: any
let tenantId = ''
let managerId = ''
let l1UserId = ''
let slaRuleId = ''

const stamp = Date.now()

async function makeTicket(level: string | null, extra: Record<string, unknown> = {}) {
  return prisma.ticket.create({
    data: {
      tenantId,
      ticketNumber: `ESC-${stamp}-${Math.random().toString(36).slice(2, 8)}`,
      title: '升级测试工单',
      description: 'x',
      source: 'MANUAL',
      priority: 'P1',
      status: 'IN_PROGRESS',
      currentLevel: level,
      assignmentGroup: 'l1-triage',
      slaRuleId,
      ...extra,
    },
  })
}

async function makeBreach(ticket: any, node = 'resolve') {
  return prisma.slaBreach.create({
    data: {
      tenantId,
      ticketId: ticket.id,
      ticketNumber: ticket.ticketNumber,
      slaRuleId,
      breachedNode: node,
      dueAt: new Date(Date.now() - 3600_000),
      breachedAt: new Date(),
      delayMinutes: 42,
    },
  })
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({ escalateTicket, escalateOnBreach, findEscalationAssignee } = await import(
    '../../server/services/escalation'
  ))

  const t = await prisma.tenant.create({
    data: { name: 'esc-test ' + stamp },
    select: { id: true },
  })
  tenantId = t.id

  const manager = await prisma.user.create({
    data: {
      tenantId,
      username: 'esc-l2-manager-' + stamp,
      email: `esc-l2-${stamp}@test.local`,
      password: 'x',
      name: 'L2 组长',
      role: 'L2_ANALYST',
      status: 'ACTIVE',
      // 组长也是组员：组长不在职的用例里，组池里仍有人可认领
      assignmentGroups: ['l2-investigation'],
    },
    select: { id: true },
  })
  managerId = manager.id

  const l1 = await prisma.user.create({
    data: {
      tenantId,
      username: 'esc-l1-' + stamp,
      email: `esc-l1-${stamp}@test.local`,
      password: 'x',
      name: 'L1 分析员',
      role: 'L1_ANALYST',
      status: 'ACTIVE',
      assignmentGroups: ['l1-triage'],
    },
    select: { id: true },
  })
  l1UserId = l1.id

  for (const [name, mgr, level] of [
    ['l1-triage', null, 1],
    ['l2-investigation', managerId, 2],
    ['l3-expert', null, 3],
  ] as const) {
    await prisma.userGroup.create({
      data: { tenantId, name, type: 'ASSIGNMENT', managerId: mgr, escalationLevel: level },
    })
  }

  const rule = await prisma.slaRule.create({
    data: {
      tenantId,
      name: 'esc-test-rule',
      ticketPriority: 'P1',
      businessHoursConfig: {},
      nonBusinessHoursConfig: {},
      escalations: [],
    },
    select: { id: true },
  })
  slaRuleId = rule.id
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  await prisma.slaBreach.deleteMany({ where: { tenantId } })
  await prisma.ticket.deleteMany({ where: { tenantId } })
  await prisma.slaRule.deleteMany({ where: { tenantId } })
  await prisma.userGroup.deleteMany({ where: { tenantId } })
  await prisma.user.deleteMany({ where: { tenantId } })
  await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('工单升级（真库）', () => {
  it('L1 → L2：改派到 l2 组组长，写升级历史与时间线', async () => {
    const ticket = await makeTicket(null)
    const r = await escalateTicket({
      tenantId,
      ticketId: ticket.id,
      reason: '手动升级',
      isAutomatic: false,
    })

    expect(r.escalated).toBe(true)
    expect(r.fromLevel).toBe('L1')
    expect(r.toLevel).toBe('L2')
    expect(r.targetGroup).toBe('l2-investigation')
    expect(r.targetAssigneeId).toBe(managerId)

    const after = await prisma.ticket.findUnique({ where: { id: ticket.id } })
    expect(after.currentLevel).toBe('L2')
    expect(after.assignmentGroup).toBe('l2-investigation')
    expect(after.assigneeId).toBe(managerId)

    const hist = await prisma.ticketEscalation.findMany({ where: { ticketId: ticket.id } })
    expect(hist).toHaveLength(1)
    expect(hist[0]).toMatchObject({ fromLevel: 'L1', toLevel: 'L2', isAutomatic: false })

    const tl = await prisma.ticketTimeline.findMany({
      where: { ticketId: ticket.id, action: 'ESCALATED' },
    })
    expect(tl).toHaveLength(1)
    // 时间线写明从谁转给谁（人名随记录落库）
    expect(tl[0].description).toBe('工单升级 L1 → L2，负责人 未指派 → L2 组长；负责组 l1-triage → l2-investigation：手动升级')
    expect(tl[0].metadata).toMatchObject({ fromAssigneeId: null, toAssigneeId: managerId, toGroup: 'l2-investigation' })
    expect(tl[0].metadata.toAssigneeName).toBeTruthy()
  })

  it('组长不在职 → 只改组，assignee 清空交回组池', async () => {
    await prisma.userGroup.updateMany({
      where: { tenantId, name: 'l2-investigation' },
      data: { managerId: 'ghost-user-id' },
    })
    const ticket = await makeTicket('L1')
    const r = await escalateTicket({
      tenantId,
      ticketId: ticket.id,
      reason: 'x',
      isAutomatic: false,
    })
    expect(r.escalated).toBe(true)
    expect(r.targetAssigneeId).toBeNull()
    const after = await prisma.ticket.findUnique({ where: { id: ticket.id } })
    expect(after.assigneeId).toBeNull()
    expect(after.assignmentGroup).toBe('l2-investigation')

    await prisma.userGroup.updateMany({
      where: { tenantId, name: 'l2-investigation' },
      data: { managerId },
    })
  })

  it('L3 到顶：不再升级，工单级别保持 L3', async () => {
    const ticket = await makeTicket('L3')
    const r = await escalateTicket({
      tenantId,
      ticketId: ticket.id,
      reason: 'x',
      isAutomatic: true,
    })
    expect(r.escalated).toBe(false)
    expect(r.reason).toBe('MAX_LEVEL')
    const after = await prisma.ticket.findUnique({ where: { id: ticket.id } })
    expect(after.currentLevel).toBe('L3')
    expect(await prisma.ticketEscalation.count({ where: { ticketId: ticket.id } })).toBe(0)
  })

  it('拒绝降级 / 平级', async () => {
    const ticket = await makeTicket('L2')
    for (const toLevel of ['L1', 'L2'] as const) {
      const r = await escalateTicket({
        tenantId,
        ticketId: ticket.id,
        toLevel,
        reason: 'x',
        isAutomatic: false,
      })
      expect(r.escalated).toBe(false)
      expect(r.reason).toBe('NOT_HIGHER')
    }
  })

  it('跨租户 ticketId 打不动本租户以外的工单', async () => {
    const r = await escalateTicket({
      tenantId: 'other-tenant-id',
      ticketId: (await makeTicket('L1')).id,
      reason: 'x',
      isAutomatic: false,
    })
    expect(r.escalated).toBe(false)
    expect(r.reason).toBe('TICKET_NOT_FOUND')
  })

  it('同一次违约只升一次：重复调用不再推进级别', async () => {
    const ticket = await makeTicket('L1')
    const breach = await makeBreach(ticket)

    const first = await escalateOnBreach(breach.id)
    expect(first.escalated).toBe(true)
    expect(first.toLevel).toBe('L2')

    // 巡检重跑 / 并发第二次进来
    const second = await escalateOnBreach(breach.id)
    expect(second.escalated).toBe(false)

    const after = await prisma.ticket.findUnique({ where: { id: ticket.id } })
    expect(after.currentLevel).toBe('L2') // 不是 L3

    expect(await prisma.ticketEscalation.count({ where: { ticketId: ticket.id } })).toBe(1)

    const b = await prisma.slaBreach.findUnique({ where: { id: breach.id } })
    expect(b.escalated).toBe(true)
    expect(b.escalatedAt).toBeTruthy()
    expect(b.escalationTarget).toBe('l2-investigation')
  })

  it('并发两次 escalateOnBreach 也只升一次', async () => {
    const ticket = await makeTicket('L1')
    const breach = await makeBreach(ticket, 'firstResponse')
    const [a, b] = await Promise.all([
      escalateOnBreach(breach.id),
      escalateOnBreach(breach.id),
    ])
    expect([a.escalated, b.escalated].filter(Boolean)).toHaveLength(1)
    expect(await prisma.ticketEscalation.count({ where: { ticketId: ticket.id } })).toBe(1)
  })

  it('已在 L3 的工单再违约：标记已处理，但不产生升级历史', async () => {
    const ticket = await makeTicket('L3')
    const breach = await makeBreach(ticket)
    const r = await escalateOnBreach(breach.id)
    expect(r.escalated).toBe(false)
    expect(r.reason).toBe('MAX_LEVEL')
    expect(await prisma.ticketEscalation.count({ where: { ticketId: ticket.id } })).toBe(0)
    const b = await prisma.slaBreach.findUnique({ where: { id: breach.id } })
    expect(b.escalationTarget).toBeNull()
  })

  it('D4 L1 → L3，L3 组没有组长也没有成员：保留原负责人与组，只改级别，历史如实记录', async () => {
    const ticket = await makeTicket('L1', { assigneeId: l1UserId })
    const r = await escalateTicket({
      tenantId,
      ticketId: ticket.id,
      toLevel: 'L3',
      reason: '主管手动升级',
      isAutomatic: false,
    })
    expect(r).toMatchObject({ escalated: true, toLevel: 'L3', targetGroup: null, targetAssigneeId: l1UserId, ownerKept: true })

    const after = await prisma.ticket.findUnique({ where: { id: ticket.id } })
    expect(after).toMatchObject({ currentLevel: 'L3', assigneeId: l1UserId, assignmentGroup: 'l1-triage' })

    const [hist] = await prisma.ticketEscalation.findMany({ where: { ticketId: ticket.id } })
    expect(hist).toMatchObject({
      fromLevel: 'L1', toLevel: 'L3',
      fromAssigneeId: l1UserId, toAssigneeId: l1UserId,
      fromGroup: 'l1-triage', toGroup: 'l1-triage',
    })
    const [tl] = await prisma.ticketTimeline.findMany({ where: { ticketId: ticket.id, action: 'ESCALATED' } })
    expect(tl.description).toContain('保留原负责人与组')
    expect(tl.metadata).toMatchObject({ ownerKept: true, toAssigneeId: l1UserId })
  })

  it('D4 SLA 配置的目标组不存在：同样保留原负责方', async () => {
    await prisma.slaRule.update({
      where: { id: slaRuleId },
      data: { escalations: [{ level: 'L2', targetGroup: 'no-such-group' }] },
    })
    const ticket = await makeTicket('L1', { assigneeId: l1UserId })
    const r = await escalateTicket({ tenantId, ticketId: ticket.id, reason: 'x', isAutomatic: false })
    expect(r).toMatchObject({ escalated: true, ownerKept: true })
    const after = await prisma.ticket.findUnique({ where: { id: ticket.id } })
    expect(after).toMatchObject({ currentLevel: 'L2', assigneeId: l1UserId, assignmentGroup: 'l1-triage' })
    await prisma.slaRule.update({ where: { id: slaRuleId }, data: { escalations: [] } })
  })

  it('D4 显式指定负责人：用指定的，组按目标级别改', async () => {
    const ticket = await makeTicket('L1', { assigneeId: l1UserId })
    const r = await escalateTicket({
      tenantId,
      ticketId: ticket.id,
      toLevel: 'L3',
      reason: 'x',
      isAutomatic: false,
      assignee: { id: managerId, name: 'L2 组长' },
    })
    expect(r).toMatchObject({ escalated: true, targetAssigneeId: managerId, ownerKept: false })
    const after = await prisma.ticket.findUnique({ where: { id: ticket.id } })
    // 负责人是指定的；组改到目标级别的组（有人负责，组里暂时没人也不会成孤儿单）
    expect(after).toMatchObject({ currentLevel: 'L3', assigneeId: managerId, assignmentGroup: 'l3-expert' })
    const [hist] = await prisma.ticketEscalation.findMany({ where: { ticketId: ticket.id } })
    expect(hist).toMatchObject({ fromAssigneeId: l1UserId, toAssigneeId: managerId })
  })

  it('D4 指定负责人的校验：别的租户的人 / 停用的人取不到，报单人标记出来', async () => {
    expect(await findEscalationAssignee('other-tenant-id', managerId)).toBeNull()
    expect(await findEscalationAssignee(tenantId, 'ghost-user-id')).toBeNull()
    const customer = await prisma.user.create({
      data: {
        tenantId, username: 'esc-cust-' + stamp, email: `esc-cust-${stamp}@test.local`, password: 'x',
        name: '报单人', role: 'CUSTOMER_USER', status: 'ACTIVE',
      },
      select: { id: true },
    })
    expect(await findEscalationAssignee(tenantId, customer.id)).toMatchObject({ isCustomer: true })
    expect(await findEscalationAssignee(tenantId, managerId)).toMatchObject({ id: managerId, isCustomer: false })
  })

  it('L3 保留分支里原负责人已停用：不保留他，交回原组组池，时间线写明', async () => {
    const gone = await prisma.user.create({
      data: {
        tenantId, username: 'esc-gone-' + stamp, email: `esc-gone-${stamp}@test.local`, password: 'x',
        name: '已离职', role: 'L1_ANALYST', status: 'INACTIVE', assignmentGroups: ['l1-triage'],
      },
      select: { id: true },
    })
    const ticket = await makeTicket('L1', { assigneeId: gone.id })
    const r = await escalateTicket({ tenantId, ticketId: ticket.id, toLevel: 'L3', reason: 'x', isAutomatic: false })
    expect(r).toMatchObject({ escalated: true, ownerKept: true, targetAssigneeId: null })
    const after = await prisma.ticket.findUnique({ where: { id: ticket.id } })
    expect(after).toMatchObject({ currentLevel: 'L3', assigneeId: null, assignmentGroup: 'l1-triage' })
    const [hist] = await prisma.ticketEscalation.findMany({ where: { ticketId: ticket.id } })
    expect(hist).toMatchObject({ fromAssigneeId: gone.id, toAssigneeId: null, toGroup: 'l1-triage', fallbackReason: null })
    const [tl] = await prisma.ticketTimeline.findMany({ where: { ticketId: ticket.id, action: 'ESCALATED' } })
    expect(tl.description).toContain('原负责人已不在职，交回原组 l1-triage 组池')
  })

  it('L3 原负责人停用、原组也没人：转值班主管，记 NO_OWNER', async () => {
    const gone = await prisma.user.create({
      data: {
        tenantId, username: 'esc-gone2-' + stamp, email: `esc-gone2-${stamp}@test.local`, password: 'x',
        name: '已离职 2', role: 'L1_ANALYST', status: 'INACTIVE',
      },
      select: { id: true },
    })
    const dm = await prisma.user.create({
      data: {
        tenantId, username: 'esc-dm-' + stamp, email: `esc-dm-${stamp}@test.local`, password: 'x',
        name: '值班主管', role: 'SOC_MANAGER', status: 'ACTIVE',
      },
      select: { id: true },
    })
    const ticket = await makeTicket('L1', { assigneeId: gone.id, assignmentGroup: 'l3-expert' })
    const r = await escalateTicket({ tenantId, ticketId: ticket.id, toLevel: 'L3', reason: 'x', isAutomatic: false })
    expect(r).toMatchObject({ escalated: true, targetAssigneeId: dm.id })
    const [hist] = await prisma.ticketEscalation.findMany({ where: { ticketId: ticket.id } })
    expect(hist).toMatchObject({ toAssigneeId: dm.id, toGroup: 'l3-expert', fallbackReason: 'NO_OWNER' })
    const [tl] = await prisma.ticketTimeline.findMany({ where: { ticketId: ticket.id, action: 'ESCALATED' } })
    expect(tl.description).toContain('转值班主管 值班主管')
    // 后面的用例不需要主管，停用掉免得影响兜底判定
    await prisma.user.update({ where: { id: dm.id }, data: { status: 'INACTIVE' } })
  })

  it('SlaRule.escalations 配了目标组就用配置的，不走 escalationLevel', async () => {
    await prisma.userGroup.create({
      data: { tenantId, name: 'ir-warroom', type: 'FUNCTIONAL' },
    })
    // 组里要有在职成员，否则按 D4 规则保留原负责方、不转进空组
    await prisma.user.update({ where: { id: l1UserId }, data: { assignmentGroups: ['l1-triage', 'ir-warroom'] } })
    await prisma.slaRule.update({
      where: { id: slaRuleId },
      data: { escalations: [{ level: 'L2', targetGroup: 'ir-warroom' }] },
    })
    const ticket = await makeTicket('L1')
    const r = await escalateTicket({
      tenantId,
      ticketId: ticket.id,
      reason: 'x',
      isAutomatic: false,
    })
    expect(r.targetGroup).toBe('ir-warroom')
    await prisma.slaRule.update({ where: { id: slaRuleId }, data: { escalations: [] } })
  })
})
