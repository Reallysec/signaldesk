// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { tr } from '../../lib/locale'
import { Prisma } from '@prisma/client'
import { prisma } from '../../lib/prisma'
import { logger } from '../../lib/logger'
import { eventBus } from '../../lib/event-bus'
import { notificationQueue, oncallQueue } from '../../lib/queue'
import { getRedisConnection } from '../../lib/redis'
import { filterUsersWhoCanSeeTicket } from '../access-scope'
import { writeAuditLog } from '../audit'
import { getChatNotifier } from '../soc/registry'
import { describeOwnershipChange, loadUserNames, ownershipMetadata, type OwnershipChange } from '../ownership-change'
import type { SmtpConfig } from '../email'
import { triggerNotification, type NotificationJobData } from '../notification'
import { buildTicketFacts, enqueueAutomation } from '../automation-events'
import { parsePaging, DEFAULT_PAGING, type PagingConfig } from './rotation'
import {
  ACTIVE_STAFF,
  SCHEDULE_SELECT,
  dutyManagerFor,
  layersAt,
  listActiveSchedules,
  onCallAtStage,
  pickSchedulesForGroup,
  type ScheduleRow,
} from './schedule'

/**
 * 值班呼叫：建呼叫 → 呼一线 → 超时重呼 → 升层 → 值班主管 → 无人确认。
 *
 * 红线：呼叫是附加能力，这里任何失败都只记日志，不抛到建单 / 升级的主流程里；
 * 呼叫自己造成的「交给了一个不响应的人」由 ensureOwner 在值班主管那一站与无人确认时条件改派兜住。
 *
 * 多实例安全与不漏呼：
 *  - 建呼叫：(tenantId, dedupeKey) 唯一键；同一工单最多一条 OPEN（部分唯一索引），撞上就合并；
 *  - 推进：seq 乐观锁抢步，抢到的实例只入队投递任务（jobId 由 pageId + seq 决定），BullMQ 负责重试与去重；
 *    抢步后没来得及入队的，tick 按 enqueuedSeq < seq 用同一 jobId 补投 —— 至少一次，不会漏；
 *  - 投递：按目标人 60 秒节流，节流期间的呼叫合成一条摘要（防告警风暴把人和群刷爆）。
 */

/** stage 取这个值表示「值班主管」这一站（层序号最多 5，不会撞上） */
export const MANAGER_STAGE = 100
/** 同一个人两次呼叫通知之间的最短间隔；期间的呼叫合并成一条摘要 */
export const NOTIFY_WINDOW_MS = 60_000
/** 抢步后多久还没入队投递就补投 */
const REDELIVER_AFTER_MS = 30_000
/**
 * 到期判断的容差。nextActionAt = 抢步 / 投递时刻 + ackTimeout，比巡检时刻晚几十到几百毫秒；
 * 30 秒一轮的巡检刚好卡在「差几毫秒没到」时会判 NOT_DUE 再等一轮，确认窗口平白多出最多 30 秒。
 * 提前 2 秒算到点：只会让窗口最多短 2 秒，换来不多等一整轮。
 */
export const DUE_GRACE_MS = 2_000
/** history 最多保留的条数（保留第一条 + 最近的） */
const MAX_HISTORY = 50

export type PageSource = 'NEW_TICKET' | 'ESCALATION_POLICY' | 'MANUAL'

export interface PageHistoryEntry {
  at: string
  stage: number
  level: number | null
  attempt: number
  userId: string | null
  userName: string | null
  channels?: { inApp?: boolean; email?: boolean; telegram?: boolean }
  /** NOTIFIED / MANAGER / SKIPPED_NO_ONCALL / SKIPPED_EE（旧版本社区版只呼一线时写入，仅存于历史记录）/ EXHAUSTED / ACKED / HANDLED / RESOLVED / CANCELLED / MERGED / REASSIGNED */
  event: string
  note?: string
}

const TERMINAL_TICKET = new Set(['RESOLVED', 'CLOSED'])
/** 工单进入这些状态 = 有人在处理，呼叫随之结束 */
const HANDLED_TICKET = new Set(['IN_PROGRESS', 'PENDING'])

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string })?.code === 'P2002'
}

function readHistory(raw: unknown): PageHistoryEntry[] {
  return Array.isArray(raw) ? (raw as PageHistoryEntry[]) : []
}

/** 封顶：保留第一条（呼叫怎么开始的）+ 最近的 */
export function capHistory(h: PageHistoryEntry[]): PageHistoryEntry[] {
  return h.length <= MAX_HISTORY ? h : [h[0], ...h.slice(h.length - MAX_HISTORY + 1)]
}

const asJson = (h: PageHistoryEntry[]) => JSON.parse(JSON.stringify(capHistory(h))) as Prisma.InputJsonArray

const PAGE_SELECT = {
  id: true,
  tenantId: true,
  ticketId: true,
  source: true,
  scheduleId: true,
  title: true,
  priority: true,
  status: true,
  stage: true,
  attempt: true,
  seq: true,
  nextActionAt: true,
  targetUserId: true,
  targetUserIds: true,
  enqueuedSeq: true,
  notifiedSeq: true,
  history: true,
  createdAt: true,
} as const

// ========== 建呼叫 ==========

export interface CreatePageInput {
  tenantId: string
  dedupeKey: string
  source: PageSource
  scheduleId: string
  ticketId?: string | null
  title: string
  priority?: string | null
}

export type CreatePageResult = { id: string; created: boolean; merged?: boolean } | null

/** 同单已有 OPEN 呼叫：不新建，原呼叫记一笔合并来源（评审 8） */
async function mergeInto(tenantId: string, ticketId: string, input: CreatePageInput, now: Date): Promise<CreatePageResult> {
  const open = await prisma.onCallPage.findFirst({
    where: { tenantId, ticketId, status: 'OPEN' },
    select: { id: true, seq: true, history: true },
  })
  if (!open) return null
  const history = readHistory(open.history)
  await prisma.onCallPage
    .updateMany({
      where: { id: open.id, tenantId, status: 'OPEN', seq: open.seq },
      data: {
        history: asJson([...history, { at: now.toISOString(), stage: -1, level: null, attempt: 0, userId: null, userName: null, event: 'MERGED', note: input.source }]),
      },
    })
    .catch(() => {})
  return { id: open.id, created: false, merged: true }
}

/**
 * 建一次呼叫并当场推进第一步（只抢步并入队投递，不等 tick）。
 * 重复的 dedupeKey 返回已有的那条；同单已有 OPEN 呼叫则合并。值班表不存在 / 已停用返回 null。
 */
export async function createPage(input: CreatePageInput, now: Date = new Date()): Promise<CreatePageResult> {
  const { tenantId } = input
  const schedule = await prisma.onCallSchedule.findFirst({
    where: { id: input.scheduleId, tenantId, isDeleted: false, isActive: true },
    select: { id: true },
  })
  if (!schedule) return null

  const byKey = await prisma.onCallPage.findFirst({ where: { tenantId, dedupeKey: input.dedupeKey }, select: { id: true } })
  if (byKey) return { id: byKey.id, created: false }
  if (input.ticketId) {
    const merged = await mergeInto(tenantId, input.ticketId, input, now)
    if (merged) return merged
  }

  let id: string
  try {
    const row = await prisma.onCallPage.create({
      data: {
        tenantId,
        dedupeKey: input.dedupeKey,
        source: input.source,
        scheduleId: input.scheduleId,
        ticketId: input.ticketId ?? null,
        title: input.title.slice(0, 300),
        priority: input.priority ?? null,
        nextActionAt: now,
      },
      select: { id: true },
    })
    id = row.id
  } catch (err) {
    if (!isUniqueViolation(err)) throw err
    // 撞的是 dedupeKey 还是「同单一条 OPEN」：先认 dedupeKey，再按合并处理
    const again = await prisma.onCallPage.findFirst({ where: { tenantId, dedupeKey: input.dedupeKey }, select: { id: true } })
    if (again) return { id: again.id, created: false }
    if (input.ticketId) return mergeInto(tenantId, input.ticketId, input, now)
    return null
  }
  await advancePage(id, now).catch((err) =>
    logger.error({ err: (err as Error).message, pageId: id }, '[OnCall] 首次推进失败，等待巡检重试')
  )
  return { id, created: true }
}

/**
 * 新工单入队呼叫（afterTicketCreated 在自动派工之后调用）。只入队，不查排班不发通知：
 * 告警风暴时建单链路上不能多一次排班查询和几路外发。jobId 按工单定死，重放不重复。
 */
export async function enqueueNewTicketPaging(tenantId: string, ticketId: string): Promise<void> {
  await oncallQueue
    .add('new-ticket', { tenantId, ticketId }, { jobId: `new-${ticketId}`, attempts: 3, backoff: { type: 'exponential', delay: 5000 }, removeOnComplete: 200, removeOnFail: 200 })
    .catch((err) => logger.error({ err: (err as Error).message, ticketId }, '[OnCall] 新工单呼叫入队失败'))
}

/** 新工单呼叫（worker 里执行）：按优先级与负责组选表，每张表一条呼叫（同单会合并成一条） */
export async function pageForNewTicket(tenantId: string, ticketId: string): Promise<number> {
  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, tenantId, isDeleted: false },
    select: { id: true, ticketNumber: true, title: true, priority: true, status: true, assignmentGroup: true },
  })
  if (!ticket || TERMINAL_TICKET.has(ticket.status)) return 0
  const schedules = pickSchedulesForGroup(await listActiveSchedules(tenantId), ticket.assignmentGroup).filter((s) => {
    const p = parsePaging(s.paging)
    return p.enabled && (p.priorities as string[]).includes(ticket.priority)
  })
  let n = 0
  for (const s of schedules) {
    const r = await createPage({
      tenantId,
      dedupeKey: `new:${ticket.id}:${s.id}`,
      source: 'NEW_TICKET',
      scheduleId: s.id,
      ticketId: ticket.id,
      title: `${ticket.ticketNumber} ${ticket.title}`,
      priority: ticket.priority,
    })
    if (r?.created) n++
  }
  return n
}

// ========== 推进 ==========

interface Target {
  userId: string
  userName: string
  level: number | null
  layerName: string
}

type Plan =
  | { kind: 'NOTIFY'; stage: number; attempt: number; target: Target; entries: PageHistoryEntry[] }
  | { kind: 'EXHAUST'; stage: number; attempt: number; entries: PageHistoryEntry[] }

/**
 * 算下一步（只读库，不写）：本层没呼满就呼本层，呼满或本层没有在职的人就往下走，层用完到值班主管，
 * 主管也呼过就宣告无人确认。
 */
async function planNext(
  page: { tenantId: string; stage: number; attempt: number },
  schedule: ScheduleRow | null,
  paging: PagingConfig,
  now: Date
): Promise<Plan> {
  const entries: PageHistoryEntry[] = []
  const layers = schedule ? layersAt(schedule, now) : []
  const allowed = layers.length
  let stage = page.stage
  let attempt = page.attempt
  const stamp = now.toISOString()

  for (let guard = 0; guard < 20; guard++) {
    if (stage < allowed && schedule) {
      if (attempt >= 1 + paging.repeats) {
        stage++
        attempt = 0
        continue
      }
      const hit = await onCallAtStage(page.tenantId, schedule, stage, now)
      const user = hit?.resolved.user
      if (!user) {
        entries.push({
          at: stamp,
          stage,
          level: layers[stage]?.level ?? null,
          attempt,
          userId: hit?.resolved.userId ?? null,
          userName: null,
          event: 'SKIPPED_NO_ONCALL',
          note: hit?.resolved.userId ? 'INACTIVE' : 'NOBODY',
        })
        stage++
        attempt = 0
        continue
      }
      return {
        kind: 'NOTIFY',
        stage,
        attempt: attempt + 1,
        target: { userId: user.id, userName: user.name, level: layers[stage].level, layerName: layers[stage].name },
        entries,
      }
    }
    if (stage < MANAGER_STAGE) {
      stage = MANAGER_STAGE
      attempt = 0
      continue
    }
    // 值班主管这一站只呼一次
    if (attempt >= 1) return { kind: 'EXHAUST', stage, attempt, entries }
    const dm = await dutyManagerFor(page.tenantId, now)
    if (!dm) {
      entries.push({ at: stamp, stage, level: null, attempt, userId: null, userName: null, event: 'SKIPPED_NO_ONCALL', note: 'NO_SUPERVISOR' })
      return { kind: 'EXHAUST', stage, attempt, entries }
    }
    return { kind: 'NOTIFY', stage, attempt: 1, target: { userId: dm.id, userName: dm.name, level: null, layerName: '值班主管' }, entries }
  }
  return { kind: 'EXHAUST', stage, attempt, entries }
}

export type AdvanceOutcome = 'NOT_DUE' | 'LOST_RACE' | 'NOTIFIED' | 'EXHAUSTED' | 'RESOLVED' | 'HANDLED'

/**
 * 推进一步。seq 乐观锁：读到的 seq 与库里一致才写得进，写进了才入队投递。
 */
export async function advancePage(pageId: string, now: Date = new Date()): Promise<AdvanceOutcome> {
  const page = await prisma.onCallPage.findFirst({ where: { id: pageId, status: 'OPEN' }, select: PAGE_SELECT })
  if (!page || !page.nextActionAt || page.nextActionAt.getTime() > now.getTime() + DUE_GRACE_MS) return 'NOT_DUE'
  const tenantId = page.tenantId
  const history = readHistory(page.history)
  const stamp = now.toISOString()

  if (page.ticketId) {
    const ended = await endIfTicketSettled(page, now)
    if (ended) return ended
  }

  const schedule = page.scheduleId
    ? await prisma.onCallSchedule.findFirst({
        where: { id: page.scheduleId, tenantId, isDeleted: false, isActive: true },
        select: SCHEDULE_SELECT,
      })
    : null
  const paging = schedule ? parsePaging(schedule.paging) : DEFAULT_PAGING
  const plan = await planNext(page, schedule, paging, now)

  if (plan.kind === 'EXHAUST') {
    const res = await prisma.onCallPage.updateMany({
      where: { id: page.id, tenantId, status: 'OPEN', seq: page.seq },
      data: {
        status: 'EXHAUSTED',
        stage: plan.stage,
        attempt: plan.attempt,
        nextActionAt: null,
        seq: { increment: 1 },
        history: asJson([...history, ...plan.entries, { at: stamp, stage: plan.stage, level: null, attempt: plan.attempt, userId: null, userName: null, event: 'EXHAUSTED' }]),
      },
    })
    if (!res.count) return 'LOST_RACE'
    logger.error({ pageId: page.id, ticketId: page.ticketId }, `[OnCall] 呼叫无人确认：${page.title}`)
    await timeline(page.ticketId, 'ONCALL_EXHAUSTED', tr(`值班呼叫无人确认（${page.title}），请主管跟进`, `No one acknowledged the on-call page (${page.title}). A manager needs to follow up.`), { pageId: page.id })
    // 红线：单子不能停在一个不响应的被呼人名下（评审 2）
    const dm = await dutyManagerFor(tenantId, now).catch(() => null)
    if (dm) await ensureOwner(page, dm, tr('值班呼叫无人确认', 'No one acknowledged the on-call page')).catch(() => {})
    writeAuditLog({
      tenantId,
      userName: '系统',
      type: 'ONCALL_PAGE_EXHAUSTED',
      action: '值班呼叫无人确认',
      severity: 'WARNING',
      description: page.title,
      resourceType: 'OnCallPage',
      resourceId: page.id,
      resourceName: page.title,
    })
    emitChanged(tenantId)
    return 'EXHAUSTED'
  }

  const t = plan.target
  const entry: PageHistoryEntry = {
    at: stamp,
    stage: plan.stage,
    level: t.level,
    attempt: plan.attempt,
    userId: t.userId,
    userName: t.userName,
    event: plan.stage === MANAGER_STAGE ? 'MANAGER' : 'NOTIFIED',
  }
  const nextSeq = page.seq + 1
  const res = await prisma.onCallPage.updateMany({
    where: { id: page.id, tenantId, status: 'OPEN', seq: page.seq },
    data: {
      stage: plan.stage,
      attempt: plan.attempt,
      targetUserId: t.userId,
      targetUserIds: [...new Set([...page.targetUserIds, t.userId])],
      nextActionAt: new Date(now.getTime() + paging.ackTimeoutMinutes * 60_000),
      seq: nextSeq,
      history: asJson([...history, ...plan.entries, entry]),
    },
  })
  if (!res.count) return 'LOST_RACE'

  // 到值班主管这一站：负责人还是没响应的被呼人（或没人）就条件改派给主管
  if (plan.stage === MANAGER_STAGE) {
    await ensureOwner({ ...page, targetUserIds: [...page.targetUserIds, t.userId] }, { id: t.userId, name: t.userName }, tr('一线未确认，交由值班主管', 'Not acknowledged by the first line, handed to the duty manager')).catch(
      (err) => logger.warn({ err: (err as Error).message, pageId }, '[OnCall] 值班主管改派失败')
    )
  }

  const toManager = plan.stage === MANAGER_STAGE
  const label = toManager ? tr('值班主管', 'Duty manager') : t.layerName
  await timeline(
    page.ticketId,
    'ONCALL_PAGED',
    tr(
      `呼叫值班：${label} ${t.userName}（第 ${plan.attempt} 次），${paging.ackTimeoutMinutes} 分钟内未确认将${toManager ? '标记为无人确认' : '重呼或升级'}`,
      `Paged on-call: ${label} ${t.userName} (attempt ${plan.attempt}). If not acknowledged within ${paging.ackTimeoutMinutes} min, it will be ${toManager ? 'marked as unacknowledged' : 'paged again or escalated'}.`
    ),
    { pageId: page.id, stage: plan.stage, attempt: plan.attempt, userId: t.userId }
  )
  await enqueueDelivery(tenantId, page.id, nextSeq)
  emitChanged(tenantId)
  return 'NOTIFIED'
}

/**
 * 工单已结案 / 删除 → RESOLVED；新工单呼叫且工单已在处理中 → ACKED（HANDLED，不计 MTTA）。
 * 返回 null = 工单还要呼。
 */
async function endIfTicketSettled(
  page: { id: string; tenantId: string; ticketId: string | null; source: string; seq: number; stage: number; attempt: number; history: unknown },
  now: Date
): Promise<'RESOLVED' | 'HANDLED' | 'LOST_RACE' | null> {
  if (!page.ticketId) return null
  const t = await prisma.ticket.findFirst({
    where: { id: page.ticketId, tenantId: page.tenantId },
    select: { status: true, isDeleted: true, assigneeId: true, assignee: { select: { name: true } } },
  })
  const resolved = !t || t.isDeleted || TERMINAL_TICKET.has(t.status)
  // 「工单已在处理中 = 有人响应了」只对新工单呼叫成立。升级策略 / 手动呼叫的单本来就多半在处理中
  // （正是「处理中但拖太久」才升级），对它们只认显式确认，否则值班人根本收不到呼叫（评审二轮 M1）
  const handled = !resolved && !!t && page.source === 'NEW_TICKET' && HANDLED_TICKET.has(t.status)
  if (!resolved && !handled) return null
  const history = readHistory(page.history)
  const res = await prisma.onCallPage.updateMany({
    where: { id: page.id, tenantId: page.tenantId, status: 'OPEN', seq: page.seq },
    data: resolved
      ? {
          status: 'RESOLVED',
          nextActionAt: null,
          seq: { increment: 1 },
          history: asJson([...history, { at: now.toISOString(), stage: page.stage, level: null, attempt: page.attempt, userId: null, userName: null, event: 'RESOLVED' }]),
        }
      : {
          status: 'ACKED',
          ackVia: 'HANDLED',
          ackedAt: now,
          ackedById: t!.assigneeId,
          ackedByName: t!.assignee?.name ?? null,
          nextActionAt: null,
          seq: { increment: 1 },
          history: asJson([...history, { at: now.toISOString(), stage: page.stage, level: null, attempt: page.attempt, userId: t!.assigneeId, userName: t!.assignee?.name ?? null, event: 'HANDLED' }]),
        },
  })
  if (!res.count) return 'LOST_RACE'
  emitChanged(page.tenantId)
  return resolved ? 'RESOLVED' : 'HANDLED'
}

/**
 * 红线兜底（评审 2）：负责人为空、或是「被呼过但没确认的人」时，条件改派给 owner。
 * where 带上读到的负责人：期间有人手工改派过就不动（不覆盖人工操作）。
 */
async function ensureOwner(
  page: { id: string; tenantId: string; ticketId: string | null; targetUserIds: string[] },
  owner: { id: string; name: string },
  reason: string,
  actorId: string | null = null
): Promise<boolean> {
  if (!page.ticketId) return false
  const t = await prisma.ticket.findFirst({
    where: { id: page.ticketId, tenantId: page.tenantId, isDeleted: false },
    select: { assigneeId: true, status: true, assignmentGroup: true, ticketNumber: true, title: true, priority: true, createdById: true },
  })
  if (!t || TERMINAL_TICKET.has(t.status) || t.assigneeId === owner.id) return false
  const unresponsive = t.assigneeId === null || page.targetUserIds.includes(t.assigneeId)
  if (!unresponsive) return false
  const res = await prisma.ticket.updateMany({
    where: { id: page.ticketId, tenantId: page.tenantId, isDeleted: false, assigneeId: t.assigneeId, status: { notIn: ['RESOLVED', 'CLOSED'] } },
    data: { assigneeId: owner.id },
  })
  if (!res.count) return false
  // 转派时间线走统一口径（services/ownership-change.ts）：「负责人 A → B」+ 六个字段的 metadata
  const names = await loadUserNames(page.tenantId, [t.assigneeId])
  const change: OwnershipChange = {
    fromAssigneeId: t.assigneeId,
    fromAssigneeName: t.assigneeId ? names.get(t.assigneeId) ?? null : null,
    toAssigneeId: owner.id,
    toAssigneeName: owner.name,
    fromGroup: t.assignmentGroup,
    toGroup: t.assignmentGroup,
  }
  await timeline(page.ticketId, 'ASSIGNED', `${reason}${tr('：', ': ')}${describeOwnershipChange(change)}`, { ...ownershipMetadata(change), via: 'ONCALL', pageId: page.id })
  eventBus.emit(page.tenantId, { type: 'TICKET_ASSIGNED', payload: { ticketId: page.ticketId } })
  // 与人工指派同一条通知链路：新负责人收「工单已分配给您」（确认人自己接手时 actorId 是他，通知链路会排除他本人）
  triggerNotification('TICKET_ASSIGNED', {
    id: page.ticketId,
    tenantId: page.tenantId,
    ticketNumber: t.ticketNumber,
    title: t.title,
    priority: t.priority,
    status: t.status,
    assigneeId: owner.id,
    assigneeName: owner.name,
    createdById: t.createdById,
    actorId: actorId ?? undefined,
  })
  // 自动化规则：与 PATCH 指派同一个触发器（TICKET_UPDATED，见 routes/tickets.ts afterTicketUpdated）
  const full = await prisma.ticket.findFirst({ where: { id: page.ticketId, tenantId: page.tenantId } })
  if (full) {
    enqueueAutomation({
      tenantId: page.tenantId,
      trigger: 'TICKET_UPDATED',
      entityType: 'TICKET',
      entityId: page.ticketId,
      facts: { ...buildTicketFacts(full), createdById: full.createdById },
      depth: 0,
    })
  }
  return true
}

// ========== 投递 ==========

/** 入队这一步的投递任务。jobId 由 pageId + seq 决定：补投、重放都落到同一个任务上（BullMQ jobId 不能含冒号） */
export async function enqueueDelivery(tenantId: string, pageId: string, seq: number): Promise<boolean> {
  try {
    await oncallQueue.add('deliver', { tenantId, pageId, seq }, {
      jobId: `deliver-${pageId}-${seq}`,
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: 200,
      removeOnFail: 200,
    })
    await prisma.onCallPage.updateMany({ where: { id: pageId, tenantId, enqueuedSeq: { lt: seq } }, data: { enqueuedSeq: seq } })
    return true
  } catch (err) {
    // 没入队成功：enqueuedSeq 留在旧值，tick 会补投
    logger.error({ err: (err as Error).message, pageId }, '[OnCall] 投递入队失败，等待补投')
    return false
  }
}

const throttleKey = (tenantId: string, userId: string) => `oncall:notify:${tenantId}:${userId}`

/** 拿这个人的通知节流锁；Redis 不可用时放行（宁可多发，不能不发） */
async function takeThrottle(tenantId: string, userId: string): Promise<boolean> {
  try {
    const ok = await getRedisConnection().set(throttleKey(tenantId, userId), '1', 'PX', NOTIFY_WINDOW_MS, 'NX')
    return ok === 'OK'
  } catch {
    return true
  }
}

/**
 * 投递一步（worker 的 deliver 任务）。过时的（呼叫已确认 / 已推进到下一步 / 已通知过）直接跳过。
 * 这个人一分钟内没被呼过 → 立即单发；否则排一个按分钟桶去重的摘要任务，到点合成一条发。
 */
export async function deliverPage(data: { tenantId: string; pageId: string; seq: number }, now: Date = new Date()): Promise<string> {
  const page = await prisma.onCallPage.findFirst({ where: { id: data.pageId, tenantId: data.tenantId }, select: PAGE_SELECT })
  if (!page || page.status !== 'OPEN' || page.seq !== data.seq || page.notifiedSeq >= data.seq || !page.targetUserId) return 'STALE'
  const userId = page.targetUserId
  if (!(await takeThrottle(page.tenantId, userId))) {
    const bucket = Math.floor(now.getTime() / NOTIFY_WINDOW_MS) + 1
    await oncallQueue.add('digest', { tenantId: page.tenantId, userId }, {
      jobId: `digest-${page.tenantId}-${userId}-${bucket}`,
      delay: Math.max(0, bucket * NOTIFY_WINDOW_MS - now.getTime()),
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: 200,
      removeOnFail: 200,
    })
    return 'DIGEST'
  }
  await sendFor(page.tenantId, userId, [page])
  return 'SENT'
}

/** 摘要任务：把这个人名下还没通知到当前这一步的 OPEN 呼叫合成一条发 */
export async function deliverDigest(data: { tenantId: string; userId: string }): Promise<number> {
  const pages = (
    await prisma.onCallPage.findMany({
      where: { tenantId: data.tenantId, targetUserId: data.userId, status: 'OPEN' },
      select: PAGE_SELECT,
      orderBy: { createdAt: 'asc' },
      take: 200,
    })
  ).filter((p) => p.notifiedSeq < p.seq)
  if (!pages.length) return 0
  // 摘要也占一个节流窗口：紧接着的下一批继续进下一个摘要
  await getRedisConnection()
    .set(throttleKey(data.tenantId, data.userId), '1', 'PX', NOTIFY_WINDOW_MS)
    .catch(() => null)
  await sendFor(data.tenantId, data.userId, pages)
  return pages.length
}

type PageRow = { id: string; tenantId: string; ticketId: string | null; scheduleId: string | null; title: string; priority: string | null; seq: number; attempt: number; stage: number }

/**
 * 发给一个人：一条呼叫单发，多条合成摘要。发完把各条的 notifiedSeq 标到当时的 seq（只标还停在这一步的）。
 * 至少一次：发出后标记失败（库抖）只会让下一次摘要再发一遍，不会漏。
 */
async function sendFor(tenantId: string, userId: string, pages: PageRow[]): Promise<void> {
  const user = await prisma.user.findFirst({ where: { id: userId, tenantId }, select: { id: true, name: true, email: true } })
  if (!user) return
  const schedules = await prisma.onCallSchedule.findMany({
    where: { tenantId, id: { in: [...new Set(pages.map((p) => p.scheduleId).filter((x): x is string => !!x))] } },
    select: { id: true, paging: true },
  })
  const cfg = (p: PageRow) => parsePaging(schedules.find((s) => s.id === p.scheduleId)?.paging)
  // 渠道取各条配置的并集；超时取最短的（文案里提示「几分钟内确认」）
  const channels = { inApp: pages.some((p) => cfg(p).channels.inApp), email: pages.some((p) => cfg(p).channels.email), telegram: pages.some((p) => cfg(p).channels.telegram) }
  const timeout = Math.min(...pages.map((p) => cfg(p).ackTimeoutMinutes))

  const single = pages.length === 1 ? pages[0] : null
  const text = single ? pageText(single, user.name, timeout) : digestText(pages, user.name, timeout)
  const subject = single ? `[值班呼叫] ${single.title}` : `[值班呼叫] ${pages.length} 个呼叫待你确认`
  const out: NonNullable<PageHistoryEntry['channels']> = {}
  if (channels.inApp) out.inApp = await sendInApp(tenantId, user.id, subject, text, single?.id ?? null, pages)
  if (channels.email) out.email = await sendEmail(tenantId, user, subject, text, single?.id ?? null, pages)
  if (channels.telegram) out.telegram = await sendTelegram(tenantId, user.id, text, single)

  // 标记已通知；聚合摘要比抢步晚发（最多一两分钟），把确认窗口从实际发出时刻重新算，不让人少了确认时间
  const sentAt = Date.now()
  for (const p of pages) {
    await prisma.onCallPage
      .updateMany({ where: { id: p.id, tenantId, seq: p.seq, notifiedSeq: { lt: p.seq } }, data: { notifiedSeq: p.seq } })
      .catch(() => {})
    await prisma.onCallPage
      .updateMany({
        where: { id: p.id, tenantId, seq: p.seq, status: 'OPEN', nextActionAt: { lt: new Date(sentAt + cfg(p).ackTimeoutMinutes * 60_000) } },
        data: { nextActionAt: new Date(sentAt + cfg(p).ackTimeoutMinutes * 60_000) },
      })
      .catch(() => {})
  }
  // SSE 只推目标人（sse.ts 按 payload.userId 过滤），payload 不带标题
  eventBus.emit(tenantId, { type: 'ONCALL_PAGE', payload: { userId: user.id, pageId: single?.id ?? null } })
  logger.info({ tenantId, userId, pages: pages.length, channels: out }, '[OnCall] 已投递呼叫')
}

const PRIORITY_LABEL: Record<string, string> = { P1: '[P1]', P2: '[P2]', P3: '[P3]', P4: '[P4]' }

function pageText(page: PageRow, userName: string, timeout: number): string {
  const head = `[值班呼叫] ${page.priority ? `${PRIORITY_LABEL[page.priority] ?? page.priority} ` : ''}${page.title}`
  return `${head}\n呼叫：${userName}${page.attempt > 1 ? `（第 ${page.attempt} 次）` : ''}\n请在 ${timeout} 分钟内确认，超时将重呼或升级。`
}

function digestText(pages: PageRow[], userName: string, timeout: number): string {
  const lines = pages.slice(0, 20).map((p) => `· ${p.priority ? `${PRIORITY_LABEL[p.priority] ?? p.priority} ` : ''}${p.title}`)
  const more = pages.length > 20 ? `\n…另有 ${pages.length - 20} 个` : ''
  return `[值班呼叫] ${userName}，有 ${pages.length} 个呼叫待你确认：\n${lines.join('\n')}${more}\n请在 ${timeout} 分钟内确认（可一次全部确认），超时将重呼或升级。`
}

async function sendInApp(tenantId: string, userId: string, title: string, text: string, pageId: string | null, pages: PageRow[]): Promise<boolean> {
  try {
    await prisma.notification.create({
      data: {
        tenantId,
        userId,
        type: 'SYSTEM_ALERT',
        title: title.slice(0, 200),
        message: text.slice(0, 4000),
        priority: 'URGENT',
        entityType: 'ONCALL_PAGE',
        entityId: pageId,
        actionUrl: pageId ? `/oncall?page=${pageId}` : '/oncall',
        channels: ['IN_APP'],
        metadata: { kind: 'ONCALL_PAGE', pageIds: pages.map((p) => p.id) },
      },
    })
    eventBus.emit(tenantId, { type: 'NOTIFICATION', payload: {} })
    return true
  } catch (err) {
    logger.warn({ err: (err as Error).message, userId }, '[OnCall] 站内呼叫失败')
    return false
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

/**
 * 邮件：租户第一个启用且配置完整的 EMAIL 渠道，入通知队列（有重试）。
 * 不看个人的邮件通知开关：值班呼叫是值班职责，不是订阅。
 */
async function sendEmail(
  tenantId: string,
  user: { id: string; email: string },
  subject: string,
  text: string,
  pageId: string | null,
  pages: PageRow[]
): Promise<boolean> {
  try {
    if (!user.email) return false
    const channels = await prisma.notificationChannel.findMany({
      where: { tenantId, type: 'EMAIL', enabled: true },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, config: true },
    })
    const ch = channels.find((c) => {
      const cfg = c.config as Partial<SmtpConfig> | null
      return !!cfg?.host && !!cfg?.fromAddress
    })
    if (!ch) return false
    const site = process.env.WEBSITE_DOMAIN || 'http://localhost:5173'
    const link = pageId ? `${site}/oncall?page=${pageId}` : `${site}/oncall`
    const job: NotificationJobData = {
      kind: 'email',
      channelId: ch.id,
      channelName: ch.name,
      smtpConfig: ch.config as unknown as SmtpConfig,
      email: {
        to: [user.email],
        subject: subject.slice(0, 200),
        html: `<div style="font-family:sans-serif;font-size:14px;line-height:1.7">${escapeHtml(text).replace(/\n/g, '<br>')}<p><a href="${escapeHtml(link)}">确认呼叫</a></p></div>`,
        text: `${text}\n${link}`,
      },
      tenantId,
      event: 'TICKET_ESCALATED',
      ticketId: pages.length === 1 ? (pages[0].ticketId ?? undefined) : undefined,
    }
    // jobId 由这批呼叫的步号决定：同一批重投不重发
    const key = pages.map((p) => `${p.id}-${p.seq}`).join('_').slice(0, 180)
    await notificationQueue.add('email-oncall-page', job, { jobId: `oncall-${key}` })
    return true
  } catch (err) {
    logger.warn({ err: (err as Error).message, userId: user.id }, '[OnCall] 邮件呼叫入队失败')
    return false
  }
}

/**
 * Telegram：单条且挂在工单上 → 发在工单话题里（没有话题再发值班群），带「确认」；
 * 摘要 → 发值班群，带「全部确认我的呼叫」。按钮回调见 soc/telegram/inbound.ts。
 * 429 由 telegram/api.ts 按 retry_after 退避；聚合后每个群每分钟的消息数 = 当班被呼的人数。
 */
async function sendTelegram(tenantId: string, userId: string, text: string, single: PageRow | null): Promise<boolean> {
  try {
    const ident = await prisma.chatIdentity.findFirst({
      where: { tenantId, channelType: 'TELEGRAM', userId },
      select: { externalName: true },
    })
    const body = ident?.externalName ? `${text}\nTelegram：${ident.externalName}` : text
    const message = single
      ? { kind: 'process' as const, text: body, buttons: [[{ text: '确认', data: `oc:ack:${single.id}` }]] }
      : { kind: 'process' as const, text: body, buttons: [[{ text: '全部确认我的呼叫', data: 'oc:mine' }]] }
    const notifier = getChatNotifier()
    if (single?.ticketId && (await notifier.postToTicketThread(tenantId, single.ticketId, message))) return true
    return notifier.postToChannels ? await notifier.postToChannels(tenantId, message) : false
  } catch (err) {
    logger.warn({ err: (err as Error).message, userId }, '[OnCall] Telegram 呼叫失败')
    return false
  }
}

async function timeline(ticketId: string | null, action: string, description: string, metadata: Record<string, unknown>, by?: { id: string; name: string }) {
  if (!ticketId) return
  await prisma.ticketTimeline
    .create({
      data: {
        ticketId,
        action,
        description,
        performedById: by?.id ?? null,
        performedByName: by?.name ?? tr('系统', 'System'),
        isAutomatic: !by,
        metadata: JSON.parse(JSON.stringify(metadata)),
      },
    })
    .catch((err) => logger.warn({ err: (err as Error).message, ticketId }, '[OnCall] 写工单时间线失败'))
}

/** 刷新各端的值班 / 呼叫视图。payload 不带内容：GROUP 可见范围的连接也能安全下发 */
function emitChanged(tenantId: string) {
  eventBus.emit(tenantId, { type: 'ONCALL_CHANGED', payload: {} })
}

// ========== 确认 ==========

export interface AckActor {
  userId: string
  name: string
}

export type AckResult =
  | { ok: true; pageId: string; mttaSeconds: number; assigned: boolean }
  | { ok: false; code: 'NOT_FOUND' | 'FORBIDDEN' | 'ALREADY_ACKED' | 'CLOSED'; ackedByName?: string | null; ackedAt?: Date | null }

/**
 * 能不能动这次呼叫（确认 / 看详情）：本租户在职内部人员（OPS_ADMIN 可跨租户作业），
 * 且被这次呼叫呼过、或按记录范围看得到这张单（评审 3：被呼的二线不在负责组里也要能确认）。
 */
export async function canActOnPage(
  tenantId: string,
  page: { ticketId: string | null; targetUserIds: string[] },
  userId: string
): Promise<{ id: string; tenantId: string; role: string; assignmentGroups: string[] } | null> {
  const user = await prisma.user.findFirst({
    where: { id: userId, ...ACTIVE_STAFF },
    select: { id: true, tenantId: true, role: true, assignmentGroups: true },
  })
  if (!user || (user.tenantId !== tenantId && user.role !== 'OPS_ADMIN')) return null
  if (page.targetUserIds.includes(userId) || !page.ticketId) return user
  const visible = await filterUsersWhoCanSeeTicket(tenantId, page.ticketId, [user])
  return visible.length ? user : null
}

/**
 * 确认呼叫。同一工单其他还开着的呼叫一并结束（部分唯一索引下本就至多一条，这里是兜旧数据）。
 * 工单没有负责人、或负责人是被呼过却没确认的人 → 条件改派给确认人（不覆盖期间的人工改派）。
 */
export async function ackPage(
  tenantId: string,
  pageId: string,
  actor: AckActor,
  via: 'WEB' | 'TELEGRAM',
  now: Date = new Date()
): Promise<AckResult> {
  const page = await prisma.onCallPage.findFirst({ where: { id: pageId, tenantId }, select: PAGE_SELECT })
  if (!page) return { ok: false, code: 'NOT_FOUND' }
  const user = await canActOnPage(tenantId, page, actor.userId)
  if (!user) return { ok: false, code: 'FORBIDDEN' }

  if (page.status !== 'OPEN') {
    const cur = await prisma.onCallPage.findFirst({ where: { id: page.id, tenantId }, select: { ackedByName: true, ackedAt: true } })
    return { ok: false, code: page.status === 'ACKED' ? 'ALREADY_ACKED' : 'CLOSED', ackedByName: cur?.ackedByName, ackedAt: cur?.ackedAt }
  }

  const mtta = Math.max(0, Math.round((now.getTime() - page.createdAt.getTime()) / 1000))
  const history = readHistory(page.history)
  const res = await prisma.onCallPage.updateMany({
    where: { id: page.id, tenantId, status: 'OPEN' },
    data: {
      status: 'ACKED',
      ackedAt: now,
      ackedById: actor.userId,
      ackedByName: actor.name,
      ackVia: via,
      mttaSeconds: mtta,
      nextActionAt: null,
      seq: { increment: 1 },
      history: asJson([...history, { at: now.toISOString(), stage: page.stage, level: null, attempt: page.attempt, userId: actor.userId, userName: actor.name, event: 'ACKED', note: via }]),
    },
  })
  if (!res.count) {
    const cur = await prisma.onCallPage.findFirst({ where: { id: page.id, tenantId }, select: { status: true, ackedByName: true, ackedAt: true } })
    return { ok: false, code: cur?.status === 'ACKED' ? 'ALREADY_ACKED' : 'CLOSED', ackedByName: cur?.ackedByName, ackedAt: cur?.ackedAt }
  }

  let assigned = false
  if (page.ticketId) {
    await prisma.onCallPage
      .updateMany({
        where: { tenantId, ticketId: page.ticketId, status: 'OPEN', id: { not: page.id } },
        data: { status: 'CANCELLED', nextActionAt: null, seq: { increment: 1 } },
      })
      .catch((err) => logger.warn({ err: (err as Error).message, pageId }, '[OnCall] 结束同工单其他呼叫失败'))
    await timeline(
      page.ticketId,
      'ONCALL_ACKED',
      tr(
        `${actor.name} 确认了值班呼叫（${via === 'TELEGRAM' ? 'Telegram' : '网页'}，用时 ${formatDuration(mtta)}）`,
        `${actor.name} acknowledged the on-call page (${via === 'TELEGRAM' ? 'Telegram' : 'web'}, after ${Math.floor(mtta / 60)} min ${mtta % 60} s)`
      ),
      { pageId: page.id, via, mttaSeconds: mtta },
      { id: actor.userId, name: actor.name }
    )
    // 跨租户作业的平台管理员不做某个客户工单的负责人
    if (user.tenantId === tenantId) {
      const others = page.targetUserIds.filter((id) => id !== actor.userId)
      assigned = await ensureOwner({ ...page, targetUserIds: others }, { id: actor.userId, name: actor.name }, tr('确认值班呼叫', 'On-call page acknowledged'), actor.userId).catch(() => false)
    }
    getChatNotifier()
      .postToTicketThread(tenantId, page.ticketId, { kind: 'process', text: `[值班呼叫] ${actor.name} 已确认 · ${page.title}` })
      .catch(() => false)
  }

  writeAuditLog({
    tenantId,
    userId: actor.userId,
    userName: actor.name,
    type: 'ONCALL_PAGE_ACK',
    action: '确认值班呼叫',
    description: `${page.title}（${via === 'TELEGRAM' ? 'Telegram' : '网页'}，MTTA ${mtta} 秒）`,
    resourceType: 'OnCallPage',
    resourceId: page.id,
    resourceName: page.title,
    metadata: { ackVia: via, mttaSeconds: mtta },
  })
  emitChanged(tenantId)
  return { ok: true, pageId: page.id, mttaSeconds: mtta, assigned }
}

/** 一次确认呼到我的全部 OPEN 呼叫（摘要的「全部确认」） */
export async function ackMyPages(tenantId: string, actor: AckActor, via: 'WEB' | 'TELEGRAM'): Promise<number> {
  const pages = await prisma.onCallPage.findMany({
    where: { tenantId, targetUserId: actor.userId, status: 'OPEN' },
    select: { id: true },
    take: 500,
  })
  let n = 0
  for (const p of pages) {
    const r = await ackPage(tenantId, p.id, actor, via).catch(() => null)
    if (r?.ok) n++
  }
  return n
}

export function formatDuration(sec: number): string {
  if (sec < 60) return `${sec} 秒`
  const m = Math.floor(sec / 60)
  if (m < 60) return `${m} 分 ${sec % 60} 秒`
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`
}

/**
 * Telegram 按钮确认：群里的发送者已在 inbound.ts 映射成本租户（群所属租户）的绑定账号，这里只认 userId；
 * 呼叫按群所属租户查，别的租户的 pageId 一律 NOT_FOUND。返回给按钮的提示文本。
 */
export async function ackPageFromChat(tenantId: string, pageId: string, actor: AckActor): Promise<{ ok: boolean; message: string }> {
  const r = await ackPage(tenantId, pageId, actor, 'TELEGRAM')
  if (r.ok) return { ok: true, message: `已确认（用时 ${formatDuration(r.mttaSeconds)}）` }
  switch (r.code) {
    case 'ALREADY_ACKED':
      return { ok: true, message: `${r.ackedByName ?? '其他人'} 已确认过` }
    case 'CLOSED':
      return { ok: true, message: '这次呼叫已结束' }
    case 'FORBIDDEN':
      return { ok: false, message: '你没有权限确认这次呼叫' }
    default:
      return { ok: false, message: '呼叫不存在' }
  }
}

export async function ackMineFromChat(tenantId: string, actor: AckActor): Promise<{ ok: boolean; message: string }> {
  const n = await ackMyPages(tenantId, actor, 'TELEGRAM')
  return { ok: true, message: n ? `已确认你名下的 ${n} 个呼叫` : '你名下没有待确认的呼叫' }
}

// ========== 巡检 ==========

const TICK_BATCH = 200

/**
 * 一次 tick（跨租户扫，之后每条按自己的 tenantId 走；每条各自 try/catch）：
 *  1. 工单已结案 / 已在处理中的 OPEN 呼叫立即结束，不等确认超时；
 *  2. 补投：抢步后没来得及入队投递的；
 *  3. 推进到点的呼叫。
 */
export async function runDuePages(now: Date = new Date()): Promise<{ checked: number; notified: number; settled: number; redelivered: number; failed: number }> {
  const summary = { checked: 0, notified: 0, settled: 0, redelivered: 0, failed: 0 }

  // 先一次批量查工单状态，只对真要结束的逐条处理（advancePage 到点时自己也会判，这里管的是没到点的）
  const open = await prisma.onCallPage.findMany({
    where: { status: 'OPEN', ticketId: { not: null } },
    select: { id: true, tenantId: true, ticketId: true, source: true, seq: true, stage: true, attempt: true, history: true },
    take: 1000,
  })
  const tickets = open.length
    ? await prisma.ticket.findMany({
        where: { id: { in: [...new Set(open.map((p) => p.ticketId!))] } },
        select: { id: true, tenantId: true, status: true, isDeleted: true },
      })
    : []
  const byId = new Map(tickets.map((t) => [t.id, t]))
  const settling = open.filter((p) => {
    const t = byId.get(p.ticketId!)
    if (!t || t.tenantId !== p.tenantId || t.isDeleted || TERMINAL_TICKET.has(t.status)) return true
    return p.source === 'NEW_TICKET' && HANDLED_TICKET.has(t.status)
  })
  for (const p of settling) {
    try {
      if (await endIfTicketSettled(p, now)) summary.settled++
    } catch (err) {
      summary.failed++
      logger.error({ err: (err as Error).message, pageId: p.id }, '[OnCall] 结束呼叫失败')
    }
  }

  const lagging = await prisma.$queryRaw<Array<{ id: string; tenantId: string; seq: number }>>(Prisma.sql`
    SELECT "id", "tenantId", "seq" FROM "OnCallPage"
    WHERE "status" = 'OPEN' AND "enqueuedSeq" < "seq" AND "updatedAt" < ${new Date(now.getTime() - REDELIVER_AFTER_MS)}
    LIMIT ${TICK_BATCH}`)
  for (const p of lagging) {
    if (await enqueueDelivery(p.tenantId, p.id, p.seq)) summary.redelivered++
  }

  const due = await prisma.onCallPage.findMany({
    where: { status: 'OPEN', nextActionAt: { lte: new Date(now.getTime() + DUE_GRACE_MS) } },
    orderBy: { nextActionAt: 'asc' },
    take: TICK_BATCH,
    select: { id: true },
  })
  for (const p of due) {
    summary.checked++
    try {
      const r = await advancePage(p.id, now)
      if (r === 'NOTIFIED') summary.notified++
    } catch (err) {
      summary.failed++
      logger.error({ err: (err as Error).message, pageId: p.id }, '[OnCall] 推进呼叫失败')
    }
  }
  return summary
}

/** 超期未推进的 OPEN 呼叫数（巡检停摆的信号）：nextActionAt 早于 2 分钟前还是 OPEN。tenantId 不给 = 全实例 */
export async function overduePageCount(now: Date = new Date(), tenantId?: string): Promise<number> {
  return prisma.onCallPage.count({
    where: { ...(tenantId ? { tenantId } : {}), status: 'OPEN', nextActionAt: { lt: new Date(now.getTime() - 2 * 60_000) } },
  })
}

// ========== 统计 ==========

/** MTTA（呼叫到确认）：中位数、平均、按值班表。只算人工确认的（HANDLED 不计） */
export async function pageStats(tenantId: string, since: Date) {
  const rows = await prisma.onCallPage.findMany({
    where: { tenantId, createdAt: { gte: since } },
    select: { status: true, mttaSeconds: true, scheduleId: true },
  })
  const isAck = (r: { status: string; mttaSeconds: number | null }) => r.status === 'ACKED' && r.mttaSeconds !== null
  const acked = rows.filter(isAck).map((r) => r.mttaSeconds!)
  const sorted = [...acked].sort((a, b) => a - b)
  const median = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null
  const avg = acked.length ? Math.round(acked.reduce((a, b) => a + b, 0) / acked.length) : null
  const bySchedule = new Map<string, { total: number; acked: number; sum: number }>()
  for (const r of rows) {
    const k = r.scheduleId ?? ''
    const s = bySchedule.get(k) ?? { total: 0, acked: 0, sum: 0 }
    s.total++
    if (isAck(r)) {
      s.acked++
      s.sum += r.mttaSeconds!
    }
    bySchedule.set(k, s)
  }
  return {
    total: rows.length,
    acked: acked.length,
    open: rows.filter((r) => r.status === 'OPEN').length,
    exhausted: rows.filter((r) => r.status === 'EXHAUSTED').length,
    mttaMedianSeconds: median,
    mttaAvgSeconds: avg,
    bySchedule: [...bySchedule.entries()].map(([scheduleId, s]) => ({
      scheduleId: scheduleId || null,
      total: s.total,
      acked: s.acked,
      mttaAvgSeconds: s.acked ? Math.round(s.sum / s.acked) : null,
    })),
  }
}
