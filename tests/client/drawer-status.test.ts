// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { drawerLiveStatus } from '@/features/shared/drawer-status'
import { VALID_TRANSITIONS } from '../../server/services/ticket-state-machine'

describe('抽屉状态跟当前记录走', () => {
  it('列表已经刷新时，不用上一次打开留下的详情', () => {
    const status = drawerLiveStatus('NEW', 'IN_PROGRESS')
    expect(status).toBe('IN_PROGRESS')
    expect(VALID_TRANSITIONS[status!]).toEqual(['PENDING', 'RESOLVED', 'CLOSED'])
    expect(VALID_TRANSITIONS[status!]).not.toContain('TRIAGE')
  })

  it('列表行还没有状态时用详情，两边都没有就没有阶段', () => {
    expect(drawerLiveStatus('IN_PROGRESS', undefined)).toBe('IN_PROGRESS')
    expect(drawerLiveStatus(undefined, 'NEW')).toBe('NEW')
    expect(drawerLiveStatus(null, null)).toBeUndefined()
  })
})
