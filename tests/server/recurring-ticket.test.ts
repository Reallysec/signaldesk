// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * 周期工单（巡检 / 定期检修）的回归测试。
 *
 * 三条不变式：
 *  1. 排期与报表调度同构 —— 启用即 upsert（pattern + tz，tz 缺省走 serverTimezone），
 *     停用即 remove。写死 'Asia/Shanghai' 或忘了停用时删排期，都在这里红。
 *  2. 建单走完整下游链路 —— 工单号、SLA 挂载、自动分派、通知、自动化规则。
 *     少挂一条的表现是「自动建的单不走 SLA」，线上要几周后才发现。
 *  3. 模板失效不静默 —— 抛错的同时把原因落进 lastError，规则保持启用等模板恢复。
 *
 * 全程不碰数据库：这里要验的是编排顺序和失败处理，Prisma 只当记录仪。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'
delete process.env.DEFAULT_TIMEZONE

const schedulerCalls: any[] = []
const removed: string[] = []
const queued: Array<{ queue: string; name: string; data: any }> = []

vi.mock('../../server/lib/queue', () => {
  const mk = (queue: string) => ({
    add: vi.fn(async (name: string, data: unknown) => {
      queued.push({ queue, name, data })
      return { id: 'job' }
    }),
    upsertJobScheduler: vi.fn(async (id: string, repeat: unknown, tmpl: unknown) => {
      schedulerCalls.push({ id, repeat, tmpl })
      return {}
    }),
    removeJobScheduler: vi.fn(async (id: string) => {
      removed.push(id)
      return true
    }),
  })
  return {
    slaAttachQueue: mk('sla-attach'),
    slaCheckQueue: mk('sla-check'),
    notificationQueue: mk('notification'),
    aiTriageQueue: mk('ai-triage'),
    ldapSyncQueue: mk('ldap-sync'),
    retentionQueue: mk('retention'),
    automationQueue: mk('automation'),
    reportQueue: mk('report'),
    recurringTicketQueue: mk('recurring-ticket'),
  }
})

vi.mock('../../server/services/license', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return { ...actual, hasFeature: () => true }
})

const assigned: Array<[string, string]> = []
vi.mock('../../server/services/assignment', () => ({
  autoAssignTicket: vi.fn(async (ticketId: string, tenantId: string) => {
    assigned.push([ticketId, tenantId])
  }),
}))

const notified: any[] = []
vi.mock('../../server/services/notification', () => ({
  triggerNotification: vi.fn(async (event: string, payload: unknown) => {
    notified.push({ event, payload })
  }),
}))

const automations: any[] = []
vi.mock('../../server/services/automation-events', () => ({
  enqueueAutomation: vi.fn((job: unknown) => {
    automations.push(job)
  }),
  buildTicketFacts: (t: Record<string, unknown>) => ({ id: t.id, title: t.title }),
}))

vi.mock('../../server/lib/ticket-number', () => ({
  generateTicketNumber: vi.fn(async () => 'TKT-202609-000042'),
}))

// Prisma 只当记录仪：断言的是「传了什么」，不是「存成了什么」
const db = {
  rule: null as any,
  template: null as any,
  ticketCreateArgs: null as any,
  ruleUpdates: [] as any[],
}

vi.mock('../../server/lib/prisma', () => ({
  prisma: {
    recurringTicket: {
      findFirst: vi.fn(async () => db.rule),
      update: vi.fn(async (args: any) => {
        db.ruleUpdates.push(args)
        return { ...db.rule, ...args.data }
      }),
    },
    ticketTemplate: {
      findFirst: vi.fn(async () => db.template),
    },
    ticket: {
      create: vi.fn(async (args: any) => {
        db.ticketCreateArgs = args
        return { id: 'tkt-1', ...args.data, assignee: null }
      }),
    },
  },
}))

const { runRecurring, syncRecurringScheduler, recurringSchedulerId } = await import(
  '../../server/services/recurring-ticket'
)

const RULE = {
  id: 'rec-1',
  tenantId: 'tenant-1',
  name: '每周防火墙巡检',
  description: '按巡检表逐条核对',
  templateId: 'tpl-1',
  cronExpression: '0 9 * * 1',
  timezone: 'Europe/Berlin',
  enabled: true,
}

const TEMPLATE = {
  id: 'tpl-1',
  tenantId: 'tenant-1',
  name: '防火墙巡检',
  category: 'INSPECTION',
  isActive: true,
  defaultValues: { priority: 'P2', tags: ['巡检'], source: 'MANUAL' },
  customFields: [{ key: 'x', label: 'X' }],
}

beforeEach(() => {
  schedulerCalls.length = 0
  removed.length = 0
  queued.length = 0
  assigned.length = 0
  notified.length = 0
  automations.length = 0
  db.rule = { ...RULE }
  db.template = { ...TEMPLATE }
  db.ticketCreateArgs = null
  db.ruleUpdates = []
})

// ============================ 排期 ============================

describe('syncRecurringScheduler', () => {
  it('启用时按 cron + 时区注册排期', async () => {
    await syncRecurringScheduler(RULE)

    expect(schedulerCalls).toHaveLength(1)
    expect(schedulerCalls[0].id).toBe(recurringSchedulerId('rec-1'))
    expect(schedulerCalls[0].repeat).toEqual({ pattern: '0 9 * * 1', tz: 'Europe/Berlin' })
    expect(schedulerCalls[0].tmpl.data).toEqual({
      kind: 'recurring',
      tenantId: 'tenant-1',
      recurringId: 'rec-1',
    })
  })

  it('时区留空回落到 serverTimezone()，不写死东八区之外的任何常量', async () => {
    process.env.DEFAULT_TIMEZONE = 'UTC'
    await syncRecurringScheduler({ ...RULE, timezone: '' })
    expect(schedulerCalls[0].repeat.tz).toBe('UTC')
    delete process.env.DEFAULT_TIMEZONE
  })

  it('停用即删除排期 —— 否则规则关了 BullMQ 还在按点建单', async () => {
    await syncRecurringScheduler({ ...RULE, enabled: false })
    expect(schedulerCalls).toHaveLength(0)
    expect(removed).toEqual([recurringSchedulerId('rec-1')])
  })
})

// ============================ 执行 ============================

describe('runRecurring', () => {
  it('规则不存在/已停用返回 null，不建单', async () => {
    db.rule = null
    await expect(runRecurring('rec-1', 'tenant-1')).resolves.toBeNull()
    expect(db.ticketCreateArgs).toBeNull()
  })

  it('按模板默认值建单，并走完手工建单的整条下游链路', async () => {
    const ticketId = await runRecurring('rec-1', 'tenant-1')
    expect(ticketId).toBe('tkt-1')

    const data = db.ticketCreateArgs.data
    expect(data.ticketNumber).toBe('TKT-202609-000042')
    expect(data.tenantId).toBe('tenant-1')
    expect(data.priority).toBe('P2')
    expect(data.tags).toEqual(['巡检'])
    // 模板没给标题/描述 → 回落到规则本身（Ticket.title/description 非空）
    expect(data.title).toBe('每周防火墙巡检')
    expect(data.description).toBe('按巡检表逐条核对')
    expect(data.category).toBe('INSPECTION')
    // 模板的 customFields 是字段**定义**数组，不该被搬进工单的值字典
    expect(data.customFields).toEqual({})

    expect(queued.filter((q) => q.queue === 'sla-attach')).toHaveLength(1)
    // 巡检单**不走** AI 分诊：优先级与分类全由模板写死，没有可推断的东西，
    // 让 AI 把模板里已写明的结论再算一遍，每个 cron 点烧一次 token 就是持续成本
    expect(queued.filter((q) => q.queue === 'ai-triage')).toHaveLength(0)
    expect(assigned).toEqual([['tkt-1', 'tenant-1']])
    expect(notified[0].event).toBe('TICKET_CREATED')
    expect(automations[0].trigger).toBe('TICKET_CREATED')

    const update = db.ruleUpdates.at(-1).data
    expect(update.lastTicketId).toBe('tkt-1')
    expect(update.lastError).toBeNull()
    expect(update.totalCreated).toEqual({ increment: 1 })
  })

  it('模板被删/停用：抛错并把原因落进 lastError，规则不自动停用', async () => {
    db.template = null

    await expect(runRecurring('rec-1', 'tenant-1')).rejects.toThrow()
    expect(db.ticketCreateArgs).toBeNull()

    const update = db.ruleUpdates.at(-1).data
    expect(update.lastError).toContain('模板')
    // 停用是静默的，运维想起来时已经漏了几个巡检周期 —— 保持启用，模板恢复即自愈
    expect(update.enabled).toBeUndefined()
  })
})

describe('assertValidCron', () => {
  it('非法 cron 或时区在落库前就抛 400，不留一条永远不跑的启用规则', async () => {
    const { assertValidCron } = await import('../../server/services/recurring-ticket')
    expect(() => assertValidCron('not a cron')).toThrow()
    expect(() => assertValidCron('0 9 * * 1-5', 'Mars/Olympus')).toThrow()
    try {
      assertValidCron('not a cron')
    } catch (err) {
      expect((err as { status?: number }).status).toBe(400)
    }
    expect(() => assertValidCron('0 9 * * 1-5', 'Asia/Shanghai')).not.toThrow()
    expect(() => assertValidCron('*/5 * * * *')).not.toThrow()
  })
})
