// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * 实例心跳：数出多个实例且许可证不含 high_availability 时，打警告并让许可证页提示；
 * 带了这个特征、或只有一个实例时都不提示。
 */

const state = vi.hoisted(() => ({ keys: [] as string[], licensed: false }))
const redis = vi.hoisted(() => ({
  set: vi.fn(async () => 'OK'),
  del: vi.fn(async () => 1),
  scan: vi.fn(async () => ['0', state.keys]),
}))
const warn = vi.hoisted(() => vi.fn())

vi.mock('../../server/lib/redis', () => ({ getRedisConnection: () => redis }))
vi.mock('../../server/lib/logger', () => ({ logger: { warn, debug: vi.fn() } }))
vi.mock('../../server/services/license', () => ({
  FEATURES: { HIGH_AVAILABILITY: 'high_availability' },
  hasFeature: (key: string) => state.licensed && key === 'high_availability',
}))

async function fresh() {
  vi.resetModules()
  return import('../../server/services/instance-heartbeat')
}

describe('instance-heartbeat', () => {
  beforeEach(() => {
    state.keys = []
    state.licensed = false
    warn.mockClear()
    redis.set.mockClear()
    redis.del.mockClear()
  })

  let stop: (() => void) | null = null
  afterEach(() => {
    stop?.()
    stop = null
  })

  it('单实例：续自己的键（带 TTL），不提示', async () => {
    state.keys = ['signaldesk:instance:a']
    const hb = await fresh()
    hb.startInstanceHeartbeat()
    stop = hb.stopInstanceHeartbeat

    await vi.waitFor(() => expect(redis.scan).toHaveBeenCalled())
    expect(redis.set).toHaveBeenCalledWith(
      expect.stringMatching(/^signaldesk:instance:/),
      expect.any(String),
      'EX',
      90
    )
    expect(hb.getInstanceStatus()).toEqual({ count: 1, needsLicense: false })
    expect(warn).not.toHaveBeenCalled()
  })

  it('两个实例、没有 high_availability：提示并打警告', async () => {
    state.keys = ['signaldesk:instance:a', 'signaldesk:instance:b']
    const hb = await fresh()
    hb.startInstanceHeartbeat()
    stop = hb.stopInstanceHeartbeat

    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1))
    expect(hb.getInstanceStatus()).toEqual({ count: 2, needsLicense: true })
  })

  it('两个实例、许可证带 high_availability：不提示', async () => {
    state.keys = ['signaldesk:instance:a', 'signaldesk:instance:b']
    state.licensed = true
    const hb = await fresh()
    hb.startInstanceHeartbeat()
    stop = hb.stopInstanceHeartbeat

    await vi.waitFor(() => expect(hb.getInstanceStatus().count).toBe(2))
    expect(hb.getInstanceStatus().needsLicense).toBe(false)
    expect(warn).not.toHaveBeenCalled()
  })

  it('停机删掉自己的键', async () => {
    const hb = await fresh()
    hb.startInstanceHeartbeat()
    hb.stopInstanceHeartbeat()
    expect(redis.del).toHaveBeenCalledWith(expect.stringMatching(/^signaldesk:instance:/))
  })
})
