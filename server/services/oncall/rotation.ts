// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { z } from 'zod'

/**
 * 值班排班的结构定义与纯函数。不碰数据库，便于单测时区边界。
 *
 * 核心约定：轮换定义在值班表时区的**墙钟**上。第 k 班开始于墙钟 anchor + k × L，
 * 再换算成真实时刻。why：「每天 08:00 交接」在夏令时切换前后都应是 08:00；
 * 若按真实时刻每 24 小时一班，切换后整张表会漂一小时。
 *
 * 层配置按生效时刻版本化（§3.1）：任何按时刻的计算都先取那个时刻生效的版本，
 * 改配置不会让此刻这一班瞬间换人，也不会改写过去的日历与交接单。
 *
 * 不依赖 Temporal（生产运行时不保证有全局 Temporal），也不引时区库：墙钟换算只用 Intl.DateTimeFormat。
 */

// ========== 结构（Zod） ==========

export const ROTATION_TYPES = ['DAILY', 'WEEKLY', 'CUSTOM'] as const
export type RotationType = (typeof ROTATION_TYPES)[number]

export const MAX_LAYERS = 5
export const MAX_PARTICIPANTS = 50
/** 保留的版本数：更早的版本只影响很久以前的日历，丢了无妨 */
export const MAX_VERSIONS = 20
/**
 * 自定义轮换的最短班长。why 不是 1：1 小时一班在春季拨快那天，被跳过的那一小时会算出
 * 一个零长度的班，轮到的人整班被跳过、轮换不公平；≥ 2 小时不会出现零长度班。
 */
export const MIN_SHIFT_HOURS = 2

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/
const YMD = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/

export const rotationSchema = z.object({
  type: z.enum(ROTATION_TYPES),
  /** 轮换起点（本地日期）：第 0 班从这一天的 handoffTime 开始 */
  startDate: z.string().regex(YMD),
  /** 交接时刻（本地墙钟） */
  handoffTime: z.string().regex(HHMM),
  /** WEEKLY：周几交接，1 = 周一 … 7 = 周日 */
  handoffWeekday: z.number().int().min(1).max(7).optional(),
  /** CUSTOM：每班时长（小时），如 12 小时两班倒 */
  shiftHours: z.number().int().min(MIN_SHIFT_HOURS).max(336).optional(),
})
export type Rotation = z.infer<typeof rotationSchema>

export const layerSchema = z.object({
  /** 稳定 ID：覆盖与交接单按它挂，跨版本不变 */
  id: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/),
  name: z.string().trim().min(1).max(60),
  /** 呼叫顺序：1 = 一线 */
  level: z.number().int().min(1).max(MAX_LAYERS),
  rotation: rotationSchema,
  /** 轮换顺序；空 = 这一层暂时没人（呼叫时跳过） */
  participants: z.array(z.string().min(1).max(64)).max(MAX_PARTICIPANTS).default([]),
})
export type OnCallLayer = z.infer<typeof layerSchema>

export const layersSchema = z.array(layerSchema).max(MAX_LAYERS)

export const versionSchema = z.object({
  effectiveFrom: z.string().datetime(),
  timezone: z.string().min(1).max(64),
  layers: layersSchema,
})
export type ScheduleVersion = z.infer<typeof versionSchema>

export const PAGE_PRIORITIES = ['P1', 'P2', 'P3', 'P4'] as const

export const pagingSchema = z.object({
  enabled: z.boolean().default(true),
  /** 新工单按优先级呼叫 */
  priorities: z.array(z.enum(PAGE_PRIORITIES)).max(4).default(['P1', 'P2']),
  /** 多久没确认就重呼 / 升层 */
  ackTimeoutMinutes: z.number().int().min(1).max(120).default(10),
  /** 同一层再重呼几次（0 = 呼一次就升层） */
  repeats: z.number().int().min(0).max(5).default(1),
  channels: z
    .object({
      inApp: z.boolean().default(true),
      email: z.boolean().default(true),
      telegram: z.boolean().default(true),
    })
    .default({ inApp: true, email: true, telegram: true }),
})
export type PagingConfig = z.infer<typeof pagingSchema>

export const DEFAULT_PAGING: PagingConfig = pagingSchema.parse({})

/** 读库里的 paging：脏数据回落默认，而不是让呼叫整条链路挂掉 */
export function parsePaging(raw: unknown): PagingConfig {
  const r = pagingSchema.safeParse(raw ?? {})
  return r.success ? r.data : DEFAULT_PAGING
}

/** 一组层：脏数据逐层丢弃，不让一层坏配置拖垮整张表；按 level 升序 */
export function parseLayers(raw: unknown): OnCallLayer[] {
  if (!Array.isArray(raw)) return []
  const out: OnCallLayer[] = []
  for (const x of raw) {
    const r = layerSchema.safeParse(x)
    if (r.success) out.push(r.data)
  }
  return out.sort((a, b) => a.level - b.level)
}

/** 读库里的 versions：逐版校验（层再逐层校验），按生效时刻升序 */
export function parseVersions(raw: unknown): ScheduleVersion[] {
  if (!Array.isArray(raw)) return []
  const out: ScheduleVersion[] = []
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue
    const v = x as Record<string, unknown>
    const head = z.object({ effectiveFrom: z.string().datetime(), timezone: z.string().min(1) }).safeParse(v)
    if (!head.success) continue
    out.push({ ...head.data, layers: parseLayers(v.layers) })
  }
  return out.sort((a, b) => Date.parse(a.effectiveFrom) - Date.parse(b.effectiveFrom))
}

/**
 * 追加一个版本：生效时刻在它之后（或同一刻）的未来版本被它取代；只留最近 MAX_VERSIONS 版。
 * 返回新数组，不改入参。
 */
export function appendVersion(versions: ScheduleVersion[], next: ScheduleVersion): ScheduleVersion[] {
  const at = Date.parse(next.effectiveFrom)
  const kept = versions.filter((v) => Date.parse(v.effectiveFrom) < at)
  return [...kept, next].slice(-MAX_VERSIONS)
}

/**
 * 语义校验，返回面向客户的中文错误（null = 合法）。英文在 server/lib/messages.ts。
 * why 不写进 Zod：Zod 错误统一回成「请求参数验证失败」，管理员看不出是哪一层配错了。
 */
export function validateLayers(layers: OnCallLayer[]): string | null {
  const ids = new Set<string>()
  const levels = new Set<number>()
  for (const l of layers) {
    if (ids.has(l.id)) return '值班层的 ID 不能重复'
    ids.add(l.id)
    if (levels.has(l.level)) return '值班层的呼叫顺序不能重复'
    levels.add(l.level)
    if (l.rotation.type === 'WEEKLY' && !l.rotation.handoffWeekday) return '按周轮换的值班层必须选择交接日'
    if (l.rotation.type === 'CUSTOM' && !l.rotation.shiftHours) return '自定义轮换的值班层必须填写每班时长'
    if (new Set(l.participants).size !== l.participants.length) return '同一值班层的参与者不能重复'
  }
  return null
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

// ========== 时区换算 ==========

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const fmtCache = new Map<string, Intl.DateTimeFormat>()
function formatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    fmtCache.set(tz, f)
  }
  return f
}

/**
 * 某时刻在 tz 下的墙钟，编码成「把墙钟当 UTC 读」的毫秒数（下称墙钟毫秒）。
 * why 用 formatToParts 而不是 toLocaleString 再 new Date：后者依赖本机对英文日期串的解析，
 * 秒以下精度也会丢。
 */
export function wallMs(at: Date, tz: string): number {
  const p: Record<string, number> = {}
  for (const part of formatter(tz).formatToParts(at)) {
    if (part.type !== 'literal') p[part.type] = Number(part.value)
  }
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) + (((at.getTime() % 1000) + 1000) % 1000)
}

/** tz 在某时刻相对 UTC 的偏移（毫秒，东八区 = +8h） */
export function offsetMs(at: Date, tz: string): number {
  return wallMs(at, tz) - at.getTime()
}

/**
 * 墙钟毫秒 → 真实时刻。消歧规则写死（与 Temporal 的 'compatible' 相同，但不依赖它）：
 *  - 秋季回拨，同一墙钟出现两次：取较早那次；
 *  - 春季拨快，墙钟不存在（如 02:30）：顺延跳过的时长（→ 03:30）。
 * 夏令时切换相隔数月，墙钟前后 ±1 天内至多一次切换，用两侧偏移各试一次即可。
 */
export function zonedToUtc(wall: number, tz: string): Date {
  const before = offsetMs(new Date(wall - DAY), tz)
  const after = offsetMs(new Date(wall + DAY), tz)
  const t1 = wall - before
  const t2 = wall - after
  const ok1 = wallMs(new Date(t1), tz) === wall
  const ok2 = wallMs(new Date(t2), tz) === wall
  if (ok1 && ok2) return new Date(Math.min(t1, t2))
  if (ok1) return new Date(t1)
  if (ok2) return new Date(t2)
  // 落在空隙里：按切换前的偏移换算，得到的时刻正好是墙钟顺延了空隙长度
  return new Date(t1)
}

function parseYmd(s: string): { y: number; m: number; d: number } {
  const [y, m, d] = s.split('-').map(Number)
  return { y, m, d }
}

function parseHm(s: string): { h: number; mi: number } {
  const [h, mi] = s.split(':').map(Number)
  return { h, mi }
}

// ========== 轮换 ==========

/** 每班墙钟时长 */
export function shiftLengthMs(r: Rotation): number {
  if (r.type === 'DAILY') return DAY
  if (r.type === 'WEEKLY') return 7 * DAY
  return Math.max(r.shiftHours ?? 24, MIN_SHIFT_HOURS) * HOUR
}

/** 第 0 班开始的墙钟毫秒。WEEKLY 对齐到不早于 startDate 的那个交接日 */
export function anchorWall(r: Rotation): number {
  const { y, m, d } = parseYmd(r.startDate)
  const { h, mi } = parseHm(r.handoffTime)
  let day = Date.UTC(y, m - 1, d)
  if (r.type === 'WEEKLY' && r.handoffWeekday) {
    // getUTCDay：0 = 周日；换成 1 = 周一 … 7 = 周日
    const wd = ((new Date(day).getUTCDay() + 6) % 7) + 1
    day += ((((r.handoffWeekday - wd) % 7) + 7) % 7) * DAY
  }
  return day + h * HOUR + mi * MINUTE
}

/** 第 k 班的开始时刻 */
export function shiftStart(r: Rotation, tz: string, k: number): Date {
  return zonedToUtc(anchorWall(r) + k * shiftLengthMs(r), tz)
}

/**
 * at 落在第几班。先按墙钟估，再按真实时刻校正：秋季回拨那一小时墙钟会倒退，
 * 只按墙钟算会在同一班里来回切人；用「start(k) ≤ at < start(k+1)」校正后单调。
 * 返回 null = 早于第 0 班（轮换还没开始）。
 */
export function shiftIndexAt(r: Rotation, tz: string, at: Date): number | null {
  const L = shiftLengthMs(r)
  let k = Math.floor((wallMs(at, tz) - anchorWall(r)) / L)
  const t = at.getTime()
  // 每次校正最多挪一两班；上限只是防御
  for (let i = 0; i < 4 && shiftStart(r, tz, k + 1).getTime() <= t; i++) k++
  for (let i = 0; i < 4 && shiftStart(r, tz, k).getTime() > t; i++) k--
  if (k < 0) return null
  return k
}

const mod = (a: number, n: number) => ((a % n) + n) % n

export interface RotationSlot {
  index: number
  userId: string | null
  start: Date
  end: Date
}

function slotOf(layer: OnCallLayer, tz: string, k: number): RotationSlot {
  const n = layer.participants.length
  return {
    index: k,
    userId: n ? layer.participants[mod(k, n)] : null,
    start: shiftStart(layer.rotation, tz, k),
    end: shiftStart(layer.rotation, tz, k + 1),
  }
}

/** 一层在 at 时刻的轮换班次（不含覆盖） */
export function rotationSlotAt(layer: OnCallLayer, tz: string, at: Date): RotationSlot | null {
  const k = shiftIndexAt(layer.rotation, tz, at)
  return k === null ? null : slotOf(layer, tz, k)
}

// ========== 版本 ==========

export interface ScheduleView {
  versions: ScheduleVersion[]
}

/** at 时刻生效的版本及其生效区间 [from, to)；at 早于第一版返回 null */
export function versionAt(view: ScheduleView, at: Date): { version: ScheduleVersion; from: Date; to: Date | null } | null {
  const t = at.getTime()
  let hit = -1
  for (let i = 0; i < view.versions.length; i++) {
    if (Date.parse(view.versions[i].effectiveFrom) <= t) hit = i
  }
  if (hit < 0) return null
  const next = view.versions[hit + 1]
  return {
    version: view.versions[hit],
    from: new Date(view.versions[hit].effectiveFrom),
    to: next ? new Date(next.effectiveFrom) : null,
  }
}

// ========== 当前值班 ==========

export interface OverrideView {
  id: string
  layerId: string
  userId: string
  startsAt: Date
  endsAt: Date
  createdAt: Date
}

export interface LayerOnCall {
  layerId: string
  layerName: string
  level: number
  /** 排班上此刻该谁（覆盖优先，其次轮换本班）；null = 这一层此刻没排人 */
  userId: string | null
  source: 'ROTATION' | 'OVERRIDE' | null
  overrideId: string | null
  /**
   * 候选人序列：覆盖人 → 轮换本班的人 → 轮换顺序里的下一位、再下一位……（去重）。
   * 读库层按序取第一个在职的：覆盖人停用回落到轮换，值班人停用在同层顺延，同层都不在职才跳层。
   */
  candidates: string[]
  /** 本段值班的起止（覆盖段取覆盖的起止，轮换段取班次起止），都裁剪到版本的生效区间内 */
  start: Date | null
  end: Date | null
}

function activeOverride(overrides: OverrideView[], layerId: string, at: Date): OverrideView | null {
  const t = at.getTime()
  let hit: OverrideView | null = null
  for (const o of overrides) {
    if (o.layerId !== layerId) continue
    if (o.startsAt.getTime() <= t && t < o.endsAt.getTime()) {
      // 同层重叠：后建的盖住先建的（换班改了主意，再建一条就行）
      if (!hit || o.createdAt.getTime() > hit.createdAt.getTime()) hit = o
    }
  }
  return hit
}

const later = (a: Date, b: Date | null) => (b && b.getTime() > a.getTime() ? b : a)
const earlier = (a: Date, b: Date | null) => (b && b.getTime() < a.getTime() ? b : a)

/** 每一层在 at 时刻谁值班（按那一刻生效的版本，含覆盖），按 level 升序 */
export function whoIsOnCall(view: ScheduleView, overrides: OverrideView[], at: Date): LayerOnCall[] {
  const v = versionAt(view, at)
  if (!v) return []
  const tz = v.version.timezone
  // 班次开始时刻只用于展示。第一版按这一班的开头算（与日历 buildCalendar 同口径：13:05 建的表，09:00 那一班显示 09:00 起）；
  // 后续版本之前是上一版在排，开始时刻不早于版本切换
  const firstVersion = !view.versions.some((x) => Date.parse(x.effectiveFrom) < v.from.getTime())
  const shownFrom = firstVersion ? null : v.from
  return [...v.version.layers]
    .sort((a, b) => a.level - b.level)
    .map((layer) => {
      const slot = rotationSlotAt(layer, tz, at)
      const n = layer.participants.length
      // 轮换顺延序列：从本班的人开始，按轮换顺序把同层所有人排一遍
      const rotation = slot && n ? Array.from({ length: n }, (_, i) => layer.participants[mod(slot.index + i, n)]) : []
      const ov = activeOverride(overrides, layer.id, at)
      const candidates = [...new Set([...(ov ? [ov.userId] : []), ...rotation])]
      if (ov) {
        return {
          layerId: layer.id,
          layerName: layer.name,
          level: layer.level,
          userId: ov.userId,
          source: 'OVERRIDE' as const,
          overrideId: ov.id,
          candidates,
          start: ov.startsAt,
          end: ov.endsAt,
        }
      }
      return {
        layerId: layer.id,
        layerName: layer.name,
        level: layer.level,
        userId: slot?.userId ?? null,
        source: slot?.userId ? ('ROTATION' as const) : null,
        overrideId: null,
        candidates,
        start: slot ? later(slot.start, shownFrom) : null,
        end: slot ? earlier(slot.end, v.to) : null,
      }
    })
}

/**
 * 「下一个交接时刻」：此刻生效版本里一线的下一班开始；一线没排或轮换还没开始，取第 0 班开始（在未来时），
 * 都没有返回 null（调用方按立即生效处理）。改配置默认从这一刻生效。
 */
export function nextHandoff(view: ScheduleView, at: Date): Date | null {
  const v = versionAt(view, at)
  const layer = v?.version.layers.slice().sort((a, b) => a.level - b.level)[0]
  if (!v || !layer) return null
  const k = shiftIndexAt(layer.rotation, v.version.timezone, at)
  const next = shiftStart(layer.rotation, v.version.timezone, k === null ? 0 : k + 1)
  return next.getTime() > at.getTime() ? next : null
}

/**
 * 交接单的班次：一线最近一个不晚于 at 的交接时刻（轮换换班，或版本切换），以及上一班的开始。
 * 交接单按「刚结束的那一班 [prevStart, boundary)」生成。没有可交接的上一班返回 null。
 * 上一班按 boundary 前一刻生效的版本算（版本切换那一刻，前后两版的班次不一样）。
 */
export function lastHandoff(
  view: ScheduleView,
  at: Date
): { boundary: Date; prevStart: Date; layerId: string } | null {
  const v = versionAt(view, at)
  const layer = v?.version.layers.slice().sort((a, b) => a.level - b.level)[0]
  if (!v || !layer) return null
  const tz = v.version.timezone
  const k = shiftIndexAt(layer.rotation, tz, at)
  const rotBoundary = k !== null ? shiftStart(layer.rotation, tz, k) : null
  const hasPrevVersion = view.versions.some((x) => Date.parse(x.effectiveFrom) < v.from.getTime())
  let boundary: Date | null = null
  if (rotBoundary && rotBoundary.getTime() >= v.from.getTime()) boundary = rotBoundary
  else if (hasPrevVersion) boundary = v.from
  if (!boundary) return null

  const before = new Date(boundary.getTime() - 1)
  const pv = versionAt(view, before)
  if (!pv) return null
  const pLayers = pv.version.layers.slice().sort((a, b) => a.level - b.level)
  const pLayer = pLayers.find((l) => l.id === layer.id) ?? pLayers[0]
  if (!pLayer) return null
  const pk = shiftIndexAt(pLayer.rotation, pv.version.timezone, before)
  if (pk === null) return null
  const prevStart = later(shiftStart(pLayer.rotation, pv.version.timezone, pk), pv.from)
  return { boundary, prevStart, layerId: layer.id }
}

// ========== 日历 ==========

export interface CalendarSegment {
  layerId: string
  userId: string | null
  start: Date
  end: Date
  source: 'ROTATION' | 'OVERRIDE'
  overrideId: string | null
}

export const MAX_CALENDAR_DAYS = 31
const MAX_SEGMENTS_PER_LAYER = 1000

/** 日历里出现的层（跨版本按 ID 合并，名称与 level 取区间内最新那版） */
export function calendarLayers(view: ScheduleView, from: Date, to: Date): Array<{ id: string; name: string; level: number }> {
  const out = new Map<string, { id: string; name: string; level: number }>()
  for (let i = 0; i < view.versions.length; i++) {
    const vf = Date.parse(view.versions[i].effectiveFrom)
    const vt = view.versions[i + 1] ? Date.parse(view.versions[i + 1].effectiveFrom) : Infinity
    if (vt <= from.getTime() || vf >= to.getTime()) continue
    for (const l of view.versions[i].layers) out.set(l.id, { id: l.id, name: l.name, level: l.level })
  }
  return [...out.values()].sort((a, b) => a.level - b.level)
}

/**
 * [from, to) 内每层的值班段：按版本分段，每段里先铺轮换班次，再按创建先后把覆盖「刷」上去
 * （切开被盖住的班次）。覆盖只在包含这一层的版本区间里生效。段都裁剪到 [from, to) 以内。
 */
export function buildCalendar(view: ScheduleView, overrides: OverrideView[], from: Date, to: Date): CalendarSegment[] {
  const out: CalendarSegment[] = []
  for (let i = 0; i < view.versions.length; i++) {
    const version = view.versions[i]
    const wf = Math.max(Date.parse(version.effectiveFrom), from.getTime())
    const wt = Math.min(view.versions[i + 1] ? Date.parse(view.versions[i + 1].effectiveFrom) : Infinity, to.getTime())
    if (wt <= wf) continue
    const tz = version.timezone
    for (const layer of [...version.layers].sort((a, b) => a.level - b.level)) {
      let segs: CalendarSegment[] = []
      // 第一版从「建表那一刻所在班次」的开头画起：今天 13:00 建的表，09:00 起那一班的人在日历上也该看得到
      // （当前值班也按这一班算人）。只回溯这一班，不把轮换往建表前无限外推。只影响日历展示，呼叫 / 交接仍按 versionAt
      let lf = wf
      if (i === 0) {
        const k0 = shiftIndexAt(layer.rotation, tz, new Date(version.effectiveFrom))
        if (k0 !== null) lf = Math.max(from.getTime(), Math.min(wf, shiftStart(layer.rotation, tz, k0).getTime()))
      }
      // 从窗口起点所在班次铺起；轮换还没开始就从第 0 班铺
      let k = shiftIndexAt(layer.rotation, tz, new Date(lf)) ?? 0
      for (let n = 0; n < MAX_SEGMENTS_PER_LAYER; n++, k++) {
        const s = slotOf(layer, tz, k)
        if (s.start.getTime() >= wt) break
        const start = Math.max(s.start.getTime(), lf)
        const end = Math.min(s.end.getTime(), wt)
        if (end > start) {
          segs.push({ layerId: layer.id, userId: s.userId, start: new Date(start), end: new Date(end), source: 'ROTATION', overrideId: null })
        }
      }
      const mine = overrides
        .filter((o) => o.layerId === layer.id)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      for (const o of mine) {
        const os = Math.max(o.startsAt.getTime(), lf)
        const oe = Math.min(o.endsAt.getTime(), wt)
        if (oe <= os) continue
        segs = paint(segs, { layerId: layer.id, userId: o.userId, start: new Date(os), end: new Date(oe), source: 'OVERRIDE', overrideId: o.id })
      }
      out.push(...segs)
    }
  }
  return out
}

/** 把 top 盖到 segs 上：重叠部分切掉，top 插入，保持按开始时刻有序 */
function paint(segs: CalendarSegment[], top: CalendarSegment): CalendarSegment[] {
  const ts = top.start.getTime()
  const te = top.end.getTime()
  const out: CalendarSegment[] = []
  for (const s of segs) {
    const ss = s.start.getTime()
    const se = s.end.getTime()
    if (se <= ts || ss >= te) {
      out.push(s)
      continue
    }
    if (ss < ts) out.push({ ...s, end: new Date(ts) })
    if (se > te) out.push({ ...s, start: new Date(te) })
  }
  out.push(top)
  return out.sort((a, b) => a.start.getTime() - b.start.getTime())
}
