// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 人员负载聚合（4-1）。
 *
 * 一个人的负载由三类事实拼成，**全部实时派生，不落任何缓存列**：
 *   1. 在手量   ← Ticket 表（countOpenTicketsByAssignee，一次 groupBy）
 *   2. 是否在岗 ← isOnDuty(workSchedule)，与 SLA 时钟 / 派工引擎同一套工作时间口径
 *   3. 结案节奏 ← Ticket.resolvedAt（每日处理量）与 AssignmentHistory（转派次数）
 *
 * why 不为「性能」给 User 加缓存列：0-3 已经用 User.currentWip 演示过后果 ——
 * 只增不减的计数列会静默把所有人判成「已满」，让自动分派停摆且日志指不到根因。
 * 这里全程是聚合读，查询条数是**常数**（5 条，与人数无关），不需要那种优化。
 */

import { serverTimezone } from '../lib/locale'
import { prisma } from '../lib/prisma'
import { countOpenTicketsByAssignee, isOnDuty } from './assignment'
import { zonedWallTimeToUtc } from './sla'
import { getSlaComplianceRates } from './user-metrics'

/**
 * 日粒度分桶用的时区 —— 取实例默认时区（DEFAULT_TIMEZONE，不设时仍是 Asia/Shanghai）。
 *
 * why 不再并列写一个 '+08:00' 常量：偏移只对无夏令时的时区成立。海外部署把
 * DEFAULT_TIMEZONE 设成 America/New_York 之后，写死的偏移会让热力图在切换日
 * 整体错一天。改成用 sla.ts 的 zonedWallTimeToUtc 按日期反推偏移。
 */

/** 负载看板不看客户账号：他们从不承接工单，混进来只会把「空闲」灌满 */
const STAFF_ROLES = ['L1_ANALYST', 'L2_ANALYST', 'L3_EXPERT', 'SOC_MANAGER', 'OPS_ADMIN'] as const

export const DEFAULT_WORKLOAD_DAYS = 14
export const MAX_WORKLOAD_DAYS = 90

// ========== 纯函数层 ==========

export type LoadState = 'OFF_DUTY' | 'IDLE' | 'NORMAL' | 'FULL'
export type OffDutyReason = 'INACTIVE' | 'UNAVAILABLE' | 'OUT_OF_SCHEDULE'

export interface LoadInput {
  currentWip: number
  maxWip: number
  availableForAssignment: boolean
  /** User.status —— ACTIVE 以外（INACTIVE / ON_LEAVE / SUSPENDED）都不该接单 */
  status: string
  onDuty: boolean
}

export interface LoadVerdict {
  state: LoadState
  /** 只有 OFF_DUTY 才有值，让界面能说清「为什么这盏灯是灰的」 */
  reason: OffDutyReason | null
}

/**
 * 折算负载状态。
 *
 * 口径（**先定后写**）：
 * - `maxWip = 0` 表示**不限**，与组级 checkGroupAssignable 完全一致。
 *   User.maxWip 的 schema 默认是 10、PATCH 接口下限是 1，所以现实里 0 只会来自
 *   直接改库；但两处语义必须同一套，否则「组不限、人满载」这种自相矛盾的判定
 *   迟早出现。不限时永远不会是 FULL。
 * - 三种「不接单」原因合并成 OFF_DUTY 一个状态灯 + 一个 reason：看板上灰灯就是灰灯，
 *   分成三种颜色只会让人记不住，原因放 tooltip 里说。
 * - 离岗优先于满载：一个下班的人手上有 20 张单子，运营要看到的是「他不在」，
 *   而不是「他满了」—— 后者会诱导去调 maxWip，其实调了也没用。
 */
export function deriveLoadState(input: LoadInput): LoadVerdict {
  if (input.status !== 'ACTIVE') return { state: 'OFF_DUTY', reason: 'INACTIVE' }
  if (!input.availableForAssignment) return { state: 'OFF_DUTY', reason: 'UNAVAILABLE' }
  if (!input.onDuty) return { state: 'OFF_DUTY', reason: 'OUT_OF_SCHEDULE' }
  if (input.maxWip > 0 && input.currentWip >= input.maxWip) return { state: 'FULL', reason: null }
  if (input.currentWip === 0) return { state: 'IDLE', reason: null }
  return { state: 'NORMAL', reason: null }
}

/** 负载率（%）。maxWip=0 是「不限」，没有分母，返回 null 而不是 0 或 100。 */
export function utilizationPercent(currentWip: number, maxWip: number): number | null {
  if (maxWip <= 0) return null
  return Math.round((currentWip / maxWip) * 1000) / 10
}

function formatDay(d: Date, timeZone: string): string {
  // en-CA 的短日期格式就是 YYYY-MM-DD，省一段手写补零
  return d.toLocaleDateString('en-CA', { timeZone })
}

/** 从今天往回数 days 天的日期串（时区本地日，升序）；空桶也要占位，否则热力图会错列 */
export function dayKeys(now: Date, days: number, timeZone = serverTimezone()): string[] {
  const base = startOfLocalDay(formatDay(now, timeZone), timeZone).getTime()
  const out: string[] = []
  for (let i = days - 1; i >= 0; i--) {
    out.push(formatDay(new Date(base - i * 86_400_000), timeZone))
  }
  return out
}

/** 「时区本地某日 00:00」对应的 UTC 时刻。偏移按该日期求值，跨夏令时也对。 */
function startOfLocalDay(day: string, timeZone: string): Date {
  return zonedWallTimeToUtc(new Date(`${day}T00:00:00`), timeZone)
}

// ========== 聚合层 ==========

export interface WorkloadItem {
  id: string
  name: string
  email: string
  avatar: string | null
  role: string
  status: string
  assignmentGroups: string[]
  availableForAssignment: boolean
  onDuty: boolean
  currentWip: number
  maxWip: number
  utilization: number | null
  loadState: LoadState
  loadReason: OffDutyReason | null
  /** 未处理过工单的人是 null，不是 100（见 user-metrics 的 why） */
  slaComplianceRate: number | null
  totalTicketsHandled: number
  avgResolutionTimeMinutes: number
  /** 窗口内「被转派到他手上」的次数 —— 口径见 countReassignedIn */
  reassignedIn: number
  /** 与 dayKeys 等长且同序，空桶补 0 */
  dailyResolved: number[]
}

export interface WorkloadSummary {
  days: number
  timezone: string
  since: string
  dayKeys: string[]
  totalStaff: number
  totalWip: number
  /** 只累计有上限的人；全员不限时为 0 */
  totalCapacity: number
  byState: Record<LoadState, number>
  items: WorkloadItem[]
}

/**
 * 「转派进来」的次数。
 *
 * **口径（选一个并说清 why）**：统计「这张工单不是第一次分派、而落到了他手上」的次数，
 * 也就是他接手的**二手工单数**，不是他转出去多少张。
 *
 * why 选转入而不是转出：
 * - 这是负载看板，关心的是「他现在扛的活里有多少是从别人手上流转过来的」——
 *   二手工单自带上下文重建成本，是负载的一部分；转出去的单子已经不在他负载里了。
 * - AssignmentHistory 索引了 (tenantId, assignedToId)，转入方向直接走索引；转出方
 *   要靠 manualAssignedBy 或「上一行的 assignedToId」反推，而自动分派时
 *   manualAssignedBy 为空，只能再套一层窗口函数取前一行，口径更绕也更容易算错。
 *
 * why rn > 1：AssignmentHistory 每次分派都写一行，**含首次分派**。所以一张工单的
 * 转派次数 = 行数 − 1；直接 COUNT(*) 会把每张单子的初次分派也算成一次转派。
 *
 * ponytail: 窗口函数在**整个租户**的历史上分区，再由外层按时间窗过滤 —— 否则跨窗口
 * 的工单会把窗口内的第二行误判成首行。代价是一次全租户扫描；行数大到扫不动时，
 * 正解是在写入时给 AssignmentHistory 定死一列「是否首次分派」，而不是把这里改成近似值。
 */
async function countReassignedIn(
  tenantId: string,
  userIds: string[],
  since: Date
): Promise<Map<string, number>> {
  if (userIds.length === 0) return new Map()
  const rows = await prisma.$queryRaw<Array<{ id: string; count: number }>>`
    SELECT t."assignedToId" AS id, COUNT(*)::int AS count
    FROM (
      SELECT "assignedToId", "assignedAt",
             ROW_NUMBER() OVER (PARTITION BY "ticketId" ORDER BY "assignedAt" ASC, "id" ASC) AS rn
      FROM "AssignmentHistory"
      WHERE "tenantId" = ${tenantId}
    ) t
    WHERE t.rn > 1
      AND t."assignedAt" >= ${since}
      AND t."assignedToId" = ANY(${userIds})
    GROUP BY t."assignedToId"
  `
  return new Map(rows.map((r) => [r.id, Number(r.count)]))
}

/**
 * 每人每日结案量。
 *
 * why 用 Ticket.resolvedAt 而不是扫 TicketTimeline：TicketTimeline 没有 tenantId，也没有
 * (action, createdAt) 索引，按 action='STATUS_CHANGED' 反查必须回连 Ticket 做租户隔离
 * 并随时间线全表扫；resolvedAt 走 (tenantId, assigneeId, resolvedAt) 索引。
 * 迁移 20260823000004 已用 updatedAt 回填历史终态工单（近似值，仅此一次）。
 *
 * 时区要两步走：resolvedAt 是 timestamp without time zone（内容是 UTC），先
 * `AT TIME ZONE 'UTC'` 变成带时区值，再 `AT TIME ZONE REPORT_TZ` 落到本地日。
 * 少写第一步的话 Postgres 会把它当本地时间解释，整体错 8 小时 —— 夜班结的单
 * 会记到前一天。
 */
async function countDailyResolved(
  tenantId: string,
  userIds: string[],
  since: Date
): Promise<Map<string, Map<string, number>>> {
  const result = new Map<string, Map<string, number>>()
  if (userIds.length === 0) return result

  const rows = await prisma.$queryRaw<Array<{ id: string; day: string; count: number }>>`
    SELECT "assigneeId" AS id,
           to_char(("resolvedAt" AT TIME ZONE 'UTC' AT TIME ZONE ${serverTimezone()})::date, 'YYYY-MM-DD') AS day,
           COUNT(*)::int AS count
    FROM "Ticket"
    WHERE "tenantId" = ${tenantId}
      AND "isDeleted" = false
      AND "assigneeId" = ANY(${userIds})
      AND "resolvedAt" >= ${since}
    GROUP BY 1, 2
  `
  for (const r of rows) {
    let byDay = result.get(r.id)
    if (!byDay) result.set(r.id, (byDay = new Map()))
    byDay.set(r.day, Number(r.count))
  }
  return result
}

/**
 * 聚合接口的唯一实现。
 *
 * **查询条数与人数无关**（常数 5 条）：用户列表 1 + 在手量 groupBy 1 + SLA 违约 1 +
 * 转派 1 + 每日结案 1。任何时候都不要在 items.map 里发查询 —— 那就是百人规模下的
 * N+1，tests/server/workload.test.ts 用查询计数把这条钉住了。
 */
export async function getWorkload(
  tenantId: string,
  opts: { days?: number; limit?: number; now?: Date } = {}
): Promise<WorkloadSummary> {
  const days = Math.min(MAX_WORKLOAD_DAYS, Math.max(1, opts.days ?? DEFAULT_WORKLOAD_DAYS))
  const now = opts.now ?? new Date()
  const keys = dayKeys(now, days)
  // 下界取「最早那天的 00:00（本地时区）」而不是 now − N×24h：
  // 后者会把最早一天砍成半天，热力图第一格永远偏低。
  const since = startOfLocalDay(keys[0], serverTimezone())

  const users = await prisma.user.findMany({
    where: { tenantId, isDeleted: false, role: { in: STAFF_ROLES as unknown as never } },
    select: {
      id: true,
      name: true,
      email: true,
      avatar: true,
      role: true,
      status: true,
      assignmentGroups: true,
      availableForAssignment: true,
      maxWip: true,
      workSchedule: true,
      totalTicketsHandled: true,
      avgResolutionTimeMinutes: true,
    },
    orderBy: { name: 'asc' },
    take: opts.limit ?? 500,
  })

  const ids = users.map((u) => u.id)
  const [wipByUser, rateByUser, reassignByUser, dailyByUser] = await Promise.all([
    countOpenTicketsByAssignee(tenantId, ids),
    getSlaComplianceRates(tenantId, users),
    countReassignedIn(tenantId, ids, since),
    countDailyResolved(tenantId, ids, since),
  ])

  const byState: Record<LoadState, number> = { OFF_DUTY: 0, IDLE: 0, NORMAL: 0, FULL: 0 }
  let totalWip = 0
  let totalCapacity = 0

  const items: WorkloadItem[] = users.map((u) => {
    const currentWip = wipByUser.get(u.id) ?? 0
    // 排班判定复用 assignment.ts 的 isOnDuty —— SLA 时钟、派工引擎、这块看板必须是
    // 同一个函数，否则会出现「按 SLA 已开始计时、按看板此人却离岗」的错位。
    const onDuty = isOnDuty(u.workSchedule, now)
    const verdict = deriveLoadState({
      currentWip,
      maxWip: u.maxWip,
      availableForAssignment: u.availableForAssignment,
      status: u.status,
      onDuty,
    })
    const byDay = dailyByUser.get(u.id)

    byState[verdict.state] += 1
    totalWip += currentWip
    if (u.maxWip > 0) totalCapacity += u.maxWip

    return {
      id: u.id,
      name: u.name,
      email: u.email,
      avatar: u.avatar,
      role: u.role,
      status: u.status,
      assignmentGroups: u.assignmentGroups,
      availableForAssignment: u.availableForAssignment,
      onDuty,
      currentWip,
      maxWip: u.maxWip,
      utilization: utilizationPercent(currentWip, u.maxWip),
      loadState: verdict.state,
      loadReason: verdict.reason,
      slaComplianceRate: rateByUser.get(u.id) ?? null,
      totalTicketsHandled: u.totalTicketsHandled,
      avgResolutionTimeMinutes: Math.round(u.avgResolutionTimeMinutes),
      reassignedIn: reassignByUser.get(u.id) ?? 0,
      dailyResolved: keys.map((k) => byDay?.get(k) ?? 0),
    }
  })

  return {
    days,
    timezone: serverTimezone(),
    since: since.toISOString(),
    dayKeys: keys,
    totalStaff: items.length,
    totalWip,
    totalCapacity,
    byState,
    items,
  }
}
