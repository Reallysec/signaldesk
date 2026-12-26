// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { Hono } from 'hono'

/**
 * 社区版自动分派的回归护栏。
 *
 * EDITIONS.md 承诺社区版有「手动、轮询、最小负载分派」，此前这三种策略只在
 * auto_assignment 密封核里，无许可证时整个自动分派停摆。这里钉住：
 * - 无许可证（密封核解不开）时，轮询 / 最小负载规则照常分派；
 * - 命中技能匹配 / 客户归属规则时不分派，且在查候选人之前就退出（fail-safe）；
 * - 付费策略写入走 402。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

// vi.mock 会被提升到文件顶部，工厂里用到的对象必须走 vi.hoisted
const { db, lic } = vi.hoisted(() => ({
  db: {
    ticket: {
      findFirst: vi.fn(),
      updateMany: vi.fn(async () => ({ count: 1 })),
      groupBy: vi.fn(async () => []),
    },
    assignmentRule: { findMany: vi.fn() },
    user: { findMany: vi.fn(), update: vi.fn(async () => ({})) },
    assignmentHistory: { create: vi.fn(async () => ({})) },
    ticketTimeline: { create: vi.fn(async () => ({})) },
    $transaction: vi.fn(async (ops: unknown[]) => ops),
    // 组未建档（getGroupConfig → null，放行）；负责组查找由各用例设定
    userGroup: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
  },
  lic: { licensed: false, core: null as unknown },
}))

vi.mock('../../server/lib/prisma', () => ({ prisma: db }))

vi.mock('../../server/services/license', () => ({
  FEATURES: { AUTO_ASSIGNMENT: 'auto_assignment' },
  // 默认社区版：密封核解不开；授权用例把 lic.core 换成桩
  loadSealedModule: () => lic.core,
  hasFeature: () => lic.licensed,
}))

const { matchRule, selectBasicCandidate, isPremiumStrategy, skillNames, parseSkillInput } = await import(
  '../../server/services/assignment-basic'
)
const { autoAssignTicket } = await import('../../server/services/assignment')
const { assertFeature } = await import('../../server/middleware/feature')

const rule = (over: Record<string, unknown>) => ({
  id: 'r1',
  name: 'rule',
  isDefault: false,
  conditions: [],
  strategy: 'LEAST_LOADED',
  targetGroup: 'SOC-L1',
  skillRequirements: [],
  respectMaxWip: false,
  respectWorkSchedule: false,
  onlyAvailableUsers: false,
  ...over,
})

describe('assignment-basic', () => {
  it('matchRule 先试条件规则，都不中回退默认规则', () => {
    const rules = [
      rule({ id: 'crit', conditions: [{ field: 'priority', operator: 'eq', value: 'CRITICAL' }] }),
      rule({ id: 'def', isDefault: true }),
    ]
    expect(matchRule(rules, { priority: 'CRITICAL' })?.id).toBe('crit')
    expect(matchRule(rules, { priority: 'LOW' })?.id).toBe('def')
    expect(matchRule([rules[0]], { priority: 'LOW' })).toBeNull()
  })

  it('in / contains 操作符', () => {
    const r = rule({
      conditions: [
        { field: 'category', operator: 'in', value: ['malware', 'phishing'] },
        { field: 'tags', operator: 'contains', value: 'vip' },
      ],
    })
    expect(matchRule([r], { category: 'phishing', tags: ['vip', 'x'] })).toBe(r)
    expect(matchRule([r], { category: 'phishing', tags: ['x'] })).toBeNull()
  })

  const people = [
    { id: 'a', name: 'A', currentWip: 3, maxWip: 5, lastAssignedAt: new Date('2026-09-01') },
    { id: 'b', name: 'B', currentWip: 1, maxWip: 5, lastAssignedAt: new Date('2026-09-10') },
    { id: 'c', name: 'C', currentWip: 5, maxWip: 5, lastAssignedAt: null },
  ]

  it('LEAST_LOADED 取在手最少；respectMaxWip 排除已满', () => {
    expect(selectBasicCandidate('LEAST_LOADED', true, people)?.id).toBe('b')
  })

  it('ROUND_ROBIN 从未分派过的优先，其次最久未分派', () => {
    expect(selectBasicCandidate('ROUND_ROBIN', false, people)?.id).toBe('c')
    expect(selectBasicCandidate('ROUND_ROBIN', true, people)?.id).toBe('a')
  })

  it('全员已满返回 null；只有技能匹配与客户归属算付费策略', () => {
    expect(selectBasicCandidate('LEAST_LOADED', true, [people[2]])).toBeNull()
    expect(['SKILL_MATCH', 'CUSTOMER_OWNER'].every(isPremiumStrategy)).toBe(true)
    expect(['LEAST_LOADED', 'ROUND_ROBIN', 'MANUAL'].some(isPremiumStrategy)).toBe(false)
  })
})

describe('autoAssignTicket（社区版，无许可证）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.ticket.findFirst.mockResolvedValue({
      id: 't1', ticketNumber: 'TKT-1', priority: 'HIGH', category: null,
      source: 'MANUAL', tags: [], customerName: null, assigneeId: null,
    })
    db.user.findMany.mockResolvedValue([
      { id: 'u1', name: 'U1', maxWip: 10, lastAssignedAt: null, skills: [], workSchedule: null },
    ])
  })

  it('最小负载规则照常分派', async () => {
    db.assignmentRule.findMany.mockResolvedValue([rule({ isDefault: true, strategy: 'LEAST_LOADED' })])
    await expect(autoAssignTicket('t1', 'tenant')).resolves.toEqual({ assigneeId: 'u1', ruleName: 'rule' })
    expect(db.ticket.updateMany).toHaveBeenCalledOnce()
  })

  it('只有技能匹配规则时不分派，也不查候选人', async () => {
    db.assignmentRule.findMany.mockResolvedValue([rule({ isDefault: true, strategy: 'SKILL_MATCH' })])
    await expect(autoAssignTicket('t1', 'tenant')).resolves.toBeNull()
    expect(db.user.findMany).not.toHaveBeenCalled()
    expect(db.ticket.updateMany).not.toHaveBeenCalled()
  })

  it('命中的技能匹配规则被跳过，落到轮询默认规则', async () => {
    db.assignmentRule.findMany.mockResolvedValue([
      rule({ id: 'vip', name: 'vip', strategy: 'SKILL_MATCH' }), // 无条件，本会先命中
      rule({ id: 'def', name: 'default', isDefault: true, strategy: 'ROUND_ROBIN' }),
    ])
    await expect(autoAssignTicket('t1', 'tenant')).resolves.toEqual({ assigneeId: 'u1', ruleName: 'default' })
  })
})

describe('客户归属（已授权）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // 密封核桩：取第一个候选人。这里测的是宿主把候选池换成负责组
    lic.core = { selectCandidate: (_s: string, _k: unknown, _w: boolean, c: { id: string; name: string }[]) => c[0] ?? null }
    db.ticket.findFirst.mockResolvedValue({
      id: 't1', ticketNumber: 'TKT-1', priority: 'HIGH', category: null, source: 'PORTAL',
      tags: [], customerId: null, customerName: ' contoso retail ', assigneeId: null,
    })
    db.assignmentRule.findMany.mockResolvedValue([
      rule({ isDefault: true, strategy: 'CUSTOMER_OWNER', targetGroup: 'SOC-L1' }),
    ])
    db.user.findMany.mockResolvedValue([
      { id: 'u9', name: 'Owner', maxWip: 10, lastAssignedAt: null, skills: [], workSchedule: null },
    ])
  })

  it('按客户名（不分大小写）找到负责组，从该组取人并记在工单上', async () => {
    db.userGroup.findMany.mockResolvedValue([
      { name: 'contoso-desk', responsibleCustomers: ['Contoso Retail'] },
    ])
    await expect(autoAssignTicket('t1', 'tenant')).resolves.toEqual({ assigneeId: 'u9', ruleName: 'rule' })
    const where = db.user.findMany.mock.calls[0][0].where
    expect(where.assignmentGroups).toEqual({ has: 'contoso-desk' })
    expect(db.ticket.updateMany.mock.calls[0][0].data.assignmentGroup).toBe('contoso-desk')
  })

  it('没有负责组时用规则的目标组', async () => {
    db.userGroup.findMany.mockResolvedValue([{ name: 'other', responsibleCustomers: ['Fabrikam'] }])
    await autoAssignTicket('t1', 'tenant')
    expect(db.user.findMany.mock.calls[0][0].where.assignmentGroups).toEqual({ has: 'SOC-L1' })
  })

  afterAll(() => {
    lic.core = null
  })
})

describe('技能匹配（已授权）', () => {
  it('技能名统一成去重的字符串，兼容旧的对象写法', () => {
    expect(skillNames([' Forensics ', 'forensics', { name: 'edr' }, { skill: 'aws', weight: 3 }, '', null, 3])).toEqual([
      'Forensics', 'edr', 'aws',
    ])
    expect(skillNames('forensics')).toEqual([])
    expect(parseSkillInput('incident response, malware，钓鱼、 ,')).toEqual([
      'incident response', 'malware', '钓鱼',
    ])
  })

  it('交给密封核的技能要求与人员技能都是字符串（核按字符串比较，对象永远匹配不上）', async () => {
    vi.clearAllMocks()
    const selectCandidate = vi.fn((..._args: unknown[]) => ({ id: 'u2', name: 'U2' }))
    lic.core = { selectCandidate }
    db.ticket.findFirst.mockResolvedValue({
      id: 't1', ticketNumber: 'TKT-1', priority: 'HIGH', category: null, source: 'MANUAL',
      tags: [], customerId: null, customerName: null, assigneeId: null,
    })
    db.assignmentRule.findMany.mockResolvedValue([
      rule({ strategy: 'SKILL_MATCH', skillRequirements: [{ skill: 'forensics', weight: 3 }] }),
    ])
    db.user.findMany.mockResolvedValue([
      { id: 'u1', name: 'U1', maxWip: 10, lastAssignedAt: null, skills: [], workSchedule: null },
      { id: 'u2', name: 'U2', maxWip: 10, lastAssignedAt: null, skills: [{ name: 'forensics', level: 'expert' }], workSchedule: null },
    ])
    await autoAssignTicket('t1', 'tenant')
    const [strategy, required, , candidates] = selectCandidate.mock.calls[0]
    expect([strategy, required]).toEqual(['SKILL_MATCH', ['forensics']])
    expect((candidates as { skills: string[] }[]).map((c) => c.skills)).toEqual([[], ['forensics']])
    lic.core = null
  })
})

describe('assertFeature', () => {
  const app = new Hono()
  app.post('/rules', (c) => {
    assertFeature(c, 'auto_assignment')
    return c.json({ ok: true })
  })

  it('未授权 402，授权后放行', async () => {
    lic.licensed = false
    expect((await app.request('/rules', { method: 'POST' })).status).toBe(402)
    lic.licensed = true
    expect((await app.request('/rules', { method: 'POST' })).status).toBe(200)
  })
})
