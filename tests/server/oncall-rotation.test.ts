// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import {
  appendVersion,
  buildCalendar,
  layerSchema,
  lastHandoff,
  nextHandoff,
  parseLayers,
  parseVersions,
  shiftIndexAt,
  validateLayers,
  wallMs,
  whoIsOnCall,
  zonedToUtc,
  type OnCallLayer,
  type OverrideView,
} from '../../server/services/oncall/rotation'

/**
 * 值班排班纯函数：时区、夏令时、跨午夜、覆盖边界。
 * 时刻一律用带 Z 的 ISO 写，断言里注明对应的本地墙钟，免得读测试的人自己换算。
 */

const at = (iso: string) => new Date(iso)
const wall = (y: number, m: number, d: number, h = 0, mi = 0) => Date.UTC(y, m - 1, d, h, mi)

function layer(over: Partial<OnCallLayer> & { rotation: OnCallLayer['rotation'] }): OnCallLayer {
  return { id: 'l1', name: '一线', level: 1, participants: ['A', 'B', 'C'], ...over }
}

/** 单版本的值班表（生效时刻取很早，等价于「一直是这一版」） */
const view = (tz: string, layers: OnCallLayer[]) => ({ versions: [{ effectiveFrom: '2000-01-01T00:00:00.000Z', timezone: tz, layers }] })

const who = (l: OnCallLayer, tz: string, iso: string, overrides: OverrideView[] = []) =>
  whoIsOnCall(view(tz, [l]), overrides, at(iso))[0]

describe('zonedToUtc', () => {
  it('无夏令时时区（新加坡 UTC+8）直接换算', () => {
    expect(zonedToUtc(wall(2026, 10, 23, 8), 'Asia/Singapore').toISOString()).toBe('2026-10-23T00:00:00.000Z')
  })

  it('秋季回拨重复的那一小时取较早一次（纽约 2026-11-01 01:30）', () => {
    // 01:30 EDT = 05:30Z；01:30 EST = 06:30Z
    expect(zonedToUtc(wall(2026, 11, 1, 1, 30), 'America/New_York').toISOString()).toBe('2026-11-01T05:30:00.000Z')
  })

  it('春季拨快不存在的时刻顺延跳过的时长（纽约 2026-03-08 02:30 → 03:30 EDT）', () => {
    const t = zonedToUtc(wall(2026, 3, 8, 2, 30), 'America/New_York')
    expect(t.toISOString()).toBe('2026-03-08T07:30:00.000Z')
    expect(wallMs(t, 'America/New_York')).toBe(wall(2026, 3, 8, 3, 30))
  })
})

describe('whoIsOnCall：轮换', () => {
  const daily = layer({ rotation: { type: 'DAILY', startDate: '2026-10-01', handoffTime: '08:00' } })

  it('每天 08:00 交接：交接时刻本身属于下一班（左闭右开）', () => {
    // 新加坡 10-01 08:00 = 00:00Z，第 0 班 A
    expect(who(daily, 'Asia/Singapore', '2026-10-01T00:00:00Z').userId).toBe('A')
    expect(who(daily, 'Asia/Singapore', '2026-10-01T23:59:59Z').userId).toBe('A')
    expect(who(daily, 'Asia/Singapore', '2026-10-02T00:00:00Z').userId).toBe('B')
    expect(who(daily, 'Asia/Singapore', '2026-10-03T00:00:00Z').userId).toBe('C')
    expect(who(daily, 'Asia/Singapore', '2026-10-04T00:00:00Z').userId).toBe('A')
  })

  it('跨午夜：本地 23:00 与次日 07:59 仍是同一班', () => {
    // 10-05 23:00 本地 = 15:00Z；10-06 07:59 本地 = 23:59Z(10-05)
    const a = who(daily, 'Asia/Singapore', '2026-10-05T15:00:00Z')
    const b = who(daily, 'Asia/Singapore', '2026-10-05T23:59:00Z')
    expect(a.userId).toBe(b.userId)
    expect(a.start?.toISOString()).toBe('2026-10-05T00:00:00.000Z')
    expect(a.end?.toISOString()).toBe('2026-10-06T00:00:00.000Z')
  })

  it('轮换起点之前没人值班', () => {
    const r = who(daily, 'Asia/Singapore', '2026-09-30T23:59:59Z')
    expect(r.userId).toBeNull()
    expect(r.source).toBeNull()
  })

  it('12 小时两班倒（08:00 / 20:00）', () => {
    const twelve = layer({ participants: ['D', 'N'], rotation: { type: 'CUSTOM', startDate: '2026-10-01', handoffTime: '08:00', shiftHours: 12 } })
    expect(who(twelve, 'Asia/Singapore', '2026-10-01T03:00:00Z').userId).toBe('D') // 11:00
    expect(who(twelve, 'Asia/Singapore', '2026-10-01T12:00:00Z').userId).toBe('N') // 20:00
    expect(who(twelve, 'Asia/Singapore', '2026-10-01T22:00:00Z').userId).toBe('N') // 次日 06:00
    expect(who(twelve, 'Asia/Singapore', '2026-10-02T00:00:00Z').userId).toBe('D') // 次日 08:00
  })

  it('按周轮换对齐到不早于起点的交接日（周一 09:00）', () => {
    // 2026-10-01 是周四，第 0 班从 10-05（周一）09:00 开始
    const weekly = layer({ participants: ['A', 'B'], rotation: { type: 'WEEKLY', startDate: '2026-10-01', handoffTime: '09:00', handoffWeekday: 1 } })
    expect(who(weekly, 'Asia/Singapore', '2026-10-05T00:59:00Z').userId).toBeNull()
    expect(who(weekly, 'Asia/Singapore', '2026-10-05T01:00:00Z').userId).toBe('A')
    expect(who(weekly, 'Asia/Singapore', '2026-10-12T00:59:00Z').userId).toBe('A')
    expect(who(weekly, 'Asia/Singapore', '2026-10-12T01:00:00Z').userId).toBe('B')
  })

  it('参与者为空：这一层没人', () => {
    expect(who(layer({ participants: [], rotation: daily.rotation }), 'Asia/Singapore', '2026-10-10T00:00:00Z').userId).toBeNull()
  })
})

describe('whoIsOnCall：夏令时', () => {
  const ny = layer({ rotation: { type: 'DAILY', startDate: '2026-03-01', handoffTime: '08:00' } })

  it('春季拨快后交接仍在本地 08:00（UTC 时刻提前一小时）', () => {
    // 03-07 08:00 EST = 13:00Z；03-09 08:00 EDT = 12:00Z
    expect(who(ny, 'America/New_York', '2026-03-07T13:00:00Z').start?.toISOString()).toBe('2026-03-07T13:00:00.000Z')
    const after = who(ny, 'America/New_York', '2026-03-09T12:00:00Z')
    expect(after.start?.toISOString()).toBe('2026-03-09T12:00:00.000Z')
    // 跨过切换的那一班（03-07 08:00 EST → 03-08 08:00 EDT）只有 23 小时
    const day = who(ny, 'America/New_York', '2026-03-08T05:00:00Z')
    expect((day.end!.getTime() - day.start!.getTime()) / 3600_000).toBe(23)
  })

  it('跨过回拨的那一班 25 小时，交接仍在本地 08:00', () => {
    const day = who(ny, 'America/New_York', '2026-11-01T10:00:00Z')
    expect(day.start?.toISOString()).toBe('2026-10-31T12:00:00.000Z') // 10-31 08:00 EDT
    expect(day.end?.toISOString()).toBe('2026-11-01T13:00:00.000Z') // 11-01 08:00 EST
    expect((day.end!.getTime() - day.start!.getTime()) / 3600_000).toBe(25)
  })

  it('交接时刻落在回拨重复的那一小时（01:30）：只切换一次，不来回切人', () => {
    const l = layer({ rotation: { type: 'DAILY', startDate: '2026-10-01', handoffTime: '01:30' } })
    const tz = 'America/New_York'
    // 第一次 01:30 EDT = 05:30Z 交接；第二次 01:00–01:59 EST（06:00Z–06:59Z）不该切回去
    const before = who(l, tz, '2026-11-01T05:29:00Z').userId
    const firstPass = who(l, tz, '2026-11-01T05:30:00Z').userId
    const repeated = who(l, tz, '2026-11-01T06:15:00Z').userId // 墙钟 01:15，比交接时刻「早」
    expect(firstPass).not.toBe(before)
    expect(repeated).toBe(firstPass)
  })

  it('交接时刻落在拨快的空隙（02:30）：顺延到 03:30，前后都单调', () => {
    const l = layer({ rotation: { type: 'DAILY', startDate: '2026-03-01', handoffTime: '02:30' } })
    const tz = 'America/New_York'
    const prev = who(l, tz, '2026-03-08T07:29:00Z') // 03:29 EDT
    const next = who(l, tz, '2026-03-08T07:30:00Z') // 03:30 EDT
    expect(prev.userId).not.toBe(next.userId)
    expect(next.start?.toISOString()).toBe('2026-03-08T07:30:00.000Z')
  })

  it('shiftIndexAt 对一整年逐小时单调不减（2 小时下限：不出现零长度班，每小时最多前进一班）', () => {
    const l = layer({ rotation: { type: 'CUSTOM', startDate: '2026-01-01', handoffTime: '01:30', shiftHours: 2 } })
    let prev = -1
    for (let t = Date.UTC(2026, 0, 2); t < Date.UTC(2027, 0, 1); t += 3600_000) {
      const k = shiftIndexAt(l.rotation, 'America/New_York', new Date(t))!
      if (prev !== -1) expect([0, 1]).toContain(k - prev)
      prev = k
    }
  })
})

describe('whoIsOnCall：覆盖', () => {
  const daily = layer({ rotation: { type: 'DAILY', startDate: '2026-10-01', handoffTime: '08:00' } })
  const ov = (id: string, userId: string, s: string, e: string, created = '2026-10-01T00:00:00Z', layerId = 'l1'): OverrideView => ({
    id,
    layerId,
    userId,
    startsAt: at(s),
    endsAt: at(e),
    createdAt: at(created),
  })

  it('覆盖区间左闭右开', () => {
    const o = [ov('o1', 'X', '2026-10-02T04:00:00Z', '2026-10-02T06:00:00Z')]
    expect(who(daily, 'Asia/Singapore', '2026-10-02T03:59:59Z', o).userId).toBe('B')
    const hit = who(daily, 'Asia/Singapore', '2026-10-02T04:00:00Z', o)
    expect(hit).toMatchObject({ userId: 'X', source: 'OVERRIDE', overrideId: 'o1' })
    expect(who(daily, 'Asia/Singapore', '2026-10-02T06:00:00Z', o).userId).toBe('B')
  })

  it('重叠时后建的覆盖生效；别的层的覆盖不影响', () => {
    const o = [
      ov('o1', 'X', '2026-10-02T00:00:00Z', '2026-10-03T00:00:00Z', '2026-10-01T00:00:00Z'),
      ov('o2', 'Y', '2026-10-02T00:00:00Z', '2026-10-02T12:00:00Z', '2026-10-01T01:00:00Z'),
      ov('o3', 'Z', '2026-10-02T00:00:00Z', '2026-10-03T00:00:00Z', '2026-10-01T02:00:00Z', 'other'),
    ]
    expect(who(daily, 'Asia/Singapore', '2026-10-02T06:00:00Z', o).userId).toBe('Y')
    expect(who(daily, 'Asia/Singapore', '2026-10-02T13:00:00Z', o).userId).toBe('X')
  })

  it('覆盖能让轮换开始前的时段有人', () => {
    const o = [ov('o1', 'X', '2026-09-30T00:00:00Z', '2026-09-30T12:00:00Z')]
    expect(who(daily, 'Asia/Singapore', '2026-09-30T06:00:00Z', o).userId).toBe('X')
  })
})

describe('多层', () => {
  it('按 level 升序返回每层的值班人', () => {
    const l1 = layer({ id: 'a', level: 1, participants: ['A'], rotation: { type: 'DAILY', startDate: '2026-10-01', handoffTime: '08:00' } })
    const l2 = layer({ id: 'b', name: '二线', level: 2, participants: ['M'], rotation: { type: 'WEEKLY', startDate: '2026-10-01', handoffTime: '08:00', handoffWeekday: 4 } })
    const r = whoIsOnCall(view('Asia/Singapore', [l2, l1]), [], at('2026-10-02T00:00:00Z'))
    expect(r.map((x) => [x.level, x.userId])).toEqual([
      [1, 'A'],
      [2, 'M'],
    ])
  })
})

describe('lastHandoff', () => {
  const daily = layer({ rotation: { type: 'DAILY', startDate: '2026-10-01', handoffTime: '08:00' } })
  it('返回最近一次交接时刻与上一班起点；第 0 班之内没有可交接的上一班', () => {
    expect(lastHandoff(view('Asia/Singapore', [daily]), at('2026-10-01T05:00:00Z'))).toBeNull()
    const h = lastHandoff(view('Asia/Singapore', [daily]), at('2026-10-03T05:00:00Z'))!
    expect(h.boundary.toISOString()).toBe('2026-10-03T00:00:00.000Z')
    expect(h.prevStart.toISOString()).toBe('2026-10-02T00:00:00.000Z')
  })
})

describe('buildCalendar', () => {
  const daily = layer({ participants: ['A', 'B'], rotation: { type: 'DAILY', startDate: '2026-10-01', handoffTime: '08:00' } })

  it('铺满区间、裁剪两端，覆盖切开被盖住的班次', () => {
    const segs = buildCalendar(
      view('Asia/Singapore', [daily]),
      [{ id: 'o', layerId: 'l1', userId: 'X', startsAt: at('2026-10-02T06:00:00Z'), endsAt: at('2026-10-02T08:00:00Z'), createdAt: at('2026-10-01T00:00:00Z') }],
      at('2026-10-01T12:00:00Z'),
      at('2026-10-03T12:00:00Z')
    )
    expect(segs.map((s) => [s.userId, s.start.toISOString(), s.end.toISOString(), s.source])).toEqual([
      ['A', '2026-10-01T12:00:00.000Z', '2026-10-02T00:00:00.000Z', 'ROTATION'],
      ['B', '2026-10-02T00:00:00.000Z', '2026-10-02T06:00:00.000Z', 'ROTATION'],
      ['X', '2026-10-02T06:00:00.000Z', '2026-10-02T08:00:00.000Z', 'OVERRIDE'],
      ['B', '2026-10-02T08:00:00.000Z', '2026-10-03T00:00:00.000Z', 'ROTATION'],
      ['A', '2026-10-03T00:00:00.000Z', '2026-10-03T12:00:00.000Z', 'ROTATION'],
    ])
  })

  it('区间早于轮换起点：只出起点之后的段', () => {
    const segs = buildCalendar(view('Asia/Singapore', [daily]), [], at('2026-09-29T00:00:00Z'), at('2026-10-01T12:00:00Z'))
    expect(segs).toHaveLength(1)
    expect(segs[0].start.toISOString()).toBe('2026-10-01T00:00:00.000Z')
  })

  it('今天中午才建的表：从建表时所在那一班的开头画起（今天 09:00 起在班的人看得到），不再往前外推', () => {
    const nine = layer({ participants: ['A', 'B'], rotation: { type: 'DAILY', startDate: '2026-10-01', handoffTime: '09:00' } })
    // 新加坡 10-23 13:05 建表；日历从新加坡 10-23 00:00 起
    const created = { versions: [{ effectiveFrom: '2026-10-23T05:05:10.000Z', timezone: 'Asia/Singapore', layers: [nine] }] }
    const segs = buildCalendar(created, [], at('2026-10-22T16:00:00Z'), at('2026-10-24T16:00:00Z'))
    expect(segs[0].start.toISOString()).toBe('2026-10-23T01:00:00.000Z')
    // 区间更早也一样：建表前那一班（10-22 09:00 起）不画
    const wide = buildCalendar(created, [], at('2026-10-20T00:00:00Z'), at('2026-10-24T16:00:00Z'))
    expect(wide[0].start.toISOString()).toBe('2026-10-23T01:00:00.000Z')
    // 回溯也裁剪到区间起点以内
    const late = buildCalendar(created, [], at('2026-10-23T03:00:00Z'), at('2026-10-24T16:00:00Z'))
    expect(late[0].start.toISOString()).toBe('2026-10-23T03:00:00.000Z')
    // 当前值班卡片同口径：显示这一班 09:00 起，不是建表的 13:05
    expect(whoIsOnCall(created, [], at('2026-10-23T06:00:00Z'))[0].start!.toISOString()).toBe('2026-10-23T01:00:00.000Z')
    // 后续版本：开始时刻不早于版本切换（之前是上一版在排）
    const changed = { versions: [...created.versions, { effectiveFrom: '2026-10-23T05:30:00.000Z', timezone: 'Asia/Singapore', layers: [{ ...nine, participants: ['B', 'A'] }] }] }
    expect(whoIsOnCall(changed, [], at('2026-10-23T06:00:00Z'))[0].start!.toISOString()).toBe('2026-10-23T05:30:00.000Z')
  })
})

describe('校验与解析', () => {
  const base = { rotation: { type: 'DAILY' as const, startDate: '2026-10-01', handoffTime: '08:00' } }
  it('ID / level 重复、周轮换缺交接日、自定义缺时长、参与者重复都拦下', () => {
    expect(validateLayers([layer(base), layer({ ...base, level: 2 })])).toBe('值班层的 ID 不能重复')
    expect(validateLayers([layer(base), layer({ ...base, id: 'l2' })])).toBe('值班层的呼叫顺序不能重复')
    expect(validateLayers([layer({ rotation: { type: 'WEEKLY', startDate: '2026-10-01', handoffTime: '08:00' } })])).toBe('按周轮换的值班层必须选择交接日')
    expect(validateLayers([layer({ rotation: { type: 'CUSTOM', startDate: '2026-10-01', handoffTime: '08:00' } })])).toBe('自定义轮换的值班层必须填写每班时长')
    expect(validateLayers([layer({ ...base, participants: ['A', 'A'] })])).toBe('同一值班层的参与者不能重复')
    expect(validateLayers([layer(base)])).toBeNull()
  })

  it('parseLayers 丢弃坏层、按 level 排序', () => {
    const r = parseLayers([layer({ ...base, id: 'b', level: 2 }), { id: 'bad' }, layer(base)])
    expect(r.map((l) => l.id)).toEqual(['l1', 'b'])
    expect(parseLayers('x')).toEqual([])
  })
})

describe('候选人顺延（覆盖人 → 轮换本班 → 同层下一位）', () => {
  const daily = layer({ rotation: { type: 'DAILY', startDate: '2026-10-01', handoffTime: '08:00' } })
  it('轮换段：从本班的人开始按轮换顺序排完整层', () => {
    // 10-02 是第 1 班（B）
    expect(who(daily, 'Asia/Singapore', '2026-10-02T01:00:00Z').candidates).toEqual(['B', 'C', 'A'])
  })
  it('覆盖段：覆盖人排最前，轮换的人依次在后，去重', () => {
    const o: OverrideView[] = [{ id: 'o', layerId: 'l1', userId: 'C', startsAt: at('2026-10-02T00:00:00Z'), endsAt: at('2026-10-03T00:00:00Z'), createdAt: at('2026-10-01T00:00:00Z') }]
    expect(who(daily, 'Asia/Singapore', '2026-10-02T01:00:00Z', o).candidates).toEqual(['C', 'B', 'A'])
  })
})

describe('版本化（改配置不追溯）', () => {
  const v1 = layer({ participants: ['A', 'B'], rotation: { type: 'DAILY', startDate: '2026-10-01', handoffTime: '08:00' } })
  const v2 = layer({ participants: ['X', 'Y'], rotation: { type: 'DAILY', startDate: '2026-10-01', handoffTime: '20:00' } })
  const sched = {
    versions: [
      { effectiveFrom: '2026-01-01T00:00:00.000Z', timezone: 'Asia/Singapore', layers: [v1] },
      // 10-05 08:00 SGT（下一个交接时刻）起换成新版
      { effectiveFrom: '2026-10-05T00:00:00.000Z', timezone: 'Asia/Singapore', layers: [v2] },
    ],
  }

  it('生效前按旧版、生效后按新版；过去的结果不变', () => {
    // 10-04 是第 3 班（B），10-02 是第 1 班（B），10-03 是第 2 班（A）
    expect(whoIsOnCall(sched, [], at('2026-10-04T12:00:00Z'))[0].userId).toBe('B')
    expect(whoIsOnCall(sched, [], at('2026-10-03T12:00:00Z'))[0].userId).toBe('A')
    expect(whoIsOnCall(sched, [], at('2026-10-02T01:00:00Z'))[0].userId).toBe('B')
    const after = whoIsOnCall(sched, [], at('2026-10-05T01:00:00Z'))[0]
    expect(['X', 'Y']).toContain(after.userId)
    // 新版的班次起点被裁到版本生效时刻
    expect(after.start?.toISOString()).toBe('2026-10-05T00:00:00.000Z')
  })

  it('第一版生效之前没人值班', () => {
    expect(whoIsOnCall(sched, [], at('2025-12-31T00:00:00Z'))).toEqual([])
  })

  it('nextHandoff = 此刻生效版本一线的下一班开始', () => {
    expect(nextHandoff(sched, at('2026-10-03T05:00:00Z'))?.toISOString()).toBe('2026-10-04T00:00:00.000Z')
    expect(nextHandoff({ versions: [] }, at('2026-10-03T05:00:00Z'))).toBeNull()
  })

  it('版本切换时刻本身是一次交接：上一班按旧版算', () => {
    const h = lastHandoff(sched, at('2026-10-05T03:00:00Z'))!
    expect(h.boundary.toISOString()).toBe('2026-10-05T00:00:00.000Z')
    expect(h.prevStart.toISOString()).toBe('2026-10-04T00:00:00.000Z')
  })

  it('日历跨版本分段', () => {
    const segs = buildCalendar(sched, [], at('2026-10-04T12:00:00Z'), at('2026-10-05T14:00:00Z'))
    expect(segs[0].userId).toBe('B')
    expect(segs.some((s) => s.start.toISOString() === '2026-10-05T00:00:00.000Z' && ['X', 'Y'].includes(s.userId!))).toBe(true)
  })

  it('appendVersion：取代生效时刻在它之后的未来版本；parseVersions 排序并丢弃坏版本', () => {
    const now = { effectiveFrom: '2026-10-03T00:00:00.000Z', timezone: 'UTC', layers: [] }
    const next = appendVersion(sched.versions, now)
    expect(next.map((v) => v.effectiveFrom)).toEqual(['2026-01-01T00:00:00.000Z', '2026-10-03T00:00:00.000Z'])
    expect(parseVersions([sched.versions[1], { bad: 1 }, sched.versions[0]]).map((v) => v.effectiveFrom)).toEqual([
      '2026-01-01T00:00:00.000Z',
      '2026-10-05T00:00:00.000Z',
    ])
  })
})

describe('自定义班长下限', () => {
  it('shiftHours < 2 不合法（避免拨快那天出现零长度班）', () => {
    const base = { id: 'x', name: 'x', level: 1, participants: [] }
    expect(layerSchema.safeParse({ ...base, rotation: { type: 'CUSTOM', startDate: '2026-01-01', handoffTime: '00:00', shiftHours: 1 } }).success).toBe(false)
    expect(layerSchema.safeParse({ ...base, rotation: { type: 'CUSTOM', startDate: '2026-01-01', handoffTime: '00:00', shiftHours: 2 } }).success).toBe(true)
  })
})
