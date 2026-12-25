// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { tr } from '../lib/locale'
import { prisma } from '../lib/prisma'
import { logger } from '../lib/logger'
import type { TicketPriority } from '@prisma/client'

// ========== 类型定义 ==========

interface TimingConfig {
  firstResponseMinutes: number
  firstHandleMinutes: number
  resolveMinutes: number
  closeMinutes: number
}

export interface BusinessHours {
  /**
   * 计时口径。缺省（老数据没有这个键）= 'business'，按工作日 + 工作时段累计。
   * '24x7' 表示全天候值守：截止时间按自然分钟（墙上时间）推进，其余字段只做展示保留。
   * why 放进 businessHours JSON 而不是加列：老规则不带这个键时行为与之前完全一致，
   * 无需迁移；只有管理员在界面上改成 7x24 的规则才会切换口径。
   */
  mode?: 'business' | '24x7'
  workDays: number[] // 0=Sun, 1=Mon … 6=Sat
  startTime: string  // "09:00"
  endTime: string    // "18:00"
  timezone: string   // "Asia/Shanghai"
  holidays: string[] // ["2026-01-01", ...]
}

export interface SlaStatus {
  slaRuleId: string
  slaRuleName: string
  attachedAt: string // ISO

  // 各节点截止时间（ISO 字符串）
  firstResponseDue: string | null
  firstHandleDue: string | null
  resolveDue: string | null
  closeDue: string | null

  // 实际完成时间
  firstResponseAt: string | null
  firstHandleAt: string | null
  resolvedAt: string | null
  closedAt: string | null

  // 违约状态
  breached: boolean
  breachedNodes: string[] // e.g. ["firstResponse", "resolve"]
  // 已发过「即将违约」提醒的节点。巡检每分钟跑一次，没这个标记预警窗口内每分钟都会重复提醒。
  // 可选：老数据没有这个键，读时按空数组处理。
  warnedNodes?: string[]

  // 暂停支持（工单 PENDING 时暂停 SLA 计时）
  pausedAt: string | null
  totalPausedMs: number

  // 重开：最近一次重开时刻与累计重开次数（老数据没有这两个键）。
  // 升级策略用它们定「这一轮」的起算点与幂等键 —— 重开后解决类级别重新开放。
  reopenedAt?: string | null
  reopenCount?: number

  /**
   * 各节点本轮的时限预算（分钟），在挂载 / 重开 / 改挂规则算截止点的同一时刻写下。
   * why 落进 slaStatus：截止点是按当时的规则时限算死的，管理员之后改了规则时限，
   * 再拿规则「现在」的时限当预算，升级策略的百分比就会对不上截止点（提前或延后触发）。
   * 老数据没有这个键，读方回落到规则配置。
   */
  budgets?: Partial<Record<'firstResponse' | 'firstHandle' | 'resolve' | 'close', number>>
}

/** 按选中的那组时限生成各节点预算；0 / 缺失（该节点不计时）不写 */
function budgetsOf(config: TimingConfig): NonNullable<SlaStatus['budgets']> {
  const out: NonNullable<SlaStatus['budgets']> = {}
  if (config.firstResponseMinutes > 0) out.firstResponse = config.firstResponseMinutes
  if (config.firstHandleMinutes > 0) out.firstHandle = config.firstHandleMinutes
  if (config.resolveMinutes > 0) out.resolve = config.resolveMinutes
  if (config.closeMinutes > 0) out.close = config.closeMinutes
  return out
}

// ========== 工作时间计算 ==========

/**
 * 解析 "HH:MM" 为当天的分钟偏移
 */
function parseTimeToMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number)
  return h * 60 + m
}

/** 规则是否为 7x24 全天候口径 */
export function is24x7(bh: Pick<BusinessHours, 'mode'> | null | undefined): boolean {
  return bh?.mode === '24x7'
}

/**
 * 判断给定时间点是否在工作时间内
 *
 * 同时服务 SLA 规则与个人排班（assignment.isOnDuty）。排班可以跨午夜（夜班 22:00-06:00），
 * 所以 endTime <= startTime 视为跨天时段：
 * - 当天 >= startTime 的部分归属当天，按当天是否工作日 / 节假日判断；
 * - 次日 < endTime 的部分归属**前一天**的班次，按前一天判断 —— 周五夜班延续到周六凌晨
 *   仍算在岗，周日夜里（周日不排班）则不算。
 * startTime === endTime 视为从 startTime 起的整 24 小时班。
 */
export function isWithinBusinessHours(date: Date, bh: BusinessHours): boolean {
  if (is24x7(bh)) return true

  // 转换到业务时区来判断
  const localeStr = date.toLocaleString('en-US', { timeZone: bh.timezone })
  const localDate = new Date(localeStr)
  const holidays = bh.holidays ?? []

  const isWorkDay = (d: Date) =>
    bh.workDays.includes(d.getDay()) && !holidays.includes(formatLocalDate(d))

  const minutesOfDay = localDate.getHours() * 60 + localDate.getMinutes()
  const start = parseTimeToMinutes(bh.startTime)
  const end = parseTimeToMinutes(bh.endTime)

  if (start < end) {
    return isWorkDay(localDate) && minutesOfDay >= start && minutesOfDay < end
  }

  // 跨午夜时段（含 start === end 的 24 小时班）
  if (minutesOfDay >= start) return isWorkDay(localDate)
  if (minutesOfDay < end) {
    const prevDay = new Date(localDate)
    prevDay.setDate(prevDay.getDate() - 1)
    return isWorkDay(prevDay)
  }
  return false
}

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * 校验 SLA 规则的 businessHours，返回面向客户的中文错误（null = 合法）。
 *
 * why 不允许 SLA 工作时段跨午夜：addBusinessMinutes / businessMinutesBetween 只按
 * 「当天 start 到 end」累计，跨天时段会退化为自然时间，算出的截止时间与管理员预期不符。
 * 夜间也要计时的团队应选 7x24。个人排班（isOnDuty）不走这里，可以跨午夜。
 */
export function validateSlaBusinessHours(bh: BusinessHours): string | null {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: bh.timezone })
  } catch {
    return 'SLA 工作时间的时区无效'
  }
  if (is24x7(bh)) return null
  if (!HHMM_RE.test(bh.startTime) || !HHMM_RE.test(bh.endTime)) {
    return 'SLA 工作时间格式应为 HH:MM'
  }
  if (parseTimeToMinutes(bh.startTime) >= parseTimeToMinutes(bh.endTime)) {
    return 'SLA 工作时间的开始必须早于结束，夜间也需计时请选择 7x24'
  }
  if (bh.workDays.length === 0) return 'SLA 工作日至少选择一天'
  if (bh.holidays.some((h) => !DATE_RE.test(h))) return 'SLA 节假日格式应为 YYYY-MM-DD'
  return null
}

/**
 * 目标时区相对服务器本地时区的偏移（毫秒），在给定时刻求值。
 *
 * 原理：`toLocaleString(tz)` 给出目标时区的墙上时间，再用 `new Date()` 按
 * **服务器本地时区**解析回来，两者之差正好是 offset_目标 − offset_服务器。
 * toLocaleString 会丢掉毫秒，所以先把 at 对齐到秒再作差。
 */
function tzOffsetMs(at: Date, timeZone: string): number {
  const asLocal = new Date(at.toLocaleString('en-US', { timeZone }))
  return asLocal.getTime() - Math.floor(at.getTime() / 1000) * 1000
}

/**
 * 把「目标时区的墙上时间」还原成真正的 UTC 时刻。
 *
 * why 要两趟(DST)：偏移本身依赖时刻，而我们只有墙上时间。原实现是在**推进前**的
 * 时刻算一次偏移，再套到**推进后**（常常是次日）的墙上时间上 —— 只要中间跨过夏令时
 * 切换，结果就整整差一小时，SLA 截止时间随之错一小时。默认的 Asia/Shanghai 无 DST
 * 所以看不出来，配 America/New_York 之类的租户则会在切换日出问题。
 * 先用墙上时间估一次偏移得到近似时刻，再在近似时刻上重算偏移，即可落到正确的一侧。
 */
export function zonedWallTimeToUtc(wall: Date, timeZone: string): Date {
  const approx = new Date(wall.getTime() - tzOffsetMs(wall, timeZone))
  return new Date(wall.getTime() - tzOffsetMs(approx, timeZone))
}

/**
 * 格式化为 YYYY-MM-DD
 */
function formatLocalDate(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * 把墙上时间拨到当天营业开始，再还原成 UTC。
 *
 * why 不用毫秒加法：夏令时当天、营业开始之前，墙上的「差几分钟」不等于 UTC 差几分钟。
 * 2026-03-08 纽约 01:30 到 09:00 中间跳过了一小时，按 7.5 小时的毫秒数往前加会落到 10:00。
 */
function atBusinessStart(localWall: Date, bh: { startTime: string; timezone: string }): Date {
  const [hour, minute] = bh.startTime.split(':').map(Number) as [number, number]
  localWall.setHours(hour, minute, 0, 0)
  return zonedWallTimeToUtc(localWall, bh.timezone)
}

/**
 * 核心：从 startTime 开始，累加 N 分钟的工作时间，返回截止 Date（UTC）
 *
 * 只计算工作时间内的分钟数。如果 startTime 不在工作时间内，
 * 自动推进到下一个工作时间段的开始。
 */
export function addBusinessMinutes(
  startTime: Date,
  minutes: number,
  bh: BusinessHours
): Date {
  if (minutes <= 0) return startTime
  // 7x24：按墙上时间推进，夜间 / 周末 / 节假日照常计时
  if (is24x7(bh)) return new Date(startTime.getTime() + minutes * 60_000)

  const startMin = parseTimeToMinutes(bh.startTime)
  const endMin = parseTimeToMinutes(bh.endTime)
  const dailyWorkMinutes = endMin - startMin

  if (dailyWorkMinutes <= 0) {
    // 配置异常，按自然时间回退
    return new Date(startTime.getTime() + minutes * 60_000)
  }

  let remaining = minutes
  let current = new Date(startTime)

  // 最大迭代 365 天防死循环
  for (let safety = 0; safety < 365 && remaining > 0; safety++) {
    // 转换到业务时区
    const localeStr = current.toLocaleString('en-US', { timeZone: bh.timezone })
    const localCurrent = new Date(localeStr)

    const dayOfWeek = localCurrent.getDay()
    const dateStr = formatLocalDate(localCurrent)
    const isWorkDay = bh.workDays.includes(dayOfWeek) && !bh.holidays.includes(dateStr)

    if (!isWorkDay) {
      // 跳到明天工作开始
      localCurrent.setDate(localCurrent.getDate() + 1)
      localCurrent.setHours(
        ...bh.startTime.split(':').map(Number) as [number, number],
        0, 0
      )
      current = zonedWallTimeToUtc(localCurrent, bh.timezone)
      continue
    }

    const currentMinOfDay = localCurrent.getHours() * 60 + localCurrent.getMinutes()

    if (currentMinOfDay < startMin) {
      // 还没到工作开始，拨到今天的营业开始（夏令时早晨不能按毫秒差推进）
      current = atBusinessStart(localCurrent, bh)
      continue
    }

    if (currentMinOfDay >= endMin) {
      // 已过今天工作结束，推到明天工作开始
      localCurrent.setDate(localCurrent.getDate() + 1)
      localCurrent.setHours(
        ...bh.startTime.split(':').map(Number) as [number, number],
        0, 0
      )
      current = zonedWallTimeToUtc(localCurrent, bh.timezone)
      continue
    }

    // 当前在工作时间内，今天还剩多少工作分钟
    const remainingToday = endMin - currentMinOfDay

    if (remaining <= remainingToday) {
      // 今天就能消耗完
      return new Date(current.getTime() + remaining * 60_000)
    }

    // 消耗今天剩余的工作分钟，推到明天
    remaining -= remainingToday
    current = new Date(current.getTime() + remainingToday * 60_000)
    // 继续循环会跳到明天
  }

  return current
}

/**
 * addBusinessMinutes 的逆运算：两点之间有多少工作分钟。end <= start 返回 0。
 * 暂停恢复时用它把「到截止点还剩多少工作时间」算出来，再从恢复时刻重新推进。
 */
export function businessMinutesBetween(start: Date, end: Date, bh: BusinessHours): number {
  if (end.getTime() <= start.getTime()) return 0
  if (is24x7(bh)) return Math.floor((end.getTime() - start.getTime()) / 60_000)

  const startMin = parseTimeToMinutes(bh.startTime)
  const endMin = parseTimeToMinutes(bh.endTime)
  if (endMin - startMin <= 0) {
    return Math.floor((end.getTime() - start.getTime()) / 60_000)
  }

  let total = 0
  let current = new Date(start)
  for (let safety = 0; safety < 365 && current.getTime() < end.getTime(); safety++) {
    const localCurrent = new Date(current.toLocaleString('en-US', { timeZone: bh.timezone }))
    const dayOfWeek = localCurrent.getDay()
    const dateStr = formatLocalDate(localCurrent)
    const isWorkDay = bh.workDays.includes(dayOfWeek) && !bh.holidays.includes(dateStr)
    const currentMinOfDay = localCurrent.getHours() * 60 + localCurrent.getMinutes()

    if (!isWorkDay || currentMinOfDay >= endMin) {
      localCurrent.setDate(localCurrent.getDate() + 1)
      localCurrent.setHours(...bh.startTime.split(':').map(Number) as [number, number], 0, 0)
      current = zonedWallTimeToUtc(localCurrent, bh.timezone)
      continue
    }
    if (currentMinOfDay < startMin) {
      current = atBusinessStart(localCurrent, bh)
      continue
    }

    // 今天工作段内：取到工作结束或到 end 两者的较早者
    const workEndToday = new Date(current.getTime() + (endMin - currentMinOfDay) * 60_000)
    const chunkEnd = workEndToday.getTime() < end.getTime() ? workEndToday : end
    total += Math.floor((chunkEnd.getTime() - current.getTime()) / 60_000)
    current = workEndToday
  }
  return total
}

// ========== SLA 规则匹配 ==========

/**
 * 为工单匹配最合适的 SLA 规则
 *
 * 匹配逻辑：
 * 1. 同优先级 + 激活状态 + 未删除
 * 2. 优先级高的规则优先（priority 字段）
 * 3. 有更多匹配条件的规则优先（category, customerIds 等）
 * 4. 回退到 isDefault 规则
 */
export async function matchSlaRule(
  tenantId: string,
  ticket: {
    priority: TicketPriority
    category?: string | null
    customerId?: string | null
    assignmentGroup?: string | null
  }
) {
  const rules = await prisma.slaRule.findMany({
    where: {
      tenantId,
      ticketPriority: ticket.priority,
      isActive: true,
      isDeleted: false,
    },
    orderBy: { priority: 'desc' },
  })

  if (!rules.length) return null

  // 评分匹配：条件匹配越多分数越高。
  //
  // bestScore 从 0 起（不是 -1）：负分意味着规则**显式限定了** category / customerId /
  // assignmentGroup 而当前工单不符合，这种规则必须落选。此前初值是 -1 且 bestRule 预置
  // 成 rules[0]，结果是「所有规则都不匹配」时仍会套用优先级最高的那条 —— 一条限定
  // phishing 的 SLA 会被拿去算 malware 工单的时限。
  let bestRule: (typeof rules)[number] | null = null
  let bestScore = 0

  for (const rule of rules) {
    let score = 0

    // category 匹配
    if (rule.categories.length > 0) {
      if (ticket.category && rule.categories.includes(ticket.category)) {
        score += 10
      } else {
        score -= 5 // 指定了 category 但不匹配，降分
      }
    }

    // customerId 匹配
    if (rule.customerIds.length > 0) {
      if (ticket.customerId && rule.customerIds.includes(ticket.customerId)) {
        score += 10
      } else {
        score -= 5
      }
    }

    // assignmentGroup 匹配
    if (rule.assignmentGroups.length > 0) {
      if (ticket.assignmentGroup && rule.assignmentGroups.includes(ticket.assignmentGroup)) {
        score += 10
      } else {
        score -= 5
      }
    }

    // isDefault 作为兜底
    if (rule.isDefault) score += 1

    if (score > bestScore) {
      bestScore = score
      bestRule = rule
    }
  }

  // 无正分规则时回退到该优先级下的默认规则；连默认规则都没有就不挂 SLA
  // （宁可没有 SLA，也不要用一条条件不符的规则算出错误的截止时间）。
  return bestRule ?? rules.find((r) => r.isDefault) ?? null
}

// ========== SLA 状态计算 ==========

// 已删除 pickTimingConfig / getWorkStartUTC：两者都没有任何调用方，而且
// pickTimingConfig 的两个分支返回同一个值（`? businessConfig : businessConfig`），
// 留着只会让人误以为它就是配置选择器。真正的选择逻辑内联在 buildSlaStatus 里。

/**
 * 为工单生成完整的 SLA 状态对象
 */
export function buildSlaStatus(
  rule: {
    id: string
    name: string
    businessHoursConfig: unknown
    nonBusinessHoursConfig: unknown
    businessHours: unknown
  },
  ticketCreatedAt: Date
): SlaStatus {
  const bh = rule.businessHours as BusinessHours
  const bhConfig = rule.businessHoursConfig as TimingConfig
  const nbhConfig = rule.nonBusinessHoursConfig as TimingConfig

  // 非工作时间提交的工单使用 nonBusinessHoursConfig（更宽松）
  const config = isWithinBusinessHours(ticketCreatedAt, bh) ? bhConfig : nbhConfig

  return {
    slaRuleId: rule.id,
    slaRuleName: rule.name,
    attachedAt: ticketCreatedAt.toISOString(),

    firstResponseDue: config.firstResponseMinutes > 0
      ? addBusinessMinutes(ticketCreatedAt, config.firstResponseMinutes, bh).toISOString()
      : null,
    firstHandleDue: config.firstHandleMinutes > 0
      ? addBusinessMinutes(ticketCreatedAt, config.firstHandleMinutes, bh).toISOString()
      : null,
    resolveDue: config.resolveMinutes > 0
      ? addBusinessMinutes(ticketCreatedAt, config.resolveMinutes, bh).toISOString()
      : null,
    closeDue: config.closeMinutes > 0
      ? addBusinessMinutes(ticketCreatedAt, config.closeMinutes, bh).toISOString()
      : null,

    firstResponseAt: null,
    firstHandleAt: null,
    resolvedAt: null,
    closedAt: null,

    breached: false,
    breachedNodes: [],
    warnedNodes: [],

    pausedAt: null,
    totalPausedMs: 0,

    budgets: budgetsOf(config),
  }
}

// ========== SLA 里程碑更新 ==========

/** updateSlaMilestone 重算截止点要用的规则字段，与 buildSlaStatus 入参同形 */
export interface SlaRuleTiming {
  businessHoursConfig: unknown
  nonBusinessHoursConfig: unknown
  businessHours: unknown
}

/**
 * 首次响应的唯一判定：已记录就不动，没记录才记成 now。
 * 两个来源共用它：离开 NEW（updateSlaMilestone），以及服务台成员发对外评论（recordFirstResponse）。
 */
export function markFirstResponse(slaStatus: SlaStatus, now: Date): SlaStatus {
  if (slaStatus.firstResponseAt) return slaStatus
  return { ...slaStatus, firstResponseAt: now.toISOString() }
}

/**
 * 服务台成员在工单上发了对外评论（公开回复）：算首次响应。
 *
 * why 不只看状态：客户关心的是「有人回我了没有」，分析员常常先回一句「已收到、在查」，
 * 状态还停在 NEW；不算的话首响 SLA 白白违约，升级策略的 NO_RESPONSE 也会把已经回过的单升上去。
 * 内部评论、报单人自己的评论、自动化写的评论都不算 —— 调用方只在「服务台成员 + 对外」时调。
 *
 * 判定与 markFirstResponse 相同（已记录不覆盖），写库用条件更新把它做成原子的：
 * 和状态流转的整体回写并发时，先写进去的那个时刻不会被后来的覆盖。暂停中的单照记（客户确实被回复了），
 * 截止点的暂停顺延逻辑不受影响。返回是否这次记下的。
 */
export async function recordFirstResponse(tenantId: string, ticketId: string, now: Date = new Date()): Promise<boolean> {
  const patch = markFirstResponse({ firstResponseAt: null } as SlaStatus, now)
  const n = await prisma.$executeRaw`
    UPDATE "Ticket"
    SET "slaStatus" = "slaStatus" || ${JSON.stringify({ firstResponseAt: patch.firstResponseAt })}::jsonb
    WHERE "id" = ${ticketId} AND "tenantId" = ${tenantId}
      AND "slaStatus" IS NOT NULL
      AND COALESCE("slaStatus"->>'firstResponseAt', '') = ''
  `
  return n > 0
}

/**
 * 工单状态变更时更新 SLA 里程碑
 *
 * - NEW → TRIAGE/IN_PROGRESS: 记录 firstResponseAt（markFirstResponse）
 * - TRIAGE → IN_PROGRESS: 记录 firstHandleAt
 * - * → RESOLVED: 记录 resolvedAt
 * - * → CLOSED: 记录 closedAt
 * - * → PENDING: 暂停 SLA 计时
 * - PENDING → *: 恢复 SLA 计时，调整截止时间
 * - * → REOPENED: 清 resolvedAt/closedAt，从重开时刻重算解决与关闭截止点
 *
 * rule 给了才能按工作时间重算；不给则退化为按自然时间顺延（老调用方兼容，
 * 但跨周末暂停 48h 会把 4 工作小时的 SLA 顺延 48 自然小时）。
 */
export function updateSlaMilestone(
  slaStatus: SlaStatus,
  oldStatus: string,
  newStatus: string,
  now: Date = new Date(),
  rule?: SlaRuleTiming | null
): SlaStatus {
  const updated = { ...slaStatus }
  const nowISO = now.toISOString()
  const bh = rule?.businessHours as BusinessHours | undefined

  // 暂停处理：进入 PENDING
  if (newStatus === 'PENDING' && !updated.pausedAt) {
    updated.pausedAt = nowISO
    return updated
  }

  // 恢复处理：离开 PENDING，调整所有未完成节点的截止时间
  if (oldStatus === 'PENDING' && newStatus !== 'PENDING' && updated.pausedAt) {
    const pausedAt = new Date(updated.pausedAt)
    const pausedMs = now.getTime() - pausedAt.getTime()
    updated.totalPausedMs += pausedMs
    updated.pausedAt = null

    // 截止点是按工作时间算的，顺延也必须按工作时间：暂停时还剩 N 个工作分钟，
    // 恢复后就从恢复时刻再推进 N 个工作分钟。直接加自然时长会把周末算进去，
    // 还可能让截止点落在非工作时段。暂停时已经超期的节点不动（remaining=0）。
    const adjustDue = (due: string | null, completedAt: string | null) => {
      if (!due || completedAt) return due
      const dueDate = new Date(due)
      if (!bh) return new Date(dueDate.getTime() + pausedMs).toISOString()
      const remaining = businessMinutesBetween(pausedAt, dueDate, bh)
      if (remaining <= 0) return due
      return addBusinessMinutes(now, remaining, bh).toISOString()
    }

    updated.firstResponseDue = adjustDue(updated.firstResponseDue, updated.firstResponseAt)
    updated.firstHandleDue = adjustDue(updated.firstHandleDue, updated.firstHandleAt)
    updated.resolveDue = adjustDue(updated.resolveDue, updated.resolvedAt)
    updated.closeDue = adjustDue(updated.closeDue, updated.closedAt)
  }

  // 重开：解决 / 关闭节点清零重计，否则重开的单不再受解决 SLA 约束
  if (newStatus === 'REOPENED') {
    updated.reopenedAt = nowISO
    updated.reopenCount = (updated.reopenCount ?? 0) + 1
    updated.resolvedAt = null
    updated.closedAt = null
    updated.breachedNodes = updated.breachedNodes.filter((n) => n !== 'resolve' && n !== 'close')
    updated.breached = updated.breachedNodes.length > 0
    updated.warnedNodes = (updated.warnedNodes ?? []).filter((n) => n !== 'resolve' && n !== 'close')
    if (rule && bh) {
      const config = (isWithinBusinessHours(now, bh)
        ? rule.businessHoursConfig
        : rule.nonBusinessHoursConfig) as TimingConfig
      updated.resolveDue = config.resolveMinutes > 0
        ? addBusinessMinutes(now, config.resolveMinutes, bh).toISOString()
        : null
      updated.closeDue = config.closeMinutes > 0
        ? addBusinessMinutes(now, config.closeMinutes, bh).toISOString()
        : null
      // 解决 / 关闭的预算换成本轮（重开时刻）选中的那组，首响 / 首处置沿用挂载时的
      const { resolve, close } = budgetsOf(config)
      updated.budgets = { ...(updated.budgets ?? {}), resolve, close }
    }
  }

  // 首次响应：从 NEW 转出（已经被公开回复记过的不覆盖）
  let marked = oldStatus === 'NEW' ? markFirstResponse(updated, now) : updated

  // 首次处理：进入 IN_PROGRESS
  if (newStatus === 'IN_PROGRESS' && !marked.firstHandleAt) {
    // 首次响应也一并记录
    marked = { ...markFirstResponse(marked, now), firstHandleAt: nowISO }
  }
  Object.assign(updated, marked)

  // 解决
  if (newStatus === 'RESOLVED' && !updated.resolvedAt) {
    updated.resolvedAt = nowISO
  }

  // 关闭
  if (newStatus === 'CLOSED' && !updated.closedAt) {
    updated.closedAt = nowISO
  }

  return updated
}

/**
 * 路由用的封装：按 slaStatus.slaRuleId 现查规则再调 updateSlaMilestone，
 * 让暂停恢复 / 重开都能按工作时间重算。规则已删则退化为自然时间顺延。
 */
export async function updateSlaMilestoneWithRule(
  tenantId: string,
  slaStatus: SlaStatus,
  oldStatus: string,
  newStatus: string,
  now: Date = new Date()
): Promise<SlaStatus> {
  const needsRule =
    (oldStatus === 'PENDING' && newStatus !== 'PENDING') || newStatus === 'REOPENED'
  const rule = needsRule && slaStatus.slaRuleId
    ? await prisma.slaRule.findFirst({
        where: { id: slaStatus.slaRuleId, tenantId },
        select: { businessHours: true, businessHoursConfig: true, nonBusinessHoursConfig: true },
      })
    : null
  return updateSlaMilestone(slaStatus, oldStatus, newStatus, now, rule)
}

// ========== SLA 违约检测 ==========

/**
 * 各节点的「实际完成时刻」，供违约 / 预警判断用。
 *
 * why 首响 / 首处置要用 resolvedAt、closedAt 兜底：巡检现在也扫 RESOLVED 工单（关闭时限
 * 只在 RESOLVED 阶段走），而 TRIAGE → RESOLVED 这类没经过 IN_PROGRESS 的单 firstHandleAt
 * 永远为空。不兜底的话，已经解决的单会在 firstHandleDue 过后被追判「首次处置违约」。
 * 工单都解决了，前置节点自然视为已完成。
 */
function effectiveCompletion(s: SlaStatus) {
  const finished = s.resolvedAt ?? s.closedAt
  return {
    firstResponse: s.firstResponseAt ?? finished,
    firstHandle: s.firstHandleAt ?? finished,
  }
}

interface BreachInfo {
  node: string
  dueAt: Date
  delayMinutes: number
}

/**
 * 检测 SLA 状态中哪些节点已违约（截止时间已过但未完成）
 */
export function detectBreaches(slaStatus: SlaStatus, now: Date = new Date()): BreachInfo[] {
  // 如果 SLA 已暂停，不检测违约
  if (slaStatus.pausedAt) return []

  const breaches: BreachInfo[] = []

  const check = (node: string, due: string | null, completedAt: string | null) => {
    if (!due || completedAt) return
    if (slaStatus.breachedNodes.includes(node)) return // 已记录过

    const dueDate = new Date(due)
    if (now > dueDate) {
      breaches.push({
        node,
        dueAt: dueDate,
        delayMinutes: Math.round((now.getTime() - dueDate.getTime()) / 60_000),
      })
    }
  }

  const done = effectiveCompletion(slaStatus)
  check('firstResponse', slaStatus.firstResponseDue, done.firstResponse)
  check('firstHandle', slaStatus.firstHandleDue, done.firstHandle)
  check('resolve', slaStatus.resolveDue, slaStatus.resolvedAt)
  check('close', slaStatus.closeDue, slaStatus.closedAt)

  return breaches
}

/**
 * 检测即将违约的节点（在 notifyBeforeBreachMinutes 内）
 */
export function detectUpcomingBreaches(
  slaStatus: SlaStatus,
  warningMinutes: number,
  now: Date = new Date()
): string[] {
  if (slaStatus.pausedAt) return []

  const upcoming: string[] = []
  const warningMs = warningMinutes * 60_000

  const warned = slaStatus.warnedNodes ?? []

  const check = (node: string, due: string | null, completedAt: string | null) => {
    if (!due || completedAt) return
    if (slaStatus.breachedNodes.includes(node)) return
    if (warned.includes(node)) return // 已提醒过

    const dueDate = new Date(due)
    const timeLeft = dueDate.getTime() - now.getTime()
    if (timeLeft > 0 && timeLeft <= warningMs) {
      upcoming.push(node)
    }
  }

  const done = effectiveCompletion(slaStatus)
  check('firstResponse', slaStatus.firstResponseDue, done.firstResponse)
  check('firstHandle', slaStatus.firstHandleDue, done.firstHandle)
  check('resolve', slaStatus.resolveDue, slaStatus.resolvedAt)
  check('close', slaStatus.closeDue, slaStatus.closedAt)

  return upcoming
}

// ========== SLA 状态局部更新 ==========
//
// why 不用 prisma.ticket.update 整体回写：slaStatus 是一个 JSON 列，巡检 worker 与
// 状态接口都会改它。「读快照、改一个字段、整体写回」会让两边互相覆盖：worker 写
// breachedNodes 时抹掉接口刚写的 firstResponseAt，接口写回旧快照又抹掉 breachedNodes，
// 下一分钟 worker 再判一次违约。所以只写变化的键，让 Postgres 做合并。

/**
 * 顶层键浅合并：`slaStatus = slaStatus || patch`。数组键会被整体替换，
 * 追加 breachedNodes / warnedNodes 用 appendSlaNodes。
 * 可传 tx 放进调用方的事务；返回受影响行数。
 */
export async function patchSlaStatus(
  ticketId: string,
  patch: Partial<SlaStatus>,
  client: Pick<typeof prisma, '$executeRaw'> = prisma
): Promise<number> {
  if (Object.keys(patch).length === 0) return 0
  return client.$executeRaw`
    UPDATE "Ticket"
    SET "slaStatus" = COALESCE("slaStatus", '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb
    WHERE "id" = ${ticketId} AND "slaStatus" IS NOT NULL
  `
}

/**
 * 往 breachedNodes / warnedNodes 追加节点（去重）。breachedNodes 非空时同步置 breached=true。
 */
export async function appendSlaNodes(
  ticketId: string,
  field: 'breachedNodes' | 'warnedNodes',
  nodes: string[]
): Promise<number> {
  if (nodes.length === 0) return 0
  const arr = JSON.stringify(nodes)
  // jsonb 没有「数组去重追加」，用子查询把旧数组与新数组合并后 DISTINCT 再聚合
  return prisma.$executeRaw`
    UPDATE "Ticket"
    SET "slaStatus" = jsonb_set(
      CASE WHEN ${field}::text = 'breachedNodes'
        THEN jsonb_set(COALESCE("slaStatus", '{}'::jsonb), '{breached}', 'true'::jsonb)
        ELSE COALESCE("slaStatus", '{}'::jsonb)
      END,
      ARRAY[${field}]::text[],
      (
        SELECT COALESCE(jsonb_agg(DISTINCT v), '[]'::jsonb)
        FROM jsonb_array_elements(COALESCE("slaStatus"->${field}::text, '[]'::jsonb) || ${arr}::jsonb) AS v
      )
    )
    WHERE "id" = ${ticketId} AND "slaStatus" IS NOT NULL
  `
}

/** 找出 after 相对 before 变了的顶层键，给 patchSlaStatus 用，避免把整份快照写回 */
export function diffSlaStatus(before: SlaStatus, after: SlaStatus): Partial<SlaStatus> {
  const patch: Record<string, unknown> = {}
  for (const key of Object.keys(after) as (keyof SlaStatus)[]) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) patch[key] = after[key]
  }
  return patch as Partial<SlaStatus>
}

// ========== 优先级变更后重新匹配 SLA ==========

type SlaDueKey = 'firstResponseDue' | 'firstHandleDue' | 'resolveDue' | 'closeDue'
const SLA_NODES: { node: string; due: SlaDueKey; done: (s: SlaStatus) => string | null }[] = [
  { node: 'firstResponse', due: 'firstResponseDue', done: (s) => s.firstResponseAt },
  { node: 'firstHandle', due: 'firstHandleDue', done: (s) => s.firstHandleAt },
  { node: 'resolve', due: 'resolveDue', done: (s) => s.resolvedAt },
  { node: 'close', due: 'closeDue', done: (s) => s.closedAt },
]

/**
 * 按新规则重算 SLA 状态（纯函数），用于优先级变更后改挂规则。
 *
 * 口径选择：截止时间**从工单创建时间**按新规则重算，而不是从「改优先级那一刻」重新起算。
 * why：SLA 承诺的起点是事件上报时刻。P3 -> P1 若从现在重新计时，等于给升级后的单
 * 白送一整段 P1 时限，「先低报再升级」就能把响应时间藏掉；从创建时间算，升级后
 * 立即暴露已经拖了多久。降级同理按创建时间放宽，不会比原承诺更松。
 *
 * 保留不动的部分：
 * - 已完成的节点（firstResponseAt 等已记录）沿用原截止时间，那是历史事实；
 * - 已违约的节点（breachedNodes）沿用原截止时间，且 breached / breachedNodes 原样保留 ——
 *   降级不能把已发生的违约「洗掉」，SlaBreach 表里的 dueAt 也要和这里对得上；
 * - 暂停：累计暂停时长（totalPausedMs）按自然时间顺延到新截止时间上；当前处于暂停中的，
 *   恢复时由 updateSlaMilestone 按新规则再顺延（slaRuleId 已换成新规则）。
 *   ponytail: 工作时间口径下按自然时长顺延是近似值，与「暂停恢复按工作分钟顺延」略有出入。
 * - 重开过的单（slaStatus.reopenedAt），解决 / 关闭截止点从重开时刻按新规则重算 ——
 *   与 updateSlaMilestone 的重开口径、升级策略的「本轮起点」一致；否则按创建时间重算会让
 *   重开后的单一改优先级就立刻超期。没有 reopenedAt 的老数据仍按创建时间。
 *   ponytail: totalPausedMs 含重开前的挂起，顺延会略偏宽（晚到期），不会提前。
 * - budgets 跟着重算的节点一起换成新规则的时限，没重算的节点保留原值。
 *
 * warnedNodes 只保留截止时间没变的节点，截止时间变了的节点到点前需要重新预警。
 */
export function rebuildSlaStatusForRule(
  old: SlaStatus | null,
  rule: Parameters<typeof buildSlaStatus>[0],
  ticketCreatedAt: Date
): SlaStatus {
  const fresh = buildSlaStatus(rule, ticketCreatedAt)
  if (!old) return fresh
  const reopenFresh = old.reopenedAt ? buildSlaStatus(rule, new Date(old.reopenedAt)) : null

  const breachedNodes = old.breachedNodes ?? []
  const pausedMs = old.totalPausedMs ?? 0
  const next: SlaStatus = { ...old, slaRuleId: rule.id, slaRuleName: rule.name }
  const budgets: NonNullable<SlaStatus['budgets']> = { ...(old.budgets ?? {}) }

  for (const { node, due, done } of SLA_NODES) {
    if (done(old) || breachedNodes.includes(node)) continue
    const src = reopenFresh && (node === 'resolve' || node === 'close') ? reopenFresh : fresh
    const newDue = src[due]
    next[due] = newDue && pausedMs > 0
      ? new Date(new Date(newDue).getTime() + pausedMs).toISOString()
      : newDue
    const key = node as keyof typeof budgets
    const b = src.budgets?.[key]
    if (b) budgets[key] = b
    else delete budgets[key]
  }
  next.budgets = budgets

  next.warnedNodes = (old.warnedNodes ?? []).filter((node) => {
    const key = SLA_NODES.find((n) => n.node === node)?.due
    return key ? old[key] === next[key] : true
  })
  return next
}

/**
 * 工单优先级变更后重新匹配 SLA 规则并重算截止时间。
 *
 * 手工编辑、批量改优先级、AI 研判自动应用、自动化 set_priority 四条路径都在写完
 * priority 之后调这里 —— 规则是按优先级挑的，不重匹配的话 P3 -> P1 仍按 P3 时限考核。
 *
 * 不抛错：调用方的主操作（改优先级）已经成功，SLA 重算失败只记日志，不能让接口 500。
 * 没有匹配规则时保留原 SLA（宁可按旧承诺考核，也不让工单失去时限）。
 */
export async function rematchSlaOnPriorityChange(
  tenantId: string,
  ticketId: string,
  actor: { performedById?: string | null; performedByName?: string | null; isAutomatic?: boolean } = {}
): Promise<boolean> {
  try {
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, tenantId, isDeleted: false },
      select: {
        id: true,
        ticketNumber: true,
        priority: true,
        category: true,
        customerId: true,
        assignmentGroup: true,
        createdAt: true,
        status: true,
        slaRuleId: true,
        slaStatus: true,
      },
    })
    // 已关闭的单 SLA 已经定格，不再改动
    if (!ticket || ticket.status === 'CLOSED') return false

    const rule = await matchSlaRule(tenantId, ticket)
    if (!rule || rule.id === ticket.slaRuleId) return false

    const old = ticket.slaStatus as SlaStatus | null
    const next = rebuildSlaStatusForRule(old, rule, ticket.createdAt)

    await prisma.$transaction(async (tx) => {
      await tx.ticket.updateMany({
        where: { id: ticket.id, tenantId },
        data: { slaRuleId: rule.id, ...(old ? {} : { slaStatus: next as any }) },
      })
      if (old) {
        // 只合并改了的键，不碰 breachedNodes / breached：巡检 worker 可能正在追加违约节点
        await patchSlaStatus(
          ticket.id,
          {
            slaRuleId: next.slaRuleId,
            slaRuleName: next.slaRuleName,
            firstResponseDue: next.firstResponseDue,
            firstHandleDue: next.firstHandleDue,
            resolveDue: next.resolveDue,
            closeDue: next.closeDue,
            warnedNodes: next.warnedNodes,
            budgets: next.budgets,
          },
          tx
        )
      }
      await tx.ticketTimeline.create({
        data: {
          ticketId: ticket.id,
          action: 'SLA_UPDATED',
          description: tr(
            `优先级变为 ${ticket.priority}，SLA 规则改为「${rule.name}」，截止时间按工单创建时间重新计算`,
            `Priority is now ${ticket.priority}. SLA rule changed to "${rule.name}"; due times recalculated from when the ticket was created.`
          ),
          performedById: actor.performedById ?? null,
          performedByName: actor.performedByName ?? null,
          isAutomatic: actor.isAutomatic ?? false,
          metadata: {
            fromSlaRuleId: ticket.slaRuleId,
            toSlaRuleId: rule.id,
            firstResponseDue: next.firstResponseDue,
            firstHandleDue: next.firstHandleDue,
            resolveDue: next.resolveDue,
            closeDue: next.closeDue,
          } as any,
        },
      })
    })

    logger.info(`[SLA] 工单 ${ticket.ticketNumber} 优先级变为 ${ticket.priority}，改挂规则「${rule.name}」`)
    return true
  } catch (err) {
    logger.error({ err: (err as Error).message, ticketId }, '[SLA] 优先级变更后重算 SLA 失败')
    return false
  }
}
