// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 通知幂等键回归 —— 防 SLA 复扫重复轰炸,同时不误删每条评论的独立通知。
 */
import { describe, it, expect } from 'vitest'
import { notifyJobId } from '../../server/lib/notify-dedupe'

describe('notifyJobId', () => {
  it('SLA/生命周期事件:同 (事件,工单,通道) 得稳定去重键', () => {
    expect(notifyJobId('SLA_BREACHED', 'tk1', 'ch1')).toBe('SLA_BREACHED:tk1:ch1')
    expect(notifyJobId('SLA_BREACHED', 'tk1', 'ch1')).toBe(notifyJobId('SLA_BREACHED', 'tk1', 'ch1'))
  })

  it('不同工单/通道/事件 → 不同键', () => {
    expect(notifyJobId('SLA_BREACHED', 'tk1', 'ch1')).not.toBe(notifyJobId('SLA_BREACHED', 'tk2', 'ch1'))
    expect(notifyJobId('SLA_BREACHED', 'tk1', 'ch1')).not.toBe(notifyJobId('SLA_BREACHED', 'tk1', 'ch2'))
    expect(notifyJobId('SLA_WARNING', 'tk1', 'ch1')).not.toBe(notifyJobId('SLA_BREACHED', 'tk1', 'ch1'))
  })

  it('TICKET_COMMENTED → undefined(每条评论独立通知,不去重)', () => {
    expect(notifyJobId('TICKET_COMMENTED', 'tk1', 'ch1')).toBeUndefined()
  })
})
