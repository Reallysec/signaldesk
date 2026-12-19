// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * rematchSlaOnPriorityChange：改优先级后重新匹配 SLA 规则。
 * prisma 全 mock，只看它写了什么、带没带 tenantId、有没有碰 breachedNodes。
 */
const h = vi.hoisted(() => ({
  ticket: null as any,
  rules: [] as any[],
  executeRaw: [] as { sql: string; values: unknown[] }[],
  updateMany: [] as any[],
  timeline: [] as any[],
  findFirstWhere: null as any,
}))

vi.mock('../../server/lib/prisma', () => {
  const tx = {
    ticket: { updateMany: vi.fn(async (args: any) => { h.updateMany.push(args); return { count: 1 } }) },
    ticketTimeline: { create: vi.fn(async (args: any) => { h.timeline.push(args); return {} }) },
    $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      h.executeRaw.push({ sql: strings.join('?'), values })
      return 1
    }),
  }
  return {
    prisma: {
      ticket: {
        findFirst: vi.fn(async (args: any) => {
          h.findFirstWhere = args.where
          return h.ticket
        }),
      },
      slaRule: {
        findMany: vi.fn(async (args: any) =>
          h.rules.filter((r) => r.tenantId === args.where.tenantId && r.ticketPriority === args.where.ticketPriority)
        ),
      },
      $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    },
  }
})

import { rematchSlaOnPriorityChange, buildSlaStatus, type BusinessHours } from '../../server/services/sla'

const BH: BusinessHours = { workDays: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00', timezone: 'UTC', holidays: [] }
const P3 = {
  id: 'rule-p3', tenantId: 't1', name: 'P3 SLA', ticketPriority: 'P3', isDefault: true, priority: 0,
  categories: [], customerIds: [], assignmentGroups: [],
  businessHours: BH,
  businessHoursConfig: { firstResponseMinutes: 60, firstHandleMinutes: 240, resolveMinutes: 1440, closeMinutes: 2880 },
  nonBusinessHoursConfig: { firstResponseMinutes: 60, firstHandleMinutes: 240, resolveMinutes: 1440, closeMinutes: 2880 },
}
const P1 = {
  ...P3, id: 'rule-p1', name: 'P1 SLA', ticketPriority: 'P1',
  businessHours: { ...BH, mode: '24x7' },
  businessHoursConfig: { firstResponseMinutes: 15, firstHandleMinutes: 30, resolveMinutes: 240, closeMinutes: 480 },
}
const OTHER_TENANT_P1 = { ...P1, id: 'rule-other', tenantId: 't2' }

const CREATED = new Date('2026-01-05T10:00:00Z')

beforeEach(() => {
  h.rules = [P3, P1, OTHER_TENANT_P1]
  h.executeRaw = []
  h.updateMany = []
  h.timeline = []
  h.ticket = {
    id: 'tk1', ticketNumber: 'INC-1', priority: 'P1', category: null, customerId: null, assignmentGroup: null,
    createdAt: CREATED, status: 'IN_PROGRESS', slaRuleId: 'rule-p3',
    slaStatus: { ...buildSlaStatus(P3, CREATED), breached: true, breachedNodes: ['firstResponse'] },
  }
})

describe('rematchSlaOnPriorityChange', () => {
  it('P3 -> P1：改挂本租户的 P1 规则，只合并截止时间相关键，不回写 breachedNodes，并记时间线', async () => {
    const changed = await rematchSlaOnPriorityChange('t1', 'tk1', { performedById: 'u1', performedByName: '张三' })
    expect(changed).toBe(true)
    expect(h.findFirstWhere).toMatchObject({ id: 'tk1', tenantId: 't1' })

    expect(h.updateMany).toHaveLength(1)
    expect(h.updateMany[0].where).toEqual({ id: 'tk1', tenantId: 't1' })
    expect(h.updateMany[0].data).toEqual({ slaRuleId: 'rule-p1' })

    expect(h.executeRaw).toHaveLength(1)
    const patch = JSON.parse(h.executeRaw[0].values.find((v) => typeof v === 'string' && v.startsWith('{')) as string)
    expect(patch.slaRuleId).toBe('rule-p1')
    expect(patch).not.toHaveProperty('breachedNodes')
    expect(patch).not.toHaveProperty('breached')
    // 首响已违约，沿用原截止时间；首次处置按 P1 从创建时间重算
    expect(patch.firstResponseDue).toBe(h.ticket.slaStatus.firstResponseDue)
    expect(patch.firstHandleDue).toBe('2026-01-05T10:30:00.000Z')

    expect(h.timeline).toHaveLength(1)
    expect(h.timeline[0].data).toMatchObject({
      ticketId: 'tk1',
      action: 'SLA_UPDATED',
      performedById: 'u1',
      performedByName: '张三',
      isAutomatic: false,
    })
    expect(h.timeline[0].data.metadata).toMatchObject({ fromSlaRuleId: 'rule-p3', toSlaRuleId: 'rule-p1' })
  })

  it('原本没挂 SLA 的单直接写整份 slaStatus', async () => {
    h.ticket = { ...h.ticket, slaRuleId: null, slaStatus: null }
    expect(await rematchSlaOnPriorityChange('t1', 'tk1')).toBe(true)
    expect(h.updateMany[0].data.slaRuleId).toBe('rule-p1')
    expect(h.updateMany[0].data.slaStatus.firstResponseDue).toBe('2026-01-05T10:15:00.000Z')
    expect(h.executeRaw).toHaveLength(0)
  })

  it('规则没变、没匹配到规则、工单已关闭时什么都不写', async () => {
    h.ticket = { ...h.ticket, slaRuleId: 'rule-p1' }
    expect(await rematchSlaOnPriorityChange('t1', 'tk1')).toBe(false)

    h.ticket = { ...h.ticket, slaRuleId: 'rule-p3', priority: 'P2' } // 没有 P2 规则：保留原 SLA
    expect(await rematchSlaOnPriorityChange('t1', 'tk1')).toBe(false)

    h.ticket = { ...h.ticket, priority: 'P1', status: 'CLOSED' }
    expect(await rematchSlaOnPriorityChange('t1', 'tk1')).toBe(false)

    expect(h.updateMany).toHaveLength(0)
    expect(h.timeline).toHaveLength(0)
  })

  it('出错不抛：改优先级本身已成功，SLA 重算失败只记日志', async () => {
    const { prisma } = await import('../../server/lib/prisma')
    ;(prisma.ticket.findFirst as any).mockRejectedValueOnce(new Error('db down'))
    await expect(rematchSlaOnPriorityChange('t1', 'tk1')).resolves.toBe(false)
  })
})
