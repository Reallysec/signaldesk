// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * 结案码：规则纯函数（decideClosure / compareVerdict）+ 状态流转主链路（changeTicketStatus）。
 *
 * 主链路用 mock 的 prisma 跑：要钉住的是「人工关单没码不落库」「系统关单不因必填失败」
 * 「结案码与人工判定同事务写入」「重开清空」这几条行为，不需要真库。
 */

const tx = {
  ticket: { updateMany: vi.fn(async (_args: any) => ({ count: 1 })) },
  alert: { updateMany: vi.fn(async () => ({ count: 0 })) },
  aiInvestigation: {
    findFirst: vi.fn(async (_args: any): Promise<{ id: string } | null> => ({ id: 'inv1' })),
    update: vi.fn(async (_args: any) => ({})),
    updateMany: vi.fn(async (_args: any) => ({ count: 1 })),
  },
}

vi.mock('../../server/lib/prisma', () => ({
  prisma: {
    tenant: { findUnique: vi.fn(async () => ({ requireCloseApproval: false })) },
    $transaction: vi.fn(async (arg: any) => (typeof arg === 'function' ? arg(tx) : Promise.all(arg))),
    ticketTimeline: { create: vi.fn(async (args: any) => args) },
    $executeRaw: vi.fn(() => Promise.resolve(0)),
  },
}))
vi.mock('../../server/lib/queue', () => ({ aiTriageQueue: { add: vi.fn(async () => ({})) } }))
vi.mock('../../server/lib/event-bus', () => ({ eventBus: { emit: vi.fn() } }))
vi.mock('../../server/services/assignment', () => ({ autoAssignTicket: vi.fn(async () => {}) }))
vi.mock('../../server/services/sla', () => ({
  updateSlaMilestoneWithRule: vi.fn(async (_t: string, s: unknown) => s),
  diffSlaStatus: vi.fn(() => ({})),
  patchSlaStatus: vi.fn(async () => {}),
}))
vi.mock('../../server/services/user-metrics', () => ({
  recordTicketHandled: vi.fn(() => Promise.resolve()),
  resolutionMinutes: vi.fn(() => 1),
}))
vi.mock('../../server/services/approval', () => ({ checkCloseAllowed: vi.fn(async () => null) }))
vi.mock('../../server/services/survey', () => ({ issueSurvey: vi.fn(async () => {}) }))
vi.mock('../../server/services/notification', () => ({ triggerNotification: vi.fn() }))
vi.mock('../../server/services/audit', () => ({ writeAuditLog: vi.fn() }))
vi.mock('../../server/services/automation-events', () => ({
  enqueueAutomation: vi.fn(),
  buildTicketFacts: vi.fn(() => ({})),
}))
vi.mock('../../server/services/soc', () => ({ socAfterTicketStatusChanged: vi.fn(async () => {}) }))

const { decideClosure, compareVerdict, closureVerdictClass, CLOSURE_REQUIRED_MSG, SYSTEM_CODE_FORBIDDEN_MSG } =
  await import('../../server/services/closure')
const { changeTicketStatus } = await import('../../server/services/ticket-lifecycle')
const { prisma } = (await import('../../server/lib/prisma')) as any

const ticket = (over: Record<string, unknown> = {}) => ({
  id: 'tk1',
  ticketNumber: 'TKT-1',
  title: 't',
  status: 'IN_PROGRESS',
  priority: 'P3',
  assigneeId: null,
  createdById: null,
  customerId: null,
  customerName: null,
  createdAt: new Date(),
  slaStatus: null,
  closureCode: null,
  closureNote: null,
  ...over,
})
const human = { userId: 'u1', name: 'Analyst' }
const system = { userId: null, name: '系统' }

beforeEach(() => {
  vi.clearAllMocks()
  tx.ticket.updateMany.mockResolvedValue({ count: 1 })
  tx.aiInvestigation.findFirst.mockResolvedValue({ id: 'inv1' })
})

describe('decideClosure', () => {
  it('人工去终态没给码 → 拒绝；给了人工码 → 写入并修剪说明', () => {
    expect(decideClosure({ to: 'RESOLVED', isSystem: false })).toEqual({ ok: false, reason: CLOSURE_REQUIRED_MSG })
    expect(decideClosure({ to: 'CLOSED', isSystem: false, code: 'FALSE_POSITIVE', note: '  扫描器  ' })).toEqual({
      ok: true, kind: 'set', code: 'FALSE_POSITIVE', note: '扫描器',
    })
  })

  it('人工不能选系统码；系统可以', () => {
    expect(decideClosure({ to: 'CLOSED', isSystem: false, code: 'AUTO_RECOVERED' })).toEqual({
      ok: false, reason: SYSTEM_CODE_FORBIDDEN_MSG,
    })
    expect(decideClosure({ to: 'CLOSED', isSystem: true, code: 'AUTO_RECOVERED' })).toMatchObject({
      ok: true, code: 'AUTO_RECOVERED',
    })
  })

  it('系统去终态没给码 → AUTO_CLOSED，不报错', () => {
    expect(decideClosure({ to: 'CLOSED', isSystem: true })).toMatchObject({ ok: true, kind: 'set', code: 'AUTO_CLOSED' })
  })

  it('RESOLVED → CLOSED 已有码：沿用码与说明，不逼人再选', () => {
    expect(decideClosure({ to: 'CLOSED', isSystem: false, existingCode: 'TRUE_POSITIVE', existingNote: 'x' })).toEqual({
      ok: true, kind: 'set', code: 'TRUE_POSITIVE', note: 'x',
    })
  })

  it('重开清空；去非终态不动', () => {
    expect(decideClosure({ to: 'REOPENED', isSystem: false })).toEqual({ ok: true, kind: 'none', clear: true })
    expect(decideClosure({ to: 'IN_PROGRESS', isSystem: false })).toEqual({ ok: true, kind: 'none', clear: false })
  })

  it('不认识的码按缺码处理', () => {
    expect(decideClosure({ to: 'CLOSED', isSystem: true, code: 'WHATEVER' })).toEqual({ ok: false, reason: CLOSURE_REQUIRED_MSG })
  })
})

describe('AI 与人工判定对比', () => {
  it('码归类：真实事件=恶意；误报与授权行为=非恶意；其余不可比', () => {
    expect(closureVerdictClass('TRUE_POSITIVE')).toBe('MALICIOUS')
    expect(closureVerdictClass('FALSE_POSITIVE')).toBe('BENIGN')
    expect(closureVerdictClass('BENIGN_TRUE_POSITIVE')).toBe('BENIGN')
    for (const c of ['DUPLICATE', 'OPS_RESOLVED', 'NO_ACTION_NEEDED', 'AUTO_RECOVERED', 'AUTO_CLOSED', null]) {
      expect(closureVerdictClass(c)).toBeNull()
    }
  })

  it('一致 / 不一致 / AI 无法判定 / 不可比', () => {
    expect(compareVerdict('TRUE_POSITIVE', 'TRUE_POSITIVE')).toBe('agree')
    expect(compareVerdict('FALSE_POSITIVE', 'BENIGN_TRUE_POSITIVE')).toBe('agree')
    expect(compareVerdict('TRUE_POSITIVE', 'FALSE_POSITIVE')).toBe('disagree')
    expect(compareVerdict('UNDETERMINED', 'TRUE_POSITIVE')).toBe('undetermined')
    expect(compareVerdict('TRUE_POSITIVE', 'DUPLICATE')).toBeNull()
    expect(compareVerdict(null, 'TRUE_POSITIVE')).toBeNull()
  })
})

describe('changeTicketStatus 与结案码', () => {
  it('人工关单没给码：返回 CLOSURE_REQUIRED，不碰数据库', async () => {
    const r = await changeTicketStatus('t1', human, ticket() as any, 'RESOLVED')
    expect(r).toEqual({ ok: false, code: 'CLOSURE_REQUIRED', reason: CLOSURE_REQUIRED_MSG })
    expect(tx.ticket.updateMany).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('人工给码：结案码随状态写入，人工判定同事务记到最新一条调查上（不挑状态）', async () => {
    const r = await changeTicketStatus('t1', human, ticket() as any, 'RESOLVED', {
      closure: { code: 'FALSE_POSITIVE', note: '授权扫描' },
    })
    expect(r).toEqual({ ok: true })
    const upd = tx.ticket.updateMany.mock.calls[0][0]
    expect(upd.where).toMatchObject({ id: 'tk1', tenantId: 't1', status: 'IN_PROGRESS' })
    expect(upd.data).toMatchObject({ status: 'RESOLVED', closureCode: 'FALSE_POSITIVE', closureNote: '授权扫描' })
    // 含 RUNNING：结案时有调查在跑，也配给这条最新的，而不是更早的旧调查；FAILED 没结论，排除
    expect(tx.aiInvestigation.findFirst.mock.calls[0][0]).toMatchObject({
      where: { tenantId: 't1', ticketId: 'tk1', status: { in: ['DONE', 'BUDGET_EXHAUSTED', 'RUNNING'] } },
      orderBy: { startedAt: 'desc' },
    })
    expect(tx.aiInvestigation.update.mock.calls[0][0]).toMatchObject({
      where: { id: 'inv1' }, data: { humanVerdict: 'FALSE_POSITIVE' },
    })
    const timeline = prisma.ticketTimeline.create.mock.calls[0][0].data
    expect(timeline.description).toContain('FALSE_POSITIVE')
    // 结案说明进描述，时间线界面才看得到
    expect(timeline.description).toContain('授权扫描')
    expect(timeline.metadata).toMatchObject({ closureCode: 'FALSE_POSITIVE', closureNote: '授权扫描' })
  })

  it('没有调查的单照样能结案', async () => {
    tx.aiInvestigation.findFirst.mockResolvedValueOnce(null)
    const r = await changeTicketStatus('t1', human, ticket() as any, 'CLOSED', { closure: { code: 'DUPLICATE' } })
    expect(r).toEqual({ ok: true })
    expect(tx.aiInvestigation.update).not.toHaveBeenCalled()
  })

  it('系统关单（自动化 / 告警恢复）不因必填失败：落 AUTO_CLOSED 或调用方给的系统码', async () => {
    expect(await changeTicketStatus('t1', system, ticket() as any, 'CLOSED')).toEqual({ ok: true })
    expect(tx.ticket.updateMany.mock.calls[0][0].data.closureCode).toBe('AUTO_CLOSED')
    expect(
      await changeTicketStatus('t1', system, ticket() as any, 'CLOSED', { closure: { code: 'AUTO_RECOVERED' } })
    ).toEqual({ ok: true })
    expect(tx.ticket.updateMany.mock.calls[1][0].data.closureCode).toBe('AUTO_RECOVERED')
  })

  it('RESOLVED → CLOSED 不给码：沿用已有码，不重写人工判定时间', async () => {
    const r = await changeTicketStatus('t1', human, ticket({ status: 'RESOLVED', closureCode: 'TRUE_POSITIVE' }) as any, 'CLOSED')
    expect(r).toEqual({ ok: true })
    expect(tx.ticket.updateMany.mock.calls[0][0].data.closureCode).toBe('TRUE_POSITIVE')
    expect(tx.aiInvestigation.update).not.toHaveBeenCalled()
  })

  it('RESOLVED → CLOSED 改了码：重写人工判定', async () => {
    await changeTicketStatus('t1', human, ticket({ status: 'RESOLVED', closureCode: 'TRUE_POSITIVE' }) as any, 'CLOSED', {
      closure: { code: 'FALSE_POSITIVE' },
    })
    expect(tx.aiInvestigation.update.mock.calls[0][0].data).toMatchObject({ humanVerdict: 'FALSE_POSITIVE' })
  })

  it('重开清空结案码，同事务清掉该单调查上的人工判定', async () => {
    const r = await changeTicketStatus('t1', human, ticket({ status: 'CLOSED', closureCode: 'FALSE_POSITIVE' }) as any, 'REOPENED')
    expect(r).toEqual({ ok: true })
    expect(tx.ticket.updateMany.mock.calls[0][0].data).toMatchObject({ closureCode: null, closureNote: null })
    expect(tx.aiInvestigation.update).not.toHaveBeenCalled()
    expect(tx.aiInvestigation.updateMany.mock.calls[0][0]).toEqual({
      where: { tenantId: 't1', ticketId: 'tk1', humanVerdict: { not: null } },
      data: { humanVerdict: null, humanVerdictAt: null },
    })
  })

  it('非终态流转不碰结案码', async () => {
    await changeTicketStatus('t1', human, ticket({ status: 'NEW' }) as any, 'TRIAGE')
    expect(tx.ticket.updateMany.mock.calls[0][0].data).not.toHaveProperty('closureCode')
  })
})
