// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveDisplayTimezone } from '../../app/features/shared/date-time'

const inBrowser = (timezone?: string) =>
  vi.stubGlobal('document', { documentElement: { dataset: timezone === undefined ? {} : { timezone } } })

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('resolveDisplayTimezone', () => {
  it('服务端读 DEFAULT_TIMEZONE', () => {
    vi.stubEnv('DEFAULT_TIMEZONE', ' Europe/Berlin ')
    expect(resolveDisplayTimezone()).toBe('Europe/Berlin')
  })

  it('浏览器读 <html data-timezone>，不看环境变量', () => {
    vi.stubEnv('DEFAULT_TIMEZONE', 'Europe/Berlin')
    inBrowser('America/New_York')
    expect(resolveDisplayTimezone()).toBe('America/New_York')
  })

  it('没设或写错时回落 Asia/Shanghai，不抛错', () => {
    vi.stubEnv('DEFAULT_TIMEZONE', '')
    expect(resolveDisplayTimezone()).toBe('Asia/Shanghai')
    vi.stubEnv('DEFAULT_TIMEZONE', 'Mars/Base')
    expect(resolveDisplayTimezone()).toBe('Asia/Shanghai')
    inBrowser()
    expect(resolveDisplayTimezone()).toBe('Asia/Shanghai')
  })
})
