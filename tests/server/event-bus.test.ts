// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi } from 'vitest'
import type { BroadcastMessage } from '../../server/lib/event-bus'

/**
 * 核心事件总线：没注册传输时只在进程内分发（社区版单实例）；注册了跨实例传输
 * （企业版高可用）后，emit 全交给传输，本地分发只经传输的 deliver 回来一次。
 */

async function freshBus() {
  vi.resetModules()
  return import('../../server/lib/event-bus')
}

describe('event-bus', () => {
  it('没有传输：emit 直接推给本进程订阅了该租户的 handler，不串租户', async () => {
    const { eventBus } = await freshBus()
    const a = vi.fn()
    const b = vi.fn()
    eventBus.on('t1', a)
    eventBus.on('t2', b)

    eventBus.emit('t1', { type: 'TICKET_UPDATED', payload: { id: 'x' } })

    expect(a).toHaveBeenCalledWith({ type: 'TICKET_UPDATED', payload: { id: 'x' } })
    expect(b).not.toHaveBeenCalled()

    eventBus.off('t1', a)
    eventBus.emit('t1', { type: 'TICKET_UPDATED', payload: {} })
    expect(a).toHaveBeenCalledTimes(1)
  })

  it('注册传输后：emit 交给传输，不自己再分发；传输 deliver 回来的消息推给 handler', async () => {
    const { eventBus, setEventTransport } = await freshBus()
    let deliver: ((m: BroadcastMessage) => void) | null = null
    const publish = vi.fn()
    setEventTransport({ start: (fn) => (deliver = fn), publish })

    const handler = vi.fn()
    eventBus.on('t1', handler)
    const event = { type: 'ALERT_CREATED', payload: {} }
    eventBus.emit('t1', event)

    expect(publish).toHaveBeenCalledWith({ tenantId: 't1', event })
    expect(handler).not.toHaveBeenCalled()

    // 别的实例广播过来的
    deliver!({ tenantId: 't1', event })
    expect(handler).toHaveBeenCalledWith(event)
  })
})
