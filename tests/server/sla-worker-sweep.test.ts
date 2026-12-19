// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi } from 'vitest'

/**
 * SLA 巡检必须扫到 RESOLVED 工单：关闭时限只在 RESOLVED 阶段计时，
 * 以前查询条件把 RESOLVED 排除掉，「解决后迟迟不关单」永远判不出违约。
 */
const h = vi.hoisted(() => ({
  processors: new Map<string, (job?: unknown) => Promise<unknown>>(),
  findManyWhere: [] as any[],
  batch: [] as any[],
  breaches: [] as any[],
}))

vi.mock('bullmq', () => ({
  Worker: class {
    constructor(name: string, fn: (job?: unknown) => Promise<unknown>) {
      h.processors.set(name, fn)
    }
    on() {}
  },
}))
vi.mock('../../server/lib/redis', () => ({ getRedisConnection: () => ({}) }))
vi.mock('../../server/lib/queue', () => ({ slaCheckQueue: { upsertJobScheduler: vi.fn() } }))
vi.mock('../../server/services/notification', () => ({ triggerNotification: vi.fn() }))
vi.mock('../../server/services/automation-events', () => ({
  enqueueAutomation: vi.fn(),
  buildTicketFacts: () => ({}),
}))
vi.mock('../../server/services/escalation', () => ({ escalateOnBreach: vi.fn(async () => ({ escalated: false })) }))
vi.mock('../../server/lib/prisma', () => ({
  prisma: {
    ticket: {
      findMany: vi.fn(async (args: any) => {
        h.findManyWhere.push(args.where)
        const out = h.batch
        h.batch = []
        return out
      }),
    },
    slaRule: { findMany: vi.fn(async () => []) },
    slaBreach: {
      create: vi.fn(async (args: any) => {
        h.breaches.push(args.data)
        return { id: `b${h.breaches.length}` }
      }),
    },
    ticketTimeline: { create: vi.fn(async () => ({})) },
    $executeRaw: vi.fn(async () => 1),
  },
}))

await import('../../server/workers/sla.worker')

describe('sla-check 巡检', () => {
  it('RESOLVED 工单参与巡检，过了 closeDue 判关闭违约，其余节点不追判', async () => {
    h.batch = [
      {
        id: 'tk1', tenantId: 't1', ticketNumber: 'INC-1', title: 'x', priority: 'P2', status: 'RESOLVED',
        slaRuleId: 'r1', assigneeId: null, assignmentGroup: null, createdById: null, assignee: null,
        slaStatus: {
          slaRuleId: 'r1', slaRuleName: 'r1', attachedAt: '2026-01-05T09:00:00.000Z',
          firstResponseDue: '2026-01-05T09:15:00.000Z',
          firstHandleDue: '2026-01-05T09:30:00.000Z',
          resolveDue: '2026-01-05T13:00:00.000Z',
          closeDue: '2026-01-05T17:00:00.000Z',
          firstResponseAt: '2026-01-05T09:10:00.000Z',
          firstHandleAt: null, // TRIAGE -> RESOLVED，没经过 IN_PROGRESS
          resolvedAt: '2026-01-05T09:20:00.000Z',
          closedAt: null,
          breached: false, breachedNodes: [], warnedNodes: [],
          pausedAt: null, totalPausedMs: 0,
        },
      },
    ]

    const run = h.processors.get('sla-check')!
    await run()

    const statusFilter = h.findManyWhere[0].status
    expect(statusFilter.notIn).toContain('CLOSED')
    expect(statusFilter.notIn).not.toContain('RESOLVED')
    expect(h.breaches.map((b) => b.breachedNode)).toEqual(['close'])
  })
})
