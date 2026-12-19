// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { translate } from '@/context/language-provider'
import { describeEscalationEvent, describeOwnershipMove } from '@/features/automation/sla/escalation-labels'

/**
 * 时间线转派记录按 metadata 本地化（服务端 description 是中文）：英文界面也要看到「从谁转给谁」的人名，
 * 升级策略记录在负责人没变时不能再显示「负责人改为 X」。
 */
const tEn = (key: string, ...args: string[]) => translate('en', key, args)
const tZh = (key: string, ...args: string[]) => translate('zh', key, args)

const meta = {
  fromAssigneeId: 'u1',
  fromAssigneeName: 'Alice',
  toAssigneeId: 'u2',
  toAssigneeName: 'Bob',
  fromGroup: 'L1',
  toGroup: 'L2',
}

describe('describeOwnershipMove', () => {
  it('人名与组都本地化拼出', () => {
    expect(describeOwnershipMove(meta, tEn)).toEqual(['Assignee Alice → Bob', 'Group L1 → L2'])
    expect(describeOwnershipMove(meta, tZh)).toEqual(['负责人 Alice → Bob', '负责组 L1 → L2'])
  })

  it('没人的一侧显示未指派；没变的部分不出现', () => {
    expect(describeOwnershipMove({ ...meta, toAssigneeId: null, toAssigneeName: null, toGroup: 'L1' }, tEn)).toEqual([
      'Assignee Alice → Unassigned',
    ])
  })

  it('老记录（没有 from/to 负责人键）返回 null，回落到服务端 description', () => {
    expect(describeOwnershipMove({ fromGroup: 'L1', toGroup: 'L2' }, tEn)).toBeNull()
    expect(describeOwnershipMove(null, tEn)).toBeNull()
  })
})

describe('describeEscalationEvent 的转派段', () => {
  const step = { trigger: 'UNASSIGNED', afterMinutes: 15, fromLevel: 'L1', toLevel: 'L1' }

  it('新记录：负责人没变就不写负责人', () => {
    const text = describeEscalationEvent({ ...step, ...meta, toAssigneeId: 'u1', toAssigneeName: 'Alice' }, tEn)!
    expect(text).toContain('Group L1 → L2')
    expect(text).not.toContain('Assignee')
  })

  it('老记录仍按 toAssigneeName 显示', () => {
    expect(describeEscalationEvent({ ...step, toAssigneeName: 'Bob' }, tEn)).toContain('Assignee set to Bob')
  })
})
