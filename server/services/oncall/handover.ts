// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { Prisma } from '@prisma/client'
import { prisma } from '../../lib/prisma'
import { logger } from '../../lib/logger'
import { eventBus } from '../../lib/event-bus'
import { writeAuditLog } from '../audit'
import { AiEmptyAnswerError, callAi, createEgressMasker, getActiveAiConfig, requireAnswer } from '../ai'
import { parseGuardFeatures, sanitizeAiOutput } from '../ai-guardrail'
import { isManager } from '../roles'
import { getChatNotifier } from '../soc/registry'
import { stripNul } from '../../lib/nul-bytes'
import { ticketScopeWhereFor } from '../access-scope'
import type { SlaStatus } from '../sla'
import { lastHandoff } from './rotation'
import { SCHEDULE_SELECT, resolveOnCall, toView, type ScheduleRow } from './schedule'

/**
 * 交接班：交接时刻自动生成交接单，定格上一班的工单与在途事项；
 * 交班人写备注提交，接班人确认接班；可按需生成 AI 摘要。
 *
 * 生成挂在 oncall worker 的 tick 上，按 (scheduleId, layerId, shiftEnd) 唯一键幂等 ——
 * 多实例同时生成只有一个写得进。只给一线层生成：交接是「这一班的值班人」之间的事，
 * 二线 / 三线是被呼叫才介入的后备，各层各出一份会把同一批工单列三遍。
 */

/**
 * 交接时刻过去这么久才生成就标「补建」（巡检停过）。只补最近一班，不回填历史：
 * 停机期间连着错过的几班，接班人要的是「现在手上有什么」，不是一叠过期的清单。
 */
export const BACKFILL_AFTER_MS = 15 * 60_000
/** 快照每类最多列多少条（另记总数） */
const LIST_CAP = 50
/** SLA 风险：已违约，或这么久之内到期 */
const SLA_RISK_WINDOW_MS = 2 * 3600_000
const OPEN_SCAN_CAP = 500

const PRIORITY_ORDER: Record<string, number> = { P1: 1, P2: 2, P3: 3, P4: 4 }

export interface SnapshotTicket {
  id: string
  ticketNumber: string
  title: string
  priority: string
  status: string
  assigneeName: string | null
  /** SLA 风险条目：哪个节点、何时到期、是否已违约 */
  slaNode?: string
  slaDue?: string | null
  breached?: boolean
}

export interface HandoverSnapshot {
  generatedAt: string
  scope: { groupName: string | null }
  newTickets: { total: number; items: SnapshotTicket[] }
  openTickets: { total: number; items: SnapshotTicket[] }
  slaRisk: { total: number; items: SnapshotTicket[] }
  pendingApprovals: { total: number; items: Array<{ id: string; title: string; type: string; requestedByName: string; createdAt: string }> }
  activeActions: {
    total: number
    items: Array<{ id: string; ticketId: string; targetLabel: string; status: string; actionKey: string; rollbackAt: string | null }>
  }
  pages: { total: number; acked: number; unacked: number; mttaAvgSeconds: number | null }
}

const NODES: Array<[keyof SlaStatus, string, (s: SlaStatus) => boolean]> = [
  ['firstResponseDue', 'firstResponse', (s) => !!(s.firstResponseAt || s.resolvedAt || s.closedAt)],
  ['firstHandleDue', 'firstHandle', (s) => !!(s.firstHandleAt || s.resolvedAt || s.closedAt)],
  ['resolveDue', 'resolve', (s) => !!(s.resolvedAt || s.closedAt)],
]

/** 一张未结单最紧的 SLA 节点；已违约或窗口内到期才算风险（纯函数） */
export function slaRiskOf(s: SlaStatus | null, now: Date): { node: string; due: string | null; breached: boolean } | null {
  if (!s || s.pausedAt) return null
  if (s.breached) return { node: s.breachedNodes?.[0] ?? 'resolve', due: null, breached: true }
  let best: { node: string; due: string } | null = null
  for (const [key, node, done] of NODES) {
    const due = s[key] as string | null
    if (!due || done(s)) continue
    if (!best || new Date(due).getTime() < new Date(best.due).getTime()) best = { node, due }
  }
  if (!best) return null
  const ms = new Date(best.due).getTime() - now.getTime()
  if (ms < 0) return { node: best.node, due: best.due, breached: true }
  return ms <= SLA_RISK_WINDOW_MS ? { node: best.node, due: best.due, breached: false } : null
}

const TICKET_PICK = {
  id: true,
  ticketNumber: true,
  title: true,
  priority: true,
  status: true,
  createdAt: true,
  slaStatus: true,
  assignee: { select: { name: true } },
} as const

type TicketPick = {
  id: string
  ticketNumber: string
  title: string
  priority: string
  status: string
  createdAt: Date
  slaStatus: unknown
  assignee: { name: string } | null
}

const toItem = (t: TicketPick): SnapshotTicket => ({
  id: t.id,
  ticketNumber: t.ticketNumber,
  title: t.title,
  priority: t.priority,
  status: t.status,
  assigneeName: t.assignee?.name ?? null,
})

const byPriority = (a: TicketPick, b: TicketPick) =>
  (PRIORITY_ORDER[a.priority] ?? 9) - (PRIORITY_ORDER[b.priority] ?? 9) || a.createdAt.getTime() - b.createdAt.getTime()

/** 生成快照。范围 = 值班表的组；全租户表则全租户 */
export async function buildSnapshot(
  tenantId: string,
  groupName: string | null,
  shiftStart: Date,
  shiftEnd: Date,
  now: Date = new Date()
): Promise<HandoverSnapshot> {
  const scope: Prisma.TicketWhereInput = { tenantId, isDeleted: false, ...(groupName ? { assignmentGroup: groupName } : {}) }
  const openWhere: Prisma.TicketWhereInput = { ...scope, status: { notIn: ['RESOLVED', 'CLOSED'] } }

  const [newTotal, newRows, openTotal, openRows] = await Promise.all([
    prisma.ticket.count({ where: { ...scope, createdAt: { gte: shiftStart, lt: shiftEnd } } }),
    prisma.ticket.findMany({
      where: { ...scope, createdAt: { gte: shiftStart, lt: shiftEnd } },
      select: TICKET_PICK,
      orderBy: { createdAt: 'desc' },
      take: LIST_CAP,
    }),
    prisma.ticket.count({ where: openWhere }),
    // 优先级是枚举、库里按声明顺序排（P1 最前）；再取够多一些在内存里算 SLA 风险
    prisma.ticket.findMany({ where: openWhere, select: TICKET_PICK, orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }], take: OPEN_SCAN_CAP }),
  ])
  const open = (openRows as TicketPick[]).sort(byPriority)

  const risk: SnapshotTicket[] = []
  for (const t of open) {
    const r = slaRiskOf(t.slaStatus as SlaStatus | null, now)
    if (r) risk.push({ ...toItem(t), slaNode: r.node, slaDue: r.due, breached: r.breached })
  }
  risk.sort((a, b) => Number(b.breached) - Number(a.breached) || (a.slaDue ?? '').localeCompare(b.slaDue ?? ''))

  // 审批与处置动作：组表只看本组工单上的；全租户表看全租户
  const ticketIds = groupName ? open.map((t) => t.id) : null
  const approvalWhere: Prisma.ApprovalWhereInput = {
    tenantId,
    status: 'PENDING',
    ...(ticketIds ? { resourceType: 'Ticket', resourceId: { in: ticketIds } } : {}),
  }
  const actionWhere: Prisma.ResponseActionWhereInput = {
    tenantId,
    ...(ticketIds ? { ticketId: { in: ticketIds } } : {}),
    OR: [
      { status: { in: ['PENDING_APPROVAL', 'EXECUTING', 'ROLLING_BACK'] } },
      // 已执行、到期会自动回滚的：接班人要知道这些封禁什么时候撤
      { status: 'EXECUTED', rollbackAt: { gt: now }, rolledBackAt: null },
    ],
  }
  const [apprTotal, apprRows, actTotal, actRows, pages] = await Promise.all([
    prisma.approval.count({ where: approvalWhere }),
    prisma.approval.findMany({
      where: approvalWhere,
      select: { id: true, title: true, type: true, requestedByName: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
      take: LIST_CAP,
    }),
    prisma.responseAction.count({ where: actionWhere }),
    prisma.responseAction.findMany({
      where: actionWhere,
      select: { id: true, ticketId: true, targetLabel: true, status: true, actionKey: true, rollbackAt: true },
      orderBy: { createdAt: 'asc' },
      take: LIST_CAP,
    }),
    prisma.onCallPage.findMany({
      where: {
        tenantId,
        createdAt: { gte: shiftStart, lt: shiftEnd },
        ...(ticketIds ? { ticketId: { in: [...ticketIds, ...(newRows as TicketPick[]).map((t) => t.id)] } } : {}),
      },
      select: { status: true, mttaSeconds: true },
    }),
  ])
  const acked = pages.filter((p) => p.status === 'ACKED' && p.mttaSeconds !== null)

  return {
    generatedAt: now.toISOString(),
    scope: { groupName },
    newTickets: { total: newTotal, items: (newRows as TicketPick[]).map(toItem) },
    openTickets: { total: openTotal, items: open.slice(0, LIST_CAP).map(toItem) },
    slaRisk: { total: risk.length, items: risk.slice(0, LIST_CAP) },
    pendingApprovals: {
      total: apprTotal,
      items: apprRows.map((a) => ({ ...a, type: String(a.type), createdAt: a.createdAt.toISOString() })),
    },
    activeActions: {
      total: actTotal,
      items: actRows.map((a) => ({ ...a, status: String(a.status), rollbackAt: a.rollbackAt?.toISOString() ?? null })),
    },
    pages: {
      total: pages.length,
      acked: acked.length,
      unacked: pages.filter((p) => p.status === 'OPEN' || p.status === 'EXHAUSTED').length,
      mttaAvgSeconds: acked.length ? Math.round(acked.reduce((s, p) => s + p.mttaSeconds!, 0) / acked.length) : null,
    },
  }
}

// ========== 生成 ==========

async function userNames(tenantId: string, ids: Array<string | null>): Promise<Map<string, string>> {
  const uniq = [...new Set(ids.filter((x): x is string => !!x))]
  if (!uniq.length) return new Map()
  const rows = await prisma.user.findMany({ where: { tenantId, id: { in: uniq } }, select: { id: true, name: true } })
  return new Map(rows.map((u) => [u.id, u.name]))
}

/**
 * 为一张表在 now 时刻生成「刚结束那一班」的交接单（若到点且还没有）。返回新建的交接单 ID，没建返回 null。
 */
export async function generateHandoverFor(schedule: ScheduleRow, now: Date = new Date()): Promise<string | null> {
  if (!schedule.handoverEnabled || !schedule.isActive) return null
  // 交接时刻按那时生效的版本算，版本切换时刻本身也是一次交接（rotation.ts lastHandoff）
  const h = lastHandoff(toView(schedule), now)
  if (!h) return null
  // 值班表建好之前的交接时刻不算：不然新建一张表会立刻冒出一份空交接单
  if (h.boundary.getTime() < schedule.createdAt.getTime()) return null

  const tenantId = schedule.tenantId
  const layerId = h.layerId
  const exists = await prisma.onCallHandover.findFirst({
    where: { tenantId, scheduleId: schedule.id, layerId, shiftEnd: h.boundary },
    select: { id: true },
  })
  if (exists) return null

  // 交 / 接班人：交接前一刻与那一刻实际在岗的人（含覆盖、同层顺延）
  const who = async (at: Date) =>
    (await resolveOnCall(tenantId, [schedule], at)).get(schedule.id)?.find((l) => l.layerId === layerId)?.user?.id ?? null
  const from = await who(new Date(h.boundary.getTime() - 1))
  const to = await who(h.boundary)
  const names = await userNames(tenantId, [from, to])
  const snapshot = await buildSnapshot(tenantId, schedule.groupName, h.prevStart, h.boundary, now)

  let id: string
  try {
    const row = await prisma.onCallHandover.create({
      data: {
        tenantId,
        scheduleId: schedule.id,
        layerId,
        backfilled: now.getTime() - h.boundary.getTime() > BACKFILL_AFTER_MS,
        shiftStart: h.prevStart,
        shiftEnd: h.boundary,
        fromUserId: from,
        fromUserName: from ? names.get(from) ?? null : null,
        toUserId: to,
        toUserName: to ? names.get(to) ?? null : null,
        snapshot: JSON.parse(JSON.stringify(snapshot)),
      },
      select: { id: true },
    })
    id = row.id
  } catch (err) {
    if ((err as { code?: string })?.code === 'P2002') return null
    throw err
  }

  const fromName = from ? names.get(from) ?? '—' : '—'
  const toName = to ? names.get(to) ?? '—' : '—'
  const summaryLine =
    `新开 ${snapshot.newTickets.total} · 未关闭 ${snapshot.openTickets.total} · SLA 风险 ${snapshot.slaRisk.total}` +
    ` · 待审批 ${snapshot.pendingApprovals.total} · 在途处置 ${snapshot.activeActions.total}`
  await notifyUsers(tenantId, [from, to], `交接班：${schedule.name}`, `${fromName} → ${toName}。${summaryLine}`, id)
  await postToChat(tenantId, `[交接班] ${schedule.name}：${fromName} → ${toName}\n${summaryLine}\n请交班人填写交接备注，接班人确认接班。`)
  emitChanged(tenantId)
  logger.info(`[OnCall] 生成交接单 ${schedule.name} ${h.boundary.toISOString()}`)
  return id
}

/** 巡检：所有开启交接的值班表（跨租户扫，之后按各自 tenantId 走），每张表各自 try/catch */
export async function runDueHandovers(now: Date = new Date()): Promise<{ created: number; failed: number }> {
  const out = { created: 0, failed: 0 }
  const schedules = await prisma.onCallSchedule.findMany({
    where: { isDeleted: false, isActive: true, handoverEnabled: true },
    select: SCHEDULE_SELECT,
  })
  for (const s of schedules) {
    try {
      if (await generateHandoverFor(s, now)) out.created++
    } catch (err) {
      out.failed++
      logger.error({ err: (err as Error).message, scheduleId: s.id }, '[OnCall] 生成交接单失败')
    }
  }
  return out
}

// ========== 备注 / 提交 / 确认 ==========

export interface HandoverActor {
  userId: string
  name: string
  role: string
}

export type HandoverError = 'NOT_FOUND' | 'FORBIDDEN' | 'BAD_STATE' | 'SELF_ACCEPT'

async function loadHandover(tenantId: string, id: string) {
  return prisma.onCallHandover.findFirst({ where: { id, tenantId } })
}

/** 交班人或管理层可以写备注 / 提交；已确认接班的不能再改 */
export async function updateNotes(
  tenantId: string,
  id: string,
  actor: HandoverActor,
  notes: string,
  submit: boolean
): Promise<{ ok: true } | { ok: false; code: HandoverError }> {
  const h = await loadHandover(tenantId, id)
  if (!h) return { ok: false, code: 'NOT_FOUND' }
  if (h.fromUserId !== actor.userId && !isManager(actor.role)) return { ok: false, code: 'FORBIDDEN' }
  if (h.status === 'ACCEPTED') return { ok: false, code: 'BAD_STATE' }
  const now = new Date()
  const res = await prisma.onCallHandover.updateMany({
    where: { id, tenantId, status: { not: 'ACCEPTED' } },
    data: {
      notes,
      ...(submit && h.status === 'OPEN'
        ? { status: 'SUBMITTED' as const, submittedAt: now, submittedById: actor.userId, submittedByName: actor.name }
        : {}),
    },
  })
  if (!res.count) return { ok: false, code: 'BAD_STATE' }
  if (submit && h.status === 'OPEN') {
    writeAuditLog({
      tenantId, userId: actor.userId, userName: actor.name,
      type: 'ONCALL_HANDOVER', action: '提交交接单',
      resourceType: 'OnCallHandover', resourceId: id,
      resourceName: `${h.fromUserName ?? '—'} → ${h.toUserName ?? '—'}`,
    })
    await notifyUsers(tenantId, [h.toUserId], '交接单已提交', `${actor.name} 提交了交接备注，请确认接班`, id)
    await postToChat(tenantId, `[交接班] ${actor.name} 已提交交接备注，等待 ${h.toUserName ?? '接班人'} 确认接班。`)
  }
  emitChanged(tenantId)
  return { ok: true }
}

/**
 * 接班人或管理层确认接班。交班人没提交也能接（人已经下班了），会在记录里看得出来。
 * 管理层代确认不能是交班人本人：交班人自己点「已接班」等于没人接手，交接就失去了意义。
 * 交接双方是同一个人（单人层连班）时按接班人身份放行。
 */
export async function acceptHandover(
  tenantId: string,
  id: string,
  actor: HandoverActor,
  note: string | null
): Promise<{ ok: true } | { ok: false; code: HandoverError }> {
  const h = await loadHandover(tenantId, id)
  if (!h) return { ok: false, code: 'NOT_FOUND' }
  if (h.toUserId !== actor.userId) {
    if (!isManager(actor.role)) return { ok: false, code: 'FORBIDDEN' }
    if (h.fromUserId === actor.userId) return { ok: false, code: 'SELF_ACCEPT' }
  }
  const res = await prisma.onCallHandover.updateMany({
    where: { id, tenantId, status: { not: 'ACCEPTED' } },
    data: { status: 'ACCEPTED', acceptedAt: new Date(), acceptedById: actor.userId, acceptedByName: actor.name, acceptNote: note },
  })
  if (!res.count) return { ok: false, code: 'BAD_STATE' }
  writeAuditLog({
    tenantId, userId: actor.userId, userName: actor.name,
    type: 'ONCALL_HANDOVER', action: '确认接班',
    description: h.status === 'OPEN' ? '交班人未提交备注即确认接班' : undefined,
    resourceType: 'OnCallHandover', resourceId: id,
    resourceName: `${h.fromUserName ?? '—'} → ${h.toUserName ?? '—'}`,
  })
  await notifyUsers(tenantId, [h.fromUserId], '已确认接班', `${actor.name} 已确认接班`, id)
  await postToChat(tenantId, `[交接班] ${actor.name} 已确认接班。`)
  emitChanged(tenantId)
  return { ok: true }
}

// ========== AI 摘要 ==========

/**
 * 给 AI 的只有快照里的编号、标题、优先级、状态与交班备注，不发工单正文。
 * 出站脱敏与配额闸门在 callAi 出口统一做（services/ai.ts）。
 */
export function buildSummaryPrompt(h: { notes: string | null; snapshot: unknown }): string {
  const s = h.snapshot as HandoverSnapshot
  const line = (t: SnapshotTicket) =>
    `- ${t.ticketNumber} [${t.priority}/${t.status}] ${t.title}${t.slaNode ? `（SLA ${t.slaNode}${t.breached ? ' 已违约' : ` 到期 ${t.slaDue}`}）` : ''}`
  const parts = [
    `上一班新开工单 ${s.newTickets?.total ?? 0} 张：`,
    ...(s.newTickets?.items ?? []).slice(0, 20).map(line),
    `仍未关闭 ${s.openTickets?.total ?? 0} 张（按优先级）：`,
    ...(s.openTickets?.items ?? []).slice(0, 20).map(line),
    `SLA 风险 ${s.slaRisk?.total ?? 0} 张：`,
    ...(s.slaRisk?.items ?? []).slice(0, 20).map(line),
    `待审批 ${s.pendingApprovals?.total ?? 0} 项：`,
    ...(s.pendingApprovals?.items ?? []).slice(0, 10).map((a) => `- ${a.title}`),
    `在途处置动作 ${s.activeActions?.total ?? 0} 项：`,
    ...(s.activeActions?.items ?? []).slice(0, 10).map((a) => `- ${a.targetLabel}（${a.status}${a.rollbackAt ? `，${a.rollbackAt} 自动回滚` : ''}）`),
    `本班呼叫 ${s.pages?.total ?? 0} 次，已确认 ${s.pages?.acked ?? 0}，未确认 ${s.pages?.unacked ?? 0}。`,
  ]
  if (h.notes) parts.push(`交班人备注：\n${h.notes.slice(0, 4000)}`)
  return parts.join('\n')
}

const SUMMARY_SYSTEM =
  '你是 SOC 值班交接助手。根据给出的交接清单，用中文写一段不超过 300 字的交接摘要：' +
  '先说最需要接班人立刻跟进的事项（P1/P2、已违约或快到期的 SLA、待审批、在途处置），再概括其余情况。' +
  '只依据清单内容，不要编造，不要给处置建议之外的结论。'

export async function generateAiSummary(
  tenantId: string,
  id: string,
  actor: HandoverActor
): Promise<{ ok: true; summary: string } | { ok: false; code: HandoverError | 'NO_AI' }> {
  const h = await loadHandover(tenantId, id)
  if (!h) return { ok: false, code: 'NOT_FOUND' }
  const config = await getActiveAiConfig(tenantId)
  if (!config) return { ok: false, code: 'NO_AI' }
  const userPrompt = buildSummaryPrompt(h)
  // 同一个脱敏器：AIAudit 存实际发出去的那份
  const masker = await createEgressMasker(tenantId)
  const started = Date.now()
  try {
    // 不传 sendUnmaskedReason：标题与交班备注里常有 IP、主机名、用户名，出口按租户的脱敏模式遮
    const r = requireAnswer(await callAi(config, SUMMARY_SYSTEM, userPrompt, { operation: 'oncall_handover', masker }))
    const guard = parseGuardFeatures(config.features)
    // 给人看的那份用同一个脱敏器把占位符换回原值（只在本租户内展示），再过输出护栏与 NUL 清理；
    // AIAudit 存的是模型回的脱敏原样
    const summary = stripNul(sanitizeAiOutput(masker.unmaskText(r.content), guard).text)
    await prisma.onCallHandover.updateMany({ where: { id, tenantId }, data: { aiSummary: summary, aiSummaryAt: new Date() } })
    await prisma.aIAudit
      .create({
        data: {
          tenantId, userId: actor.userId, operationType: 'oncall_handover',
          provider: config.provider, model: config.modelParams.model,
          prompt: masker.maskText(userPrompt).slice(0, 5000), systemPrompt: SUMMARY_SYSTEM,
          response: stripNul(sanitizeAiOutput(r.content, guard).text).slice(0, 10000), tokensUsed: r.tokensUsed, durationMs: r.durationMs, success: true,
          metadata: { handoverId: id },
        },
      })
      .catch(() => {})
    emitChanged(tenantId)
    return { ok: true, summary }
  } catch (err) {
    await prisma.aIAudit
      .create({
        data: {
          tenantId, userId: actor.userId, operationType: 'oncall_handover',
          provider: config.provider, model: config.modelParams.model,
          prompt: masker.maskText(userPrompt).slice(0, 5000), systemPrompt: SUMMARY_SYSTEM,
          response: '', tokensUsed: err instanceof AiEmptyAnswerError ? err.tokensUsed : undefined, durationMs: Date.now() - started, success: false,
          error: (err as Error).message?.slice(0, 1000), metadata: { handoverId: id },
        },
      })
      .catch(() => {})
    throw err
  }
}

// ========== 按查看人过滤（评审 5） ==========

export interface Viewer {
  userId: string
  role: string
  assignmentGroups?: string[]
}

/** ids 里这个人按记录范围看得到的工单（与列表 / 详情同一个 ticketScopeWhereFor 口径） */
export async function visibleTicketIds(tenantId: string, viewer: Viewer, ids: string[]): Promise<Set<string>> {
  const uniq = [...new Set(ids.filter(Boolean))]
  if (!uniq.length) return new Set()
  const scope = await ticketScopeWhereFor(viewer, tenantId)
  const rows = await prisma.ticket.findMany({
    where: { tenantId, isDeleted: false, id: { in: uniq }, ...scope },
    select: { id: true },
  })
  return new Set(rows.map((r) => r.id))
}

/**
 * 交接单快照按查看人过滤：工单条目只留看得到的；挂在工单上的审批按工单过滤，挂在别的对象上的只给管理层；
 * 处置动作按所属工单过滤。被滤掉的计入 hiddenCount。AI 摘要可能提到全部条目，只在一条都没滤掉时保留。
 * 非管理层的各类 total 也换成过滤后的条数：全组 / 全租户的总数本身就是他看不到的信息。
 * 快照里只有 Approval 的 id，挂在什么对象上要回查一次（量最多 50 条）。
 */
export async function filterSnapshotForViewer(
  tenantId: string,
  viewer: Viewer,
  h: { snapshot: unknown; aiSummary: string | null }
): Promise<{ snapshot: HandoverSnapshot; aiSummary: string | null; hiddenCount: number }> {
  const s = h.snapshot as HandoverSnapshot
  const manager = isManager(viewer.role)
  const approvals = s.pendingApprovals?.items ?? []
  const approvalRows = approvals.length
    ? await prisma.approval.findMany({
        where: { tenantId, id: { in: approvals.map((a) => a.id) } },
        select: { id: true, resourceType: true, resourceId: true },
      })
    : []
  const approvalTarget = new Map(approvalRows.map((a) => [a.id, a]))
  const ticketIds = [
    ...(s.newTickets?.items ?? []),
    ...(s.openTickets?.items ?? []),
    ...(s.slaRisk?.items ?? []),
  ].map((x) => x.id)
  const visible = manager
    ? null
    : await visibleTicketIds(tenantId, viewer, [
        ...ticketIds,
        ...(s.activeActions?.items ?? []).map((a) => a.ticketId),
        ...approvalRows.filter((a) => a.resourceType === 'Ticket').map((a) => a.resourceId),
      ])
  const canSee = (ticketId: string) => !visible || visible.has(ticketId)
  let hidden = 0
  const total = (orig: number | undefined, items: unknown[]) => (manager ? (orig ?? 0) : items.length)
  const keep = <T>(items: T[] | undefined, ok: (x: T) => boolean): T[] =>
    (items ?? []).filter((x) => {
      const v = ok(x)
      if (!v) hidden++
      return v
    })
  const newItems = keep(s.newTickets?.items, (x) => canSee(x.id))
  const openItems = keep(s.openTickets?.items, (x) => canSee(x.id))
  const riskItems = keep(s.slaRisk?.items, (x) => canSee(x.id))
  const apprItems = keep(approvals, (a) => {
    if (manager) return true
    const target = approvalTarget.get(a.id)
    return !!target && target.resourceType === 'Ticket' && canSee(target.resourceId)
  })
  const actItems = keep(s.activeActions?.items, (a) => canSee(a.ticketId))
  const out: HandoverSnapshot = {
    ...s,
    newTickets: { total: total(s.newTickets?.total, newItems), items: newItems },
    openTickets: { total: total(s.openTickets?.total, openItems), items: openItems },
    slaRisk: { total: total(s.slaRisk?.total, riskItems), items: riskItems },
    pendingApprovals: { total: total(s.pendingApprovals?.total, apprItems), items: apprItems },
    activeActions: { total: total(s.activeActions?.total, actItems), items: actItems },
  }
  return { snapshot: out, aiSummary: hidden === 0 ? h.aiSummary : null, hiddenCount: hidden }
}

// ========== 通知 ==========

async function notifyUsers(tenantId: string, userIds: Array<string | null>, title: string, message: string, handoverId: string) {
  const ids = [...new Set(userIds.filter((x): x is string => !!x))]
  if (!ids.length) return
  try {
    await prisma.notification.createMany({
      data: ids.map((userId) => ({
        tenantId,
        userId,
        type: 'REMINDER' as const,
        title: title.slice(0, 200),
        message,
        priority: 'HIGH' as const,
        entityType: 'ONCALL_HANDOVER',
        entityId: handoverId,
        actionUrl: `/oncall/handovers?id=${handoverId}`,
        channels: ['IN_APP'],
      })),
    })
    eventBus.emit(tenantId, { type: 'NOTIFICATION', payload: {} })
  } catch (err) {
    logger.warn({ err: (err as Error).message, handoverId }, '[OnCall] 交接站内信失败')
  }
}

async function postToChat(tenantId: string, text: string) {
  const n = getChatNotifier()
  if (!n.postToChannels) return
  await n.postToChannels(tenantId, { kind: 'process', text }).catch(() => false)
}

function emitChanged(tenantId: string) {
  eventBus.emit(tenantId, { type: 'ONCALL_CHANGED', payload: {} })
}
