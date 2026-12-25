// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { afterEach, describe, it, expect, vi } from 'vitest'
import {
  describeOwnershipChange,
  groupChanged,
  ownershipMetadata,
  type OwnershipChange,
} from '../../server/services/ownership-change'

const base: OwnershipChange = {
  fromAssigneeId: 'u1',
  fromAssigneeName: '张三',
  toAssigneeId: 'u2',
  toAssigneeName: '李四',
  fromGroup: 'L1',
  toGroup: 'L1',
}

describe('转派时间线口径（ownership-change）', () => {
  it('写明从谁转给谁', () => {
    expect(describeOwnershipChange(base)).toBe('负责人 张三 → 李四')
  })

  it('负责人与组都变：两段都写；组变化单独也写', () => {
    expect(describeOwnershipChange({ ...base, toGroup: 'L2' })).toBe('负责人 张三 → 李四；负责组 L1 → L2')
    expect(describeOwnershipChange({ ...base, toAssigneeId: 'u1', toAssigneeName: '张三', toGroup: 'L2' })).toBe('负责组 L1 → L2')
  })

  it('首次指派 / 取消指派 / 查不到名字（账号已删）', () => {
    expect(describeOwnershipChange({ ...base, fromAssigneeId: null, fromAssigneeName: null })).toBe('负责人 未指派 → 李四')
    expect(describeOwnershipChange({ ...base, toAssigneeId: null, toAssigneeName: null })).toBe('负责人 张三 → 未指派')
    expect(describeOwnershipChange({ ...base, fromAssigneeName: null })).toBe('负责人 未知用户 → 李四')
  })

  it('空串与 null 都算无组，不当成组变更；什么都没变返回空串', () => {
    expect(groupChanged({ ...base, fromGroup: '', toGroup: null })).toBe(false)
    expect(describeOwnershipChange({ ...base, toAssigneeId: 'u1', toAssigneeName: '张三' })).toBe('')
  })

  it('metadata 六个字段齐全；没有人的一侧名字记 null', () => {
    expect(ownershipMetadata({ ...base, toAssigneeId: null, toAssigneeName: '残留', fromGroup: '' })).toEqual({
      fromAssigneeId: 'u1',
      fromAssigneeName: '张三',
      toAssigneeId: null,
      toAssigneeName: null,
      fromGroup: null,
      toGroup: 'L1',
    })
  })
})

describe('英文实例（DEFAULT_LOCALE=en）', () => {
  afterEach(() => vi.unstubAllEnvs())
  it('转派描述用英文', () => {
    vi.stubEnv('DEFAULT_LOCALE', 'en')
    expect(describeOwnershipChange({ ...base, fromAssigneeId: null, fromAssigneeName: null, toGroup: 'L2' })).toBe(
      'Assignee Unassigned → 李四; Group L1 → L2'
    )
  })
})
