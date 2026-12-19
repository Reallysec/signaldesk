// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { SlaStatus } from '../../server/services/sla'

/**
 * SLA 升级策略（SlaRule.escalations 新格式）的回归测试。
 *
 * 纯函数层：配置校验、新老格式拆分、四种触发条件的判定（含 7x24 / 工作时间两种计时口径、
 * 暂停、解决后不再触发）、「升级后不能无人负责」的兜底决策、值班主管挑选、种子默认策略合法。
 * 真库层（有 TEST_DATABASE_URL 才跑）：同一级只触发一次（含并发）、读写之间被认领不误升、
 * 目标组无在职成员时回退主管并记原因、通知不发给报单人、违约老升级让位给策略。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'


// 老升级链路会异步发通知（读渠道、进 BullMQ），单测里不需要
vi.mock('../../server/services/notification', () => ({
  triggerNotification: vi.fn(async () => {}),
}))

const policy = await import('../../server/services/escalation-policy')
const runner = await import('../../server/services/escalation-runner')
const legacy = await import('../../server/services/escalation')

const {
  escalationStepSchema,
  escalationStepsSchema,
  validateEscalationSteps,
  parsePolicySteps,
  legacyEscalationEntries,
  hasPolicySteps,
  isStepDue,
  slaPercentUsed,
  raisedPriority,
  elapsedMinutes,
} = policy

const step = (over: Record<string, unknown>) =>
  escalationStepSchema.parse({ id: 's1', trigger: 'UNASSIGNED', afterMinutes: 10, notifyRoles: ['SOC_MANAGER'], ...over })

const T0 = new Date('2026-10-20T00:00:00.000Z')
const at = (min: number) => new Date(T0.getTime() + min * 60_000)

function sla(over: Record<string, unknown> = {}) {
  return {
    slaRuleId: 'r1',
    slaRuleName: 'r',
    attachedAt: T0.toISOString(),
    firstResponseDue: at(15).toISOString(),
    firstHandleDue: at(30).toISOString(),
    resolveDue: at(240).toISOString(),
    closeDue: at(480).toISOString(),
    firstResponseAt: null,
    firstHandleAt: null,
    resolvedAt: null,
    closedAt: null,
    breached: false,
    breachedNodes: [],
    warnedNodes: [],
    pausedAt: null,
    totalPausedMs: 0,
    ...over,
  } as SlaStatus
}

const ticket = (over: Record<string, unknown> = {}) => ({
  status: 'NEW',
  assigneeId: null as string | null,
  createdAt: T0,
  slaStatus: sla(),
  ...over,
})

// ============================ 配置 ============================

describe('升级级别配置校验', () => {
  it('合法配置通过', () => {
    expect(validateEscalationSteps([step({})])).toBeNull()
    expect(
      validateEscalationSteps([
        step({ id: 'a', trigger: 'SLA_PERCENT', afterMinutes: undefined, slaNode: 'resolve', percent: 75 }),
      ])
    ).toBeNull()
  })

  it('按时长触发缺分钟数 / 按百分比缺节点或百分比都拒绝', () => {
    expect(validateEscalationSteps([step({ afterMinutes: undefined })])).toBe('按时长触发的升级级别必须填写分钟数')
    expect(
      validateEscalationSteps([step({ trigger: 'SLA_PERCENT', afterMinutes: undefined, percent: 75 })])
    ).toBe('按 SLA 百分比触发的升级级别必须选择 SLA 节点和百分比')
  })

  it('ID 重复、改派到组不选组、没有任何动作都拒绝', () => {
    expect(validateEscalationSteps([step({}), step({})])).toBe('升级级别的 ID 不能重复')
    expect(validateEscalationSteps([step({ reassign: { type: 'GROUP' } })])).toBe(
      '改派到用户组的升级级别必须选择目标组'
    )
    expect(validateEscalationSteps([step({ notifyRoles: [] })])).toBe('每个升级级别至少要配置一个动作')
  })

  it('不能把报单人角色配成通知对象（结构层就拒）', () => {
    expect(escalationStepSchema.safeParse({ id: 'x', trigger: 'UNASSIGNED', afterMinutes: 5, notifyRoles: ['CUSTOMER_USER'] }).success).toBe(false)
  })

  it('ID 只能是字母数字横线下划线（它是幂等键的一部分）', () => {
    expect(escalationStepSchema.safeParse({ id: 'a b', trigger: 'UNASSIGNED', afterMinutes: 5 }).success).toBe(false)
  })

  it('最多 10 级', () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ id: `s${i}`, trigger: 'UNASSIGNED', afterMinutes: 5, telegram: true }))
    expect(escalationStepsSchema.safeParse(many).success).toBe(false)
  })
})

describe('新老格式共存', () => {
  const raw = [
    { level: 'L2', targetGroup: 'g-l2' },
    { id: 'p1', trigger: 'UNASSIGNED', afterMinutes: 10, notifyRoles: ['SOC_MANAGER'] },
    { id: 'bad', trigger: 'NOPE' },
    null,
  ]

  it('parsePolicySteps 只取合法的新格式，坏条目逐条丢弃', () => {
    const steps = parsePolicySteps(raw)
    expect(steps.map((s) => s.id)).toEqual(['p1'])
    expect(hasPolicySteps(raw)).toBe(true)
    expect(hasPolicySteps([{ level: 'L2', targetGroup: 'x' }])).toBe(false)
    expect(parsePolicySteps('[]')).toEqual([])
  })

  it('老格式条目单独取出，保存规则时原样保留', () => {
    expect(legacyEscalationEntries(raw)).toEqual([{ level: 'L2', targetGroup: 'g-l2' }])
  })

  it('违约升级的目标组解析不再把新格式当成老配置', () => {
    expect(legacy.parseEscalations(raw)).toEqual([{ level: 'L2', targetGroup: 'g-l2' }])
  })
})

// ============================ 触发判定 ============================

describe('触发判定', () => {
  it('UNASSIGNED：没人负责且超时才触发；有人认领后不再触发', () => {
    const s = step({ trigger: 'UNASSIGNED', afterMinutes: 10 })
    expect(isStepDue(s, ticket(), { bh: null }, at(9))).toBe(false)
    expect(isStepDue(s, ticket(), { bh: null }, at(10))).toBe(true)
    expect(isStepDue(s, ticket({ assigneeId: 'u1' }), { bh: null }, at(60))).toBe(false)
  })

  it('NO_RESPONSE：只在仍处于 NEW 时成立', () => {
    const s = step({ trigger: 'NO_RESPONSE', afterMinutes: 10 })
    expect(isStepDue(s, ticket(), { bh: null }, at(11))).toBe(true)
    expect(isStepDue(s, ticket({ status: 'IN_PROGRESS' }), { bh: null }, at(11))).toBe(false)
  })

  it('UNRESOLVED：已解决 / 已关闭 / 挂起中都不触发', () => {
    const s = step({ trigger: 'UNRESOLVED', afterMinutes: 60 })
    expect(isStepDue(s, ticket({ status: 'IN_PROGRESS', assigneeId: 'u' }), { bh: null }, at(61))).toBe(true)
    expect(isStepDue(s, ticket({ status: 'RESOLVED' }), { bh: null }, at(600))).toBe(false)
    expect(isStepDue(s, ticket({ status: 'CLOSED' }), { bh: null }, at(600))).toBe(false)
    expect(
      isStepDue(s, ticket({ status: 'PENDING', slaStatus: sla({ pausedAt: at(5).toISOString() }) }), { bh: null }, at(600))
    ).toBe(false)
  })

  it('累计暂停时长从已过时间里扣掉', () => {
    const t = ticket({ status: 'IN_PROGRESS', slaStatus: sla({ totalPausedMs: 30 * 60_000 }) })
    expect(elapsedMinutes(t, null, at(70))).toBe(40)
    expect(isStepDue(step({ trigger: 'UNRESOLVED', afterMinutes: 60 }), t, { bh: null }, at(70))).toBe(false)
    expect(isStepDue(step({ trigger: 'UNRESOLVED', afterMinutes: 60 }), t, { bh: null }, at(90))).toBe(true)
  })

  it('SLA_PERCENT：按节点时限的百分比触发，节点完成后不再触发', () => {
    const s75 = step({ trigger: 'SLA_PERCENT', afterMinutes: undefined, slaNode: 'resolve', percent: 75 })
    const t = ticket({ status: 'IN_PROGRESS', assigneeId: 'u' })
    expect(slaPercentUsed(t.slaStatus, 'resolve', null, at(120))).toBeCloseTo(50)
    expect(isStepDue(s75, t, { bh: null }, at(179))).toBe(false)
    expect(isStepDue(s75, t, { bh: null }, at(180))).toBe(true)
    // 超期后继续涨：超期半个时限 = 150%
    expect(slaPercentUsed(t.slaStatus, 'resolve', null, at(360))).toBeCloseTo(150)
    // 首响已完成：首响百分比不再给值
    const responded = sla({ firstResponseAt: at(3).toISOString() })
    expect(slaPercentUsed(responded, 'firstResponse', null, at(100))).toBeNull()
  })

  it('工作时间口径：夜间不累计，非工作时间不会把「未解决 X 分钟」顶到点', () => {
    // 周一 09:00-18:00（UTC），周一 17:00 建单
    const bh = { workDays: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00', timezone: 'UTC', holidays: [] }
    const created = new Date('2026-10-19T17:00:00.000Z') // 周一
    const t = { status: 'IN_PROGRESS', assigneeId: 'u', createdAt: created, slaStatus: sla({ attachedAt: created.toISOString() }) }
    const s = step({ trigger: 'UNRESOLVED', afterMinutes: 120 })
    // 周二 02:00：自然时间已过 9 小时，工作时间只过了 60 分钟
    expect(isStepDue(s, t, { bh }, new Date('2026-10-20T02:00:00.000Z'))).toBe(false)
    // 周二 10:00：工作时间 120 分钟
    expect(isStepDue(s, t, { bh }, new Date('2026-10-20T10:00:00.000Z'))).toBe(true)
    // 7x24 口径下同一时刻按自然时间早就到点
    expect(isStepDue(s, t, { bh: { ...bh, mode: '24x7' as const } }, new Date('2026-10-20T02:00:00.000Z'))).toBe(true)
  })

  describe('D5 秒级精度：阈值不提前触发', () => {
    const sec = (min: number, s: number) => new Date(T0.getTime() + min * 60_000 + s * 1000)

    it('SLA_PERCENT（7x24）：差 30 秒到 75% 不触发，到点触发', () => {
      // 240 分钟时限，75% = 第 180 分钟。此前剩余分钟向下取整，第 179:30 就算成 75%
      const s75 = step({ trigger: 'SLA_PERCENT', afterMinutes: undefined, slaNode: 'resolve', percent: 75 })
      const t = ticket({ status: 'IN_PROGRESS', assigneeId: 'u' })
      expect(slaPercentUsed(t.slaStatus, 'resolve', null, sec(179, 30))).toBeLessThan(75)
      expect(isStepDue(s75, t, { bh: null }, sec(179, 30))).toBe(false)
      expect(isStepDue(s75, t, { bh: null }, sec(179, 59))).toBe(false)
      expect(isStepDue(s75, t, { bh: null }, at(180))).toBe(true)
      // 超期部分同样按秒：时限 240，超期 120 分钟 = 150%，差 30 秒不到
      const s150 = step({ trigger: 'SLA_PERCENT', afterMinutes: undefined, slaNode: 'resolve', percent: 150 })
      expect(isStepDue(s150, t, { bh: null }, sec(359, 30))).toBe(false)
      expect(isStepDue(s150, t, { bh: null }, at(360))).toBe(true)
    })

    it('SLA_PERCENT：截止点带秒（挂单时刻不在整分）也不提前', () => {
      const attached = sec(0, 40)
      const t = ticket({
        status: 'IN_PROGRESS',
        assigneeId: 'u',
        slaStatus: sla({ attachedAt: attached.toISOString(), resolveDue: new Date(attached.getTime() + 100 * 60_000).toISOString() }),
      })
      const s50 = step({ trigger: 'SLA_PERCENT', afterMinutes: undefined, slaNode: 'resolve', percent: 50 })
      expect(isStepDue(s50, t, { bh: null }, sec(50, 39))).toBe(false)
      expect(isStepDue(s50, t, { bh: null }, sec(50, 40))).toBe(true)
    })

    it('UNRESOLVED / UNASSIGNED / NO_RESPONSE（7x24）：不足整分钟不算到点；累计暂停不足一分钟也照扣', () => {
      for (const trigger of ['UNRESOLVED', 'UNASSIGNED', 'NO_RESPONSE'] as const) {
        const s10 = step({ trigger, afterMinutes: 10 })
        expect(isStepDue(s10, ticket(), { bh: null }, sec(9, 59))).toBe(false)
        expect(isStepDue(s10, ticket(), { bh: null }, at(10))).toBe(true)
      }
      // 暂停 30 秒：此前向下取整成 0 不扣，第 60 分钟就触发；现在要到 60:30
      const t = ticket({ status: 'IN_PROGRESS', slaStatus: sla({ totalPausedMs: 30_000 }) })
      const s60 = step({ trigger: 'UNRESOLVED', afterMinutes: 60 })
      expect(isStepDue(s60, t, { bh: null }, at(60))).toBe(false)
      expect(isStepDue(s60, t, { bh: null }, sec(60, 30))).toBe(true)
    })

    it('工作时间口径：整分钟精度，只会晚不会早', () => {
      const bh = { workDays: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00', timezone: 'UTC', holidays: [] }
      const mon = (h: number, m: number, s = 0) => new Date(Date.UTC(2026, 9, 19, h, m, s))
      // 周一 09:00:30 建单，未解决 10 分钟：真实到点 09:10:30，之前一律不触发
      const created = mon(9, 0, 30)
      const t = { status: 'IN_PROGRESS', assigneeId: 'u', createdAt: created, slaStatus: sla({ attachedAt: created.toISOString() }) }
      const s10 = step({ trigger: 'UNRESOLVED', afterMinutes: 10 })
      expect(isStepDue(s10, t, { bh }, mon(9, 10, 0))).toBe(false)
      expect(isStepDue(s10, t, { bh }, mon(9, 10, 29))).toBe(false)
      expect(isStepDue(s10, t, { bh }, mon(9, 11, 0))).toBe(true)

      // 周一 09:00 挂单、13:00 截止（240 工作分钟），75% 真实到点 12:00
      const s = sla({ attachedAt: mon(9, 0).toISOString(), resolveDue: mon(13, 0).toISOString() })
      const tk = { status: 'IN_PROGRESS', assigneeId: 'u', createdAt: mon(9, 0), slaStatus: s }
      const s75 = step({ trigger: 'SLA_PERCENT', afterMinutes: undefined, slaNode: 'resolve', percent: 75 })
      expect(isStepDue(s75, tk, { bh }, mon(11, 59, 30))).toBe(false)
      expect(isStepDue(s75, tk, { bh }, mon(12, 0, 0))).toBe(true)
    })
  })

  it('NO_RESPONSE：状态还在 NEW 但已有公开回复（firstResponseAt）就不再触发', () => {
    const s = step({ trigger: 'NO_RESPONSE', afterMinutes: 10 })
    expect(isStepDue(s, ticket(), { bh: null }, at(30))).toBe(true)
    const replied = ticket({ slaStatus: sla({ firstResponseAt: at(5).toISOString() }) })
    expect(isStepDue(s, replied, { bh: null }, at(30))).toBe(false)
  })

  it('优先级只升不降', () => {
    expect(raisedPriority('P3', 'P1')).toBe('P1')
    expect(raisedPriority('P1', 'P2')).toBeNull()
    expect(raisedPriority('P2', 'P2')).toBeNull()
    expect(raisedPriority('P2', null)).toBeNull()
  })
})

describe('挂起恢复后的 SLA 百分比', () => {
  // 100 分钟解决时限（7x24），第 50 分钟挂起 1000 分钟：恢复时 updateSlaMilestone 把截止点顺延到 1100
  const s100 = step({ trigger: 'SLA_PERCENT', afterMinutes: undefined, slaNode: 'resolve', percent: 75 })
  const timing = {
    business: { firstResponseMinutes: 15, firstHandleMinutes: 30, resolveMinutes: 100, closeMinutes: 200 },
    nonBusiness: { firstResponseMinutes: 15, firstHandleMinutes: 30, resolveMinutes: 100, closeMinutes: 200 },
  }
  const resumed = sla({ resolveDue: at(1100).toISOString(), totalPausedMs: 1000 * 60_000 })
  const t = ticket({ status: 'IN_PROGRESS', assigneeId: 'u', slaStatus: resumed })

  it('恢复瞬间仍是挂起前的 50%，不会被挂起时长顶到 95%', () => {
    expect(slaPercentUsed(resumed, 'resolve', null, at(1050), 100)).toBeCloseTo(50)
    // 拿不到规则时限时的退化口径同样扣掉挂起
    expect(slaPercentUsed(resumed, 'resolve', null, at(1050))).toBeCloseTo(50)
    expect(isStepDue(s100, t, { bh: null, timing }, at(1050))).toBe(false)
  })

  it('恢复后再走 25 分钟到 75% 才触发', () => {
    expect(isStepDue(s100, t, { bh: null, timing }, at(1074))).toBe(false)
    expect(isStepDue(s100, t, { bh: null, timing }, at(1075))).toBe(true)
  })
})

describe('预算以挂单时的时限为准（事后改规则时限不影响存量单）', () => {
  const s50 = step({ trigger: 'SLA_PERCENT', afterMinutes: undefined, slaNode: 'resolve', percent: 50 })
  // 挂单时解决时限 240（截止点 = 第 240 分钟），之后规则改成 480
  const changedRule = {
    business: { firstResponseMinutes: 15, firstHandleMinutes: 30, resolveMinutes: 480, closeMinutes: 960 },
    nonBusiness: { firstResponseMinutes: 15, firstHandleMinutes: 30, resolveMinutes: 480, closeMinutes: 960 },
  }

  it('slaStatus 里有挂单时的预算：第 120 分钟是 50%，不受规则改成 480 影响', () => {
    const s = sla({ budgets: { firstResponse: 15, firstHandle: 30, resolve: 240, close: 480 } })
    expect(policy.nodeBudgetMinutes(s, 'resolve', { bh: null, timing: changedRule })).toBe(240)
    const t = ticket({ status: 'IN_PROGRESS', assigneeId: 'u', slaStatus: s })
    expect(isStepDue(s50, t, { bh: null, timing: changedRule }, at(119))).toBe(false)
    expect(isStepDue(s50, t, { bh: null, timing: changedRule }, at(120))).toBe(true)
  })

  it('buildSlaStatus 写下所选那组时限作预算；重开换成重开时刻那组', async () => {
    const { buildSlaStatus, updateSlaMilestone } = await import('../../server/services/sla')
    const bh = { mode: '24x7' as const, workDays: [1], startTime: '09:00', endTime: '18:00', timezone: 'UTC', holidays: [] }
    const rule = {
      id: 'r',
      name: 'r',
      businessHours: bh,
      businessHoursConfig: { firstResponseMinutes: 15, firstHandleMinutes: 30, resolveMinutes: 240, closeMinutes: 480 },
      nonBusinessHoursConfig: { firstResponseMinutes: 15, firstHandleMinutes: 30, resolveMinutes: 240, closeMinutes: 480 },
    }
    const built = buildSlaStatus(rule, T0)
    expect(built.budgets).toEqual({ firstResponse: 15, firstHandle: 30, resolve: 240, close: 480 })
    const reopened = updateSlaMilestone(
      { ...built, resolvedAt: at(100).toISOString() },
      'RESOLVED',
      'REOPENED',
      at(1000),
      { ...rule, businessHoursConfig: { ...rule.businessHoursConfig, resolveMinutes: 480 } }
    )
    expect(reopened.budgets?.resolve).toBe(480)
    expect(reopened.budgets?.firstResponse).toBe(15)
    expect(reopened.resolveDue).toBe(at(1480).toISOString())
  })

  it('先重开再改挂规则：解决截止点从重开时刻起算，不会一改优先级就超期', async () => {
    const { rebuildSlaStatusForRule } = await import('../../server/services/sla')
    const rule = {
      id: 'r2',
      name: 'r2',
      businessHours: { mode: '24x7', workDays: [1], startTime: '09:00', endTime: '18:00', timezone: 'UTC', holidays: [] },
      businessHoursConfig: { firstResponseMinutes: 15, firstHandleMinutes: 30, resolveMinutes: 120, closeMinutes: 240 },
      nonBusinessHoursConfig: { firstResponseMinutes: 15, firstHandleMinutes: 30, resolveMinutes: 120, closeMinutes: 240 },
    }
    const old = sla({ firstResponseAt: at(5).toISOString(), reopenedAt: at(1000).toISOString(), reopenCount: 1, resolveDue: at(1240).toISOString() })
    const next = rebuildSlaStatusForRule(old, rule, T0)
    expect(next.resolveDue).toBe(at(1120).toISOString())
    expect(next.budgets?.resolve).toBe(120)
    // 首响已完成：截止点与预算都不动
    expect(next.firstResponseDue).toBe(old.firstResponseDue)
    expect(slaPercentUsed(next, 'resolve', null, at(1060), policy.nodeBudgetMinutes(next, 'resolve', { bh: null }))).toBeCloseTo(50)
  })
})

describe('生效时刻（新增级别 / 授权激活不对存量单集中触发）', () => {
  it('时长类从 max(起算点, 生效时刻) 起算', () => {
    const s = step({ trigger: 'UNRESOLVED', afterMinutes: 60 })
    const t = ticket({ status: 'IN_PROGRESS', assigneeId: 'u' })
    // 工单已开 10 小时，级别 9 小时 30 分时才上线：再过 30 分钟才到 60
    expect(isStepDue(s, t, { bh: null, activeSince: at(570) }, at(600))).toBe(false)
    expect(isStepDue(s, t, { bh: null, activeSince: at(570) }, at(630))).toBe(true)
  })

  it('百分比类：生效那一刻已越过阈值的单不再触发，生效后才越过的照常触发', () => {
    const s75 = step({ trigger: 'SLA_PERCENT', afterMinutes: undefined, slaNode: 'resolve', percent: 75 })
    const t = ticket({ status: 'IN_PROGRESS', assigneeId: 'u' })
    // 解决时限 240：生效于第 200 分钟（已 83%）→ 不触发
    expect(isStepDue(s75, t, { bh: null, activeSince: at(200) }, at(210))).toBe(false)
    // 生效于第 100 分钟（42%）→ 第 180 分钟到 75% 触发
    expect(isStepDue(s75, t, { bh: null, activeSince: at(100) }, at(180))).toBe(true)
  })

  it('保存规则：ID 与触发条件都没变沿用旧生效时刻，新增或改了条件的重新盖章，客户端值不认', () => {
    const old = [{ ...step({ id: 'a' }), activatedAt: '2026-01-01T00:00:00.000Z' }, { ...step({ id: 'b' }), activatedAt: '2026-01-01T00:00:00.000Z' }]
    const now = new Date('2026-10-22T00:00:00.000Z')
    const out = policy.stampActivation(
      [step({ id: 'a' }), step({ id: 'b', afterMinutes: 5 }), { ...step({ id: 'c' }), activatedAt: '2000-01-01T00:00:00.000Z' }],
      old,
      now
    )
    expect(out.map((s) => s.activatedAt)).toEqual(['2026-01-01T00:00:00.000Z', now.toISOString(), now.toISOString()])
  })
})

describe('起算点与重开', () => {
  it('UNASSIGNED 从最近一次变成无负责人起算（取消指派 / 改派给组后重新计时）', () => {
    const s = step({ trigger: 'UNASSIGNED', afterMinutes: 30 })
    const t = ticket({ unassignedSince: at(100) })
    expect(isStepDue(s, t, { bh: null }, at(120))).toBe(false)
    expect(isStepDue(s, t, { bh: null }, at(130))).toBe(true)
  })

  it('重开后 UNRESOLVED 从重开时刻起算，解决节点百分比也按本轮起点', () => {
    const reopened = sla({
      reopenedAt: at(1000).toISOString(),
      reopenCount: 1,
      resolveDue: at(1240).toISOString(),
    })
    const t = ticket({ status: 'REOPENED', assigneeId: 'u', slaStatus: reopened })
    expect(isStepDue(step({ trigger: 'UNRESOLVED', afterMinutes: 60 }), t, { bh: null }, at(1030))).toBe(false)
    expect(isStepDue(step({ trigger: 'UNRESOLVED', afterMinutes: 60 }), t, { bh: null }, at(1060))).toBe(true)
    expect(slaPercentUsed(reopened, 'resolve', null, at(1120))).toBeCloseTo(50)
  })

  it('幂等键带重开轮次：第 0 轮不带后缀（兼容首版数据），重开后级别重新开放', () => {
    expect(policy.policyStepKey('lvl', sla())).toBe('lvl')
    expect(policy.policyStepKey('lvl', sla({ reopenCount: 2 }))).toBe('lvl@r2')
  })
})

// ============================ 负责人兜底 ============================

function lookups(opts: {
  groups?: Record<string, { members: string[]; managerId?: string | null }>
  active?: string[]
  duty?: { id: string; name: string } | null
}) {
  return {
    async groupStatus(g: string) {
      const x = opts.groups?.[g]
      return x
        ? { exists: true, activeMemberIds: x.members, managerId: x.managerId ?? null }
        : { exists: false, activeMemberIds: [], managerId: null }
    },
    async isActiveUser(id: string) {
      return (opts.active ?? []).includes(id)
    },
    async dutyManager() {
      return opts.duty === undefined ? { id: 'mgr', name: '主管' } : opts.duty
    },
  }
}

describe('升级后不能无人负责', () => {
  const cur = { assigneeId: 'u1', assignmentGroup: 'l1' }

  it('改派到有在职成员的组：清空负责人交给组池', async () => {
    const r = await runner.resolveOwnership({ type: 'GROUP', group: 'l2' }, cur, lookups({ groups: { l2: { members: ['a'] } } }))
    expect(r).toEqual({ assigneeId: null, group: 'l2', fallbackReason: null })
  })

  it('目标组全员停用：回退值班主管并记原因', async () => {
    const r = await runner.resolveOwnership({ type: 'GROUP', group: 'l2' }, cur, lookups({ groups: { l2: { members: [] } } }))
    expect(r).toEqual({ assigneeId: 'mgr', group: 'l1', fallbackReason: 'GROUP_NO_ACTIVE_MEMBERS' })
  })

  it('目标组不存在：回退值班主管', async () => {
    const r = await runner.resolveOwnership({ type: 'GROUP', group: 'ghost' }, cur, lookups({}))
    expect(r.assigneeId).toBe('mgr')
    expect(r.fallbackReason).toBe('GROUP_NOT_FOUND')
  })

  it('改派给组长：组长在职给组长；组长不在职但组里有人交组池；组里也没人找主管', async () => {
    expect(
      await runner.resolveOwnership({ type: 'GROUP_MANAGER', group: 'l2' }, cur, lookups({ groups: { l2: { members: ['a'], managerId: 'boss' } } }))
    ).toEqual({ assigneeId: 'boss', group: 'l2', fallbackReason: null })
    expect(
      await runner.resolveOwnership({ type: 'GROUP_MANAGER', group: 'l2' }, cur, lookups({ groups: { l2: { members: ['a'] } } }))
    ).toEqual({ assigneeId: null, group: 'l2', fallbackReason: 'GROUP_MANAGER_UNAVAILABLE' })
    expect(
      (await runner.resolveOwnership({ type: 'GROUP_MANAGER', group: 'l2' }, cur, lookups({ groups: { l2: { members: [] } } }))).fallbackReason
    ).toBe('GROUP_NO_ACTIVE_MEMBERS')
  })

  it('ON_CALL：有值班人就改派给他（全租户表保持原组）；没人 / 读排班失败 / 没有查找都按值班主管处理并留痕', async () => {
    const withOnCall = (onCall: NonNullable<Parameters<typeof runner.resolveOwnership>[2]['onCall']>) => ({ ...lookups({}), onCall })
    expect(
      await runner.resolveOwnership({ type: 'ON_CALL' }, cur, withOnCall(async () => ({ id: 'oc', name: 'oc', group: null, scheduleId: 's1' })))
    ).toEqual({ assigneeId: 'oc', group: 'l1', fallbackReason: null, onCallScheduleId: 's1' })
    expect(
      await runner.resolveOwnership({ type: 'ON_CALL', scheduleId: 's2' }, cur, withOnCall(async () => ({ id: 'oc', name: 'oc', group: 'night', scheduleId: 's2' })))
    ).toMatchObject({ assigneeId: 'oc', group: 'night' })
    expect(await runner.resolveOwnership({ type: 'ON_CALL' }, cur, withOnCall(async () => null))).toMatchObject({
      assigneeId: 'mgr',
      fallbackReason: 'ON_CALL_NOT_AVAILABLE',
    })
    expect(
      await runner.resolveOwnership({ type: 'ON_CALL' }, cur, withOnCall(async () => { throw new Error('db down') }))
    ).toMatchObject({ assigneeId: 'mgr', fallbackReason: 'ON_CALL_NOT_AVAILABLE' })
    expect(await runner.resolveOwnership({ type: 'ON_CALL' }, cur, lookups({}))).toMatchObject({
      assigneeId: 'mgr',
      fallbackReason: 'ON_CALL_NOT_AVAILABLE',
    })
  })

  it('不改派：负责人在职或负责组有人就不动；都没有则兜底', async () => {
    expect(await runner.resolveOwnership(null, cur, lookups({ active: ['u1'] }))).toEqual({
      assigneeId: 'u1',
      group: 'l1',
      fallbackReason: null,
    })
    expect(
      await runner.resolveOwnership(null, { assigneeId: null, assignmentGroup: 'l1' }, lookups({ groups: { l1: { members: ['a'] } } }))
    ).toEqual({ assigneeId: null, group: 'l1', fallbackReason: null })
    expect(await runner.resolveOwnership(null, { assigneeId: 'gone', assignmentGroup: null }, lookups({}))).toEqual({
      assigneeId: 'mgr',
      group: null,
      fallbackReason: 'NO_OWNER',
    })
  })

  it('整个租户没有在职主管：保持原状并标 NO_SUPERVISOR', async () => {
    const r = await runner.resolveOwnership({ type: 'DUTY_MANAGER' }, cur, lookups({ duty: null }))
    expect(r).toEqual({ assigneeId: 'u1', group: 'l1', fallbackReason: 'NO_SUPERVISOR' })
  })
})

describe('值班主管挑选', () => {
  // 2026-10-21 是周三；03:00 UTC 不在 09-18 班内
  const night = new Date('2026-10-21T03:00:00.000Z')
  const day = new Date('2026-10-21T10:00:00.000Z')
  const dayShift = { workDays: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00', timezone: 'UTC' }
  const nightShift = { workDays: [1, 2, 3, 4, 5, 6, 0], startTime: '22:00', endTime: '06:00', timezone: 'UTC' }
  const users = [
    { id: 'admin', name: 'A', role: 'OPS_ADMIN', workSchedule: nightShift },
    { id: 'm-day', name: 'D', role: 'SOC_MANAGER', workSchedule: dayShift },
    { id: 'm-night', name: 'N', role: 'SOC_MANAGER', workSchedule: nightShift },
  ]

  it('在岗的主管优先', () => {
    expect(runner.pickDutyManager(users, day)?.id).toBe('m-day')
    expect(runner.pickDutyManager(users, night)?.id).toBe('m-night')
  })

  it('没有在岗主管时，在岗的运维管理员先于不在岗的主管', () => {
    expect(runner.pickDutyManager(users.filter((u) => u.id !== 'm-night'), night)?.id).toBe('admin')
  })

  it('都不在岗也要派人（宁可派给不在岗的主管，也不让工单无人负责）', () => {
    expect(runner.pickDutyManager([users[1]], night)?.id).toBe('m-day')
    expect(runner.pickDutyManager([], night)).toBeNull()
  })
})

describe('文案', () => {
  it('触发条件描述', () => {
    expect(runner.describeTrigger(step({ trigger: 'UNASSIGNED', afterMinutes: 10 }))).toBe('未认领超过 10 分钟')
    expect(
      runner.describeTrigger(step({ trigger: 'SLA_PERCENT', afterMinutes: undefined, slaNode: 'resolve', percent: 75 }))
    ).toBe('解决时限已用 75%')
  })
})

// ============================ 种子默认策略 ============================

describe('种子默认升级策略', () => {
  it('P1 / P2 的默认级别都能通过结构与语义校验', () => {
    const src = readFileSync(resolve(__dirname, '../../prisma/seed.ts'), 'utf8')
    const start = src.indexOf('const defaultEscalations')
    const end = src.indexOf('// SlaRule 没有唯一键', start)
    expect(start).toBeGreaterThan(0)
    // 截出对象字面量，去掉类型标注后按中文环境求值（L 取第一个实参）
    const literal = src
      .slice(start, end)
      .replace(/^const defaultEscalations:[^=]*=/, '')
      .trim()
    const value = new Function('L', `return (${literal})`)((zh: unknown) => zh) as Record<string, unknown[]>
    for (const p of ['P1', 'P2']) {
      const steps = escalationStepsSchema.parse(value[p])
      expect(steps.length).toBeGreaterThan(0)
      expect(validateEscalationSteps(steps)).toBeNull()
      // 必装区没有用户组：默认策略只能用角色 / 值班主管，不能引用组名
      for (const s of steps) {
        expect(s.notifyGroups).toEqual([])
        expect(s.reassign?.group).toBeUndefined()
      }
    }
  })
})

// ============================ 真库层 ============================

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let tenantId = ''
let ruleId = ''
let managerId = ''
let reporterId = ''
const stamp = Date.now()

async function makeTicket(over: Record<string, unknown> = {}) {
  const createdAt = new Date(Date.now() - 3 * 3600_000)
  return prisma.ticket.create({
    data: {
      tenantId,
      ticketNumber: `ESP-${stamp}-${Math.random().toString(36).slice(2, 8)}`,
      title: '升级策略测试',
      description: 'x',
      source: 'MANUAL',
      priority: 'P1',
      status: 'NEW',
      slaRuleId: ruleId,
      createdAt,
      createdById: reporterId,
      slaStatus: sla({ attachedAt: createdAt.toISOString(), resolveDue: new Date(Date.now() + 3600_000).toISOString() }),
      ...over,
    },
  })
}

const asPolicyTicket = (t: any) => ({ ...t })

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  const t = await prisma.tenant.create({ data: { name: 'esp-test ' + stamp }, select: { id: true } })
  tenantId = t.id
  const mk = (username: string, role: string, extra: Record<string, unknown> = {}) =>
    prisma.user.create({
      data: { tenantId, username: `${username}-${stamp}`, email: `${username}-${stamp}@test.local`, password: 'x', name: username, role, status: 'ACTIVE', ...extra },
      select: { id: true },
    })
  managerId = (await mk('esp-mgr', 'SOC_MANAGER')).id
  reporterId = (await mk('esp-reporter', 'CUSTOMER_USER')).id
  await mk('esp-gone', 'L2_ANALYST', { status: 'INACTIVE', assignmentGroups: ['dead-group'] })
  await prisma.userGroup.create({ data: { tenantId, name: 'dead-group', type: 'ASSIGNMENT' } })
  const rule = await prisma.slaRule.create({
    data: {
      tenantId,
      name: 'esp-rule',
      ticketPriority: 'P1',
      businessHours: { mode: '24x7', workDays: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00', timezone: 'UTC', holidays: [] },
      businessHoursConfig: {},
      nonBusinessHoursConfig: {},
      escalations: [
        { level: 'L2', targetGroup: 'dead-group' },
        {
          id: 'unassigned-30',
          trigger: 'UNASSIGNED',
          afterMinutes: 30,
          notifyRoles: ['SOC_MANAGER'],
          reassign: { type: 'GROUP', group: 'dead-group' },
          toLevel: 'L2',
          // 生效时刻早于测试工单，否则存量单按「生效后才开始计时」不会触发
          activatedAt: '2020-01-01T00:00:00.000Z',
        },
      ],
    },
    select: { id: true },
  })
  ruleId = rule.id
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  await prisma.notification.deleteMany({ where: { tenantId } })
  await prisma.slaBreach.deleteMany({ where: { tenantId } })
  await prisma.ticket.deleteMany({ where: { tenantId } })
  await prisma.slaRule.deleteMany({ where: { tenantId } })
  await prisma.userGroup.deleteMany({ where: { tenantId } })
  await prisma.user.deleteMany({ where: { tenantId } })
  await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {})
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('升级策略（真库）', () => {
  const theStep = () =>
    parsePolicySteps([
      { id: 'unassigned-30', trigger: 'UNASSIGNED', afterMinutes: 30, notifyRoles: ['SOC_MANAGER'], reassign: { type: 'GROUP', group: 'dead-group' }, toLevel: 'L2' },
    ])[0]

  it('目标组全员停用：回退主管，记录原因，写时间线；通知不发给报单人', async () => {
    const t = await makeTicket()
    const r = await runner.fireStep(asPolicyTicket(t), ruleId, theStep())
    expect(r.fired).toBe(true)

    const after = await prisma.ticket.findUnique({ where: { id: t.id } })
    expect(after.assigneeId).toBe(managerId)
    expect(after.currentLevel).toBe('L2')

    const rows = await prisma.ticketEscalation.findMany({ where: { tenantId, ticketId: t.id } })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ policyStepId: 'unassigned-30', slaRuleId: ruleId, fallbackReason: 'GROUP_NO_ACTIVE_MEMBERS' })

    const tl = await prisma.ticketTimeline.findMany({ where: { ticketId: t.id, action: 'SLA_ESCALATED' } })
    expect(tl).toHaveLength(1)
    expect(tl[0].description).toContain('负责人 未指派 → ')
    expect(tl[0].metadata).toMatchObject({ fromAssigneeId: null, toAssigneeId: managerId })
    expect(tl[0].metadata.toAssigneeName).toBeTruthy()

    const notes = await prisma.notification.findMany({ where: { tenantId, entityId: t.id } })
    expect(notes.map((n: any) => n.userId)).toContain(managerId)
    expect(notes.map((n: any) => n.userId)).not.toContain(reporterId)
  })

  it('同一级只触发一次：重复与并发调用都只落一条', async () => {
    const t = await makeTicket()
    const [a, b] = await Promise.all([
      runner.fireStep(asPolicyTicket(t), ruleId, theStep()),
      runner.fireStep(asPolicyTicket(t), ruleId, theStep()),
    ])
    expect([a.fired, b.fired].filter(Boolean)).toHaveLength(1)
    const again = await runner.fireStep(asPolicyTicket(t), ruleId, theStep())
    expect(again).toEqual({ fired: false, reason: 'ALREADY_FIRED' })
    expect(await prisma.ticketEscalation.count({ where: { tenantId, ticketId: t.id } })).toBe(1)
  })

  it('读写之间被人认领：条件写不中，整级回滚，不留升级记录', async () => {
    const t = await makeTicket()
    await prisma.ticket.update({ where: { id: t.id }, data: { assigneeId: managerId } })
    const r = await runner.fireStep(asPolicyTicket(t), ruleId, theStep())
    expect(r).toEqual({ fired: false, reason: 'TICKET_CHANGED' })
    expect(await prisma.ticketEscalation.count({ where: { tenantId, ticketId: t.id } })).toBe(0)
  })

  it('快照过期（别人刚把级别升到 L3）：不覆盖，整级回滚', async () => {
    const t = await makeTicket({ status: 'IN_PROGRESS', assigneeId: managerId, currentLevel: 'L1' })
    await prisma.ticket.update({ where: { id: t.id }, data: { currentLevel: 'L3' } })
    const notifyOnly = parsePolicySteps([{ id: 'u60', trigger: 'UNRESOLVED', afterMinutes: 60, notifyRoles: ['SOC_MANAGER'] }])[0]
    expect(await runner.fireStep(asPolicyTicket(t), ruleId, notifyOnly)).toEqual({ fired: false, reason: 'TICKET_CHANGED' })
    const after = await prisma.ticket.findUnique({ where: { id: t.id } })
    expect(after.currentLevel).toBe('L3')
  })

  it('只通知的级别不改工单任何字段', async () => {
    const t = await makeTicket({ status: 'IN_PROGRESS', assigneeId: managerId, currentLevel: 'L3', assignmentGroup: 'dead-group' })
    const notifyOnly = parsePolicySteps([{ id: 'u60b', trigger: 'UNRESOLVED', afterMinutes: 60, notifyRoles: ['SOC_MANAGER'], toLevel: 'L2' }])[0]
    const r = await runner.fireStep(asPolicyTicket(t), ruleId, notifyOnly)
    expect(r.fired).toBe(true)
    const after = await prisma.ticket.findUnique({ where: { id: t.id } })
    expect(after).toMatchObject({ currentLevel: 'L3', assigneeId: managerId, assignmentGroup: 'dead-group', priority: 'P1' })
  })

  it('巡检：到点触发一次，再跑不重复；已解决的单不触发', async () => {
    const open = await makeTicket()
    const done = await makeTicket({ status: 'RESOLVED' })
    await runner.runEscalationPolicies(new Date())
    await runner.runEscalationPolicies(new Date())
    expect(await prisma.ticketEscalation.count({ where: { tenantId, ticketId: open.id } })).toBe(1)
    expect(await prisma.ticketEscalation.count({ where: { tenantId, ticketId: done.id } })).toBe(0)
  })

  it('规则配了升级策略时，违约老升级让位（不占坑、不升级）', async () => {
    const t = await makeTicket()
    const breach = await prisma.slaBreach.create({
      data: { tenantId, ticketId: t.id, ticketNumber: t.ticketNumber, slaRuleId: ruleId, breachedNode: 'resolve', dueAt: new Date(), breachedAt: new Date(), delayMinutes: 1 },
    })
    const r = await legacy.escalateOnBreach(breach.id)
    expect(r).toEqual({ escalated: false, reason: 'POLICY_MANAGED' })
    const b = await prisma.slaBreach.findUnique({ where: { id: breach.id } })
    expect(b.escalated).toBe(false)
  })
})
