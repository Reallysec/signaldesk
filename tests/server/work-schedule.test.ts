// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import { isOnDuty } from '../../server/services/assignment'

// Mon–Fri 09:00–18:00 UTC，避开 DST 让断言稳定
const UTC_9_TO_6 = {
  workDays: [1, 2, 3, 4, 5],
  startTime: '09:00',
  endTime: '18:00',
  timezone: 'UTC',
}

// 2026-01-05 是周一
const MON_10AM_UTC = new Date('2026-01-05T10:00:00Z')
const MON_3AM_UTC = new Date('2026-01-05T03:00:00Z')
const MON_11PM_UTC = new Date('2026-01-05T23:00:00Z')
const SAT_10AM_UTC = new Date('2026-01-10T10:00:00Z')

describe('isOnDuty', () => {
  it('工作日工作时间内在岗', () => {
    expect(isOnDuty(UTC_9_TO_6, MON_10AM_UTC)).toBe(true)
  })

  it('工作日夜间不在岗', () => {
    expect(isOnDuty(UTC_9_TO_6, MON_3AM_UTC)).toBe(false)
    expect(isOnDuty(UTC_9_TO_6, MON_11PM_UTC)).toBe(false)
  })

  it('休息日不在岗', () => {
    expect(isOnDuty(UTC_9_TO_6, SAT_10AM_UTC)).toBe(false)
  })

  it('按排班里的时区判定，不用服务器本地时间', () => {
    const shanghai = { ...UTC_9_TO_6, timezone: 'Asia/Shanghai' }
    // UTC 03:00 = 上海 11:00，在岗
    expect(isOnDuty(shanghai, MON_3AM_UTC)).toBe(true)
    // UTC 10:00 = 上海 18:00，已下班（endTime 取开区间）
    expect(isOnDuty(shanghai, MON_10AM_UTC)).toBe(false)
  })

  // 迁移 20260823000012 把 timezone 从 workSchedule 的 schema @default 里删了 ——
  // 写死东八区会让海外新建的账号排班整体错 8 小时。这里钉住回落链路。
  it('排班没写 timezone 时回落 DEFAULT_TIMEZONE，不是写死的东八区', () => {
    const prev = process.env.DEFAULT_TIMEZONE
    const noTz = { workDays: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00' }
    try {
      process.env.DEFAULT_TIMEZONE = 'UTC'
      expect(isOnDuty(noTz, MON_10AM_UTC)).toBe(true) // UTC 10:00 在 09-18 内
      process.env.DEFAULT_TIMEZONE = 'Asia/Shanghai'
      expect(isOnDuty(noTz, MON_10AM_UTC)).toBe(false) // 上海 18:00，已下班
    } finally {
      if (prev === undefined) delete process.env.DEFAULT_TIMEZONE
      else process.env.DEFAULT_TIMEZONE = prev
    }
  })

  it('节假日不在岗', () => {
    const withHoliday = { ...UTC_9_TO_6, holidays: ['2026-01-05'] }
    expect(isOnDuty(withHoliday, MON_10AM_UTC)).toBe(false)
  })

  it('排班字段畸形时放行，一个坏字段不能让整组夜里没人可派', () => {
    expect(isOnDuty(null, MON_3AM_UTC)).toBe(true)
    expect(isOnDuty({}, MON_3AM_UTC)).toBe(true)
    expect(isOnDuty({ workDays: 'mon-fri' }, MON_3AM_UTC)).toBe(true)
    expect(isOnDuty({ ...UTC_9_TO_6, startTime: 9 }, MON_3AM_UTC)).toBe(true)
    expect(isOnDuty({ ...UTC_9_TO_6, timezone: 'Not/AZone' }, MON_3AM_UTC)).toBe(true)
  })

  it('显式配空工作日视为永不在岗', () => {
    expect(isOnDuty({ ...UTC_9_TO_6, workDays: [] }, MON_10AM_UTC)).toBe(false)
  })
})
