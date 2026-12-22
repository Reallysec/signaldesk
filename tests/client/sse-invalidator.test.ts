// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createInvalidator } from '../../app/hooks/use-sse'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('告警风暴：第一条立即刷，之后 3 秒最多一轮，同一个 key 只刷一次，最后一条不漏', () => {
  const client = new QueryClient()
  const spy = vi.spyOn(client, 'invalidateQueries').mockResolvedValue()
  const { invalidate } = createInvalidator(client)

  invalidate(['tickets'])
  expect(spy).toHaveBeenCalledTimes(1)

  // 一分钟 120 条事件
  for (let i = 0; i < 120; i++) {
    invalidate(['tickets'])
    vi.advanceTimersByTime(500)
  }
  expect(spy.mock.calls.length).toBeLessThanOrEqual(21)

  const before = spy.mock.calls.length
  invalidate(['tickets'])
  invalidate(['notifications'])
  vi.advanceTimersByTime(3000)
  expect(spy.mock.calls.slice(before).map(([f]) => f?.queryKey)).toEqual([['tickets'], ['notifications']])

  // 安静下来后恢复「立即刷」
  vi.advanceTimersByTime(3000)
  invalidate(['alerts'])
  expect(spy).toHaveBeenLastCalledWith({ queryKey: ['alerts'] })
})

it('卸载后不再刷新', () => {
  const client = new QueryClient()
  const spy = vi.spyOn(client, 'invalidateQueries').mockResolvedValue()
  const { invalidate, dispose } = createInvalidator(client)
  invalidate(['a'])
  invalidate(['b'])
  dispose()
  vi.advanceTimersByTime(10_000)
  expect(spy).toHaveBeenCalledTimes(1)
})
