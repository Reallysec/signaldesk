// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { peerRefsOf, redactRelationEntry } from '../../server/services/relation-timeline'

const hidden = { ids: new Set(['tk-h']), numbers: new Set(['TKT-202610-000009']) }

describe('关联类时间线收窄（relation-timeline）', () => {
  it('对端从 metadata id 与 description 单号两处认', () => {
    expect(
      peerRefsOf({ action: 'RELATION_ADDED', description: '同一告警再次触发，前序工单 TKT-202610-000009', metadata: { previousTicketId: 'tk-h' } })
    ).toEqual({ ids: ['tk-h'], numbers: ['TKT-202610-000009'] })
    // 非关联记录不认
    expect(peerRefsOf({ action: 'UPDATED', description: 'TKT-202610-000009', metadata: null })).toEqual({ ids: [], numbers: [] })
  })

  it('老手工记录只有 description：命中单号即收成计数', () => {
    const out = redactRelationEntry({ action: 'RELATION_ADDED', description: 'Admin 关联了工单 TKT-202610-000009（RELATES_TO）', metadata: null }, hidden)
    expect(out).toEqual({ action: 'RELATION_ADDED', description: '关联了 1 张你无权查看的工单', metadata: { hiddenLinkedCount: 1 } })
  })

  it('复发 / 解除：对端 id 摘掉，其余 metadata 保留；解除用另一句', () => {
    const rec = redactRelationEntry(
      { action: 'RELATION_ADDED', description: '同一告警再次触发，前序工单 TKT-202610-000009', metadata: { recurrence: true, previousTicketId: 'tk-h' } },
      hidden
    )
    expect(rec.metadata).toEqual({ recurrence: true, hiddenLinkedCount: 1 })
    const rm = redactRelationEntry({ action: 'RELATION_REMOVED', description: 'Admin 移除了一个工单关联', metadata: { targetTicketId: 'tk-h' } }, hidden)
    expect(rm.description).toBe('移除了与 1 张你无权查看的工单的关联')
  })

  it('对端看得到 / 非关联记录：原样返回（同一个对象）', () => {
    const visible = { action: 'RELATION_ADDED', description: 'Admin 关联了工单 TKT-202610-000001（RELATES_TO）', metadata: { targetTicketId: 'tk-v' } }
    expect(redactRelationEntry(visible, hidden)).toBe(visible)
    const other = { action: 'COMMENTED', description: 'TKT-202610-000009', metadata: null }
    expect(redactRelationEntry(other, hidden)).toBe(other)
  })

  it('攻击链记录：可见对端保留，总数记 linkedCount', () => {
    const out = redactRelationEntry(
      {
        action: 'RELATION_ADDED',
        description: '因同一实体 sourceIps=1.2.3.4 的更高严重度告警自动关联 TKT-202610-000001、TKT-202610-000009',
        metadata: {
          attackChain: true, correlationField: 'sourceIps', correlationKey: '1.2.3.4',
          relatedTicketIds: ['tk-v', 'tk-h'], relatedTicketNumbers: ['TKT-202610-000001', 'TKT-202610-000009'],
        },
      },
      hidden
    )
    expect(out.description).toBe('因同一实体 sourceIps=1.2.3.4 的更高严重度告警自动关联了 2 张同实体工单')
    expect(out.metadata).toMatchObject({ relatedTicketIds: ['tk-v'], relatedTicketNumbers: ['TKT-202610-000001'], linkedCount: 2 })
  })
})
