// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { businessMinutesBetween, is24x7, isWithinBusinessHours, type BusinessHours, type SlaStatus } from './sla'

/**
 * SLA 升级策略（按时间与严重度逐级升级）的配置定义与纯函数判定。
 *
 * 配置存在 SlaRule.escalations（建库就有的 Json 列）里，和老格式共存：
 *  - 老格式 `{ level, targetGroup, node }`：SLA 违约时 L1→L2→L3 自动升一级用的目标组
 *    （server/services/escalation.ts 的 escalateOnBreach），继续保留；
 *  - 新格式带 `trigger` 字段：本文件定义的「升级级别」，由升级巡检 worker（workers/escalation-policy.worker.ts）执行。
 * why 不另起一列/一张表：配置天然挂在 SLA 规则上（P1 规则配 P1 的升级），老列一直
 * 零消费、默认值就是 []，再起一份只会出现两处配置互相打架。
 *
 * 这里只放纯的部分：Zod 结构校验（configs 路由保存规则时用）+ 语义校验 + 触发判定纯函数。
 * 执行（改派、通知、Telegram、写升级记录）在 services/escalation-runner.ts。
 */

// ========== 枚举 ==========

/**
 * 触发条件：
 *  - UNASSIGNED  未认领：工单没有负责人超过 X 分钟
 *  - NO_RESPONSE 未响应：工单还停在 NEW（SLA 首响未完成）超过 X 分钟
 *  - UNRESOLVED  未解决：工单未进入 RESOLVED/CLOSED 超过 X 分钟
 *  - SLA_PERCENT 某个 SLA 节点的时限用掉了 N%（75 = 剩四分之一，100 = 到期，>100 = 已超期）
 */
export const ESCALATION_TRIGGERS = ['UNASSIGNED', 'NO_RESPONSE', 'UNRESOLVED', 'SLA_PERCENT'] as const
export type EscalationTrigger = (typeof ESCALATION_TRIGGERS)[number]

/**
 * 可按百分比触发的 SLA 节点。没有 close：关闭时限只在 RESOLVED 阶段计时，
 * 而工单一旦解决，升级策略就不再触发（见 isTicketEscalatable），两者语义冲突。
 */
export const ESCALATION_SLA_NODES = ['firstResponse', 'firstHandle', 'resolve'] as const
export type EscalationSlaNode = (typeof ESCALATION_SLA_NODES)[number]

/**
 * 改派目标类型：
 *  - GROUP         改派给某用户组（清空负责人，交给组池认领）
 *  - GROUP_MANAGER 改派给某用户组的组长
 *  - DUTY_MANAGER  值班主管：配了值班主管排班（OnCallSchedule.isDutyManager）取当前值班人；
 *                  否则按个人排班（User.workSchedule）挑当前在岗的 SOC_MANAGER，
 *                  没人在岗回落到任一 SOC_MANAGER，再回落到 OPS_ADMIN
 *  - ON_CALL       当前值班人：scheduleId 指定值班表，不指定按工单负责组选表；
 *                  取一线当前在职的值班人并发起呼叫。取不到按 DUTY_MANAGER 处理，
 *                  升级记录里写明回退原因（ON_CALL_NOT_AVAILABLE）。
 */
export const ESCALATION_TARGET_TYPES = ['GROUP', 'GROUP_MANAGER', 'DUTY_MANAGER', 'ON_CALL'] as const
export type EscalationTargetType = (typeof ESCALATION_TARGET_TYPES)[number]

/** 可被通知的角色。故意不含 CUSTOMER_USER：内部升级绝不发给报单人 */
export const ESCALATION_NOTIFY_ROLES = [
  'L1_ANALYST',
  'L2_ANALYST',
  'L3_EXPERT',
  'SOC_MANAGER',
  'OPS_ADMIN',
] as const

export const MAX_ESCALATION_STEPS = 10

// ========== 结构（Zod） ==========

export const escalationStepSchema = z.object({
  /** 稳定 ID，与 slaRuleId 一起构成幂等键 —— 改名、调顺序都不会让同一级再触发一次 */
  id: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/),
  name: z.string().trim().max(100).optional(),
  trigger: z.enum(ESCALATION_TRIGGERS),
  afterMinutes: z.number().int().min(1).max(525_600).optional(),
  slaNode: z.enum(ESCALATION_SLA_NODES).optional(),
  percent: z.number().int().min(1).max(500).optional(),
  notifyUserIds: z.array(z.string().min(1).max(64)).max(50).default([]),
  notifyGroups: z.array(z.string().min(1).max(100)).max(20).default([]),
  notifyRoles: z.array(z.enum(ESCALATION_NOTIFY_ROLES)).max(ESCALATION_NOTIFY_ROLES.length).default([]),
  reassign: z
    .object({
      type: z.enum(ESCALATION_TARGET_TYPES),
      group: z.string().trim().min(1).max(100).optional(),
      /** ON_CALL：指定值班表；不填按工单负责组选表 */
      scheduleId: z.string().trim().min(1).max(64).optional(),
    })
    .nullable()
    .optional(),
  /** 把优先级提到这一档；已经更高（或相等）就不动 —— 升级只升不降 */
  raisePriorityTo: z.enum(['P1', 'P2', 'P3']).nullable().optional(),
  /** 同时把工单级别推到 L2 / L3；已经更高就不动 */
  toLevel: z.enum(['L2', 'L3']).nullable().optional(),
  /** 在工单的 Telegram 话题里提醒 */
  telegram: z.boolean().default(false),
  /**
   * 这一级的生效时刻（ISO），由保存规则的接口写入：新增的级别取保存时刻，原有 ID 沿用旧值，
   * 客户端传什么都不认。判定时长从 max(起算点, 生效时刻) 起算，
   * why：否则新加一级「未解决超过 60 分钟」，存量几百张老单会在同一分钟一起触发。
   */
  activatedAt: z.string().datetime().optional(),
})

export type EscalationStep = z.infer<typeof escalationStepSchema>

export const escalationStepsSchema = z.array(escalationStepSchema).max(MAX_ESCALATION_STEPS)

/**
 * 语义校验，返回面向客户的中文错误（null = 合法）。文案在 server/lib/messages.ts 有英文。
 * why 不写成 Zod superRefine：Zod 错误统一回成「请求参数验证失败」，生产环境还不带细节，
 * 管理员看不出是哪一级配错了。
 */
export function validateEscalationSteps(steps: EscalationStep[]): string | null {
  const ids = new Set<string>()
  for (const s of steps) {
    if (ids.has(s.id)) return '升级级别的 ID 不能重复'
    ids.add(s.id)
    if (s.trigger === 'SLA_PERCENT') {
      if (!s.slaNode || !s.percent) return '按 SLA 百分比触发的升级级别必须选择 SLA 节点和百分比'
    } else if (!s.afterMinutes) {
      return '按时长触发的升级级别必须填写分钟数'
    }
    if (s.reassign && (s.reassign.type === 'GROUP' || s.reassign.type === 'GROUP_MANAGER') && !s.reassign.group) {
      return '改派到用户组的升级级别必须选择目标组'
    }
    const hasAction =
      s.notifyUserIds.length > 0 ||
      s.notifyGroups.length > 0 ||
      s.notifyRoles.length > 0 ||
      !!s.reassign ||
      !!s.raisePriorityTo ||
      !!s.toLevel ||
      s.telegram
    if (!hasAction) return '每个升级级别至少要配置一个动作'
  }
  return null
}

// ========== 新老格式拆分 ==========

function isObj(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x)
}

/** 新格式（带 trigger）的升级级别。脏数据逐条丢弃，不让一条坏配置拖垮整条规则 */
export function parsePolicySteps(raw: unknown): EscalationStep[] {
  if (!Array.isArray(raw)) return []
  const out: EscalationStep[] = []
  for (const x of raw) {
    if (!isObj(x) || !('trigger' in x)) continue
    const r = escalationStepSchema.safeParse(x)
    if (r.success) out.push(r.data)
  }
  return out
}

/** 老格式条目（不带 trigger），保存规则时原样保留，避免界面保存把违约升级目标组抹掉 */
export function legacyEscalationEntries(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((x): x is Record<string, unknown> => isObj(x) && !('trigger' in x))
}

/**
 * 落库用的 escalations 值：老格式条目在前原样保留，新格式级别在后。
 * 过一遍 JSON 序列化去掉 undefined 键，类型收成 Prisma 的 Json 输入。
 */
export function toEscalationsJson(
  steps: EscalationStep[],
  legacy: Record<string, unknown>[] = []
): Prisma.InputJsonArray {
  return JSON.parse(JSON.stringify([...legacy, ...steps])) as Prisma.InputJsonArray
}

/**
 * 保存规则时给每级盖生效时刻：ID 与触发条件都没变的沿用旧值，其余（新增、改了条件）取 now。
 * why 改了条件也重盖：把「未解决 60 分钟」改成 30 分钟，等于新上线了一级，
 * 不重盖的话 30–60 分钟之间的存量单会在保存后的第一分钟一起触发。
 * 客户端传来的 activatedAt 一律不认。
 */
export function stampActivation(
  steps: EscalationStep[],
  existingRaw: unknown,
  now: Date = new Date()
): EscalationStep[] {
  const sig = (s: EscalationStep) => JSON.stringify([s.trigger, s.afterMinutes ?? null, s.slaNode ?? null, s.percent ?? null])
  const prev = new Map(parsePolicySteps(existingRaw).map((s) => [s.id, s]))
  return steps.map((s) => {
    const old = prev.get(s.id)
    const keep = old?.activatedAt && sig(old) === sig(s)
    return { ...s, activatedAt: keep ? old.activatedAt : now.toISOString() }
  })
}

export function hasPolicySteps(raw: unknown): boolean {
  return parsePolicySteps(raw).length > 0
}

/// ========== 触发判定（纯函数） ==========

export interface EscalationTicketView {
  status: string
  assigneeId: string | null
  createdAt: Date
  slaStatus: SlaStatus | null
  /**
   * 最近一次变成「无负责人」的时刻（最近一次指派 / 取消指派 / 升级改派的时间线时刻）。
   * 缺省按 createdAt。why：UNASSIGNED 量的是「这次没人管有多久」，不是「单子活了多久」——
   * 被取消指派、或上一级改派给组（清空负责人）后，应当从那一刻重新计时。
   */
  unassignedSince?: Date | null
}

/** 规则侧的判定上下文 */
export interface EscalationContext {
  /** 规则的计时口径；null = 按自然分钟 */
  bh: BusinessHours | null
  /** 规则的两组时限（businessHoursConfig / nonBusinessHoursConfig），用来求本轮节点预算 */
  timing?: { business: unknown; nonBusiness: unknown } | null
  /** 级别生效时刻与授权生效时刻里较晚的那个；null = 不限 */
  activeSince?: Date | null
}

/** 已解决 / 已关闭的单不再升级；暂停中（PENDING，等客户）也不升级 —— SLA 都停表了 */
export function isTicketEscalatable(t: EscalationTicketView): boolean {
  if (t.status === 'RESOLVED' || t.status === 'CLOSED') return false
  if (t.slaStatus?.pausedAt) return false
  return true
}

/**
 * 重开轮次。幂等键是 (ticketId, slaRuleId, policyStepId)，策略写入的 policyStepId
 * = 级别 ID + 轮次后缀（第 0 轮不带后缀，与首版数据兼容）。
 * why：重开意味着「问题没解决、重新开始处理」，解决类的升级链应当重新走一遍；
 * 不带轮次的话，第一轮触发过的级别在重开后永远被唯一键挡住。
 */
export function policyStepKey(stepId: string, s: SlaStatus | null | undefined): string {
  const round = s?.reopenCount ?? 0
  return round > 0 ? `${stepId}@r${round}` : stepId
}

const NODE_DUE: Record<EscalationSlaNode, keyof SlaStatus> = {
  firstResponse: 'firstResponseDue',
  firstHandle: 'firstHandleDue',
  resolve: 'resolveDue',
}

const NODE_MINUTES: Record<EscalationSlaNode, string> = {
  firstResponse: 'firstResponseMinutes',
  firstHandle: 'firstHandleMinutes',
  resolve: 'resolveMinutes',
}

function nodeDone(s: SlaStatus, node: EscalationSlaNode): boolean {
  if (node === 'firstResponse') return !!(s.firstResponseAt || s.resolvedAt || s.closedAt)
  if (node === 'firstHandle') return !!(s.firstHandleAt || s.resolvedAt || s.closedAt)
  return !!(s.resolvedAt || s.closedAt)
}

/** 本轮节点的起算点：解决节点在重开后从重开时刻起算（与 updateSlaMilestone 重算 resolveDue 同口径） */
export function nodeRoundStart(s: SlaStatus, node: EscalationSlaNode): Date | null {
  if (node === 'resolve' && s.reopenedAt) return new Date(s.reopenedAt)
  return s.attachedAt ? new Date(s.attachedAt) : null
}

const MINUTE_MS = 60_000
const floorToMinute = (d: Date) => new Date(Math.floor(d.getTime() / MINUTE_MS) * MINUTE_MS)
const ceilToMinute = (d: Date) => new Date(Math.ceil(d.getTime() / MINUTE_MS) * MINUTE_MS)

/*
 * a → b 之间的计时分钟数（可带小数）。分「不大于真实值」与「不小于真实值」两个口径，
 * 调用方按「宁可晚触发、不能提前触发」挑：已过时长用下界，剩余时长用上界。
 *
 * why 不再整分钟取整：剩余时长向下取整会把「还剩 50 分 50 秒」算成 50 分，SLA 百分比
 * 最多提前 59 秒触发；已过时长扣暂停时把暂停向下取整同样会提前（联调 D5）。
 * 7x24 直接按毫秒算，两个口径相等、没有误差。工作时间口径借用 businessMinutesBetween
 * （sla.ts 共用，整分钟精度），把区间端点按口径取整到整分钟后再算，结果整分钟、方向确定，
 * 最多晚一个分钟级的 tick。
 */
function minutesAtMost(a: Date, b: Date, bh: BusinessHours | null): number {
  if (!bh || is24x7(bh)) return Math.max(0, (b.getTime() - a.getTime()) / MINUTE_MS)
  return businessMinutesBetween(ceilToMinute(a), floorToMinute(b), bh)
}

function minutesAtLeast(a: Date, b: Date, bh: BusinessHours | null): number {
  if (!bh || is24x7(bh)) return Math.max(0, (b.getTime() - a.getTime()) / MINUTE_MS)
  return businessMinutesBetween(floorToMinute(a), ceilToMinute(b), bh)
}

const laterOf = (a: Date, b: Date | null | undefined) => (b && b.getTime() > a.getTime() ? b : a)

/**
 * 从 from 起「走了多少分钟」：按 SLA 规则的计时口径（7x24 = 自然分钟，工作时间 = 工作分钟），
 * 再扣掉累计暂停时长。
 * why 跟着规则口径：工作时间规则的 P3 若按自然分钟算，「未解决 8 小时」会在半夜触发、
 * 把值班主管叫起来处理一张明早才计时的单。
 * 暂停只记了累计自然时长（totalPausedMs），不知道落在 from 之前还是之后，这里一律扣掉 ——
 * 误差方向是「晚触发」，不会提前打扰人。
 */
export function elapsedMinutes(
  t: EscalationTicketView,
  bh: BusinessHours | null,
  now: Date,
  from: Date = t.createdAt
): number {
  const raw = minutesAtMost(from, now, bh)
  const paused = (t.slaStatus?.totalPausedMs ?? 0) / MINUTE_MS
  return Math.max(0, raw - paused)
}

/**
 * 本轮节点的时限预算（分钟）。
 * 优先用 slaStatus.budgets —— 那是算截止点那一刻用的时限，和截止点天然对得上；
 * 管理员事后改了规则时限，存量单的截止点不变，预算也不能变（否则百分比提前 / 延后）。
 * 老数据没有 budgets 时才回落到规则当前配置：按起算时刻落在工作 / 非工作时间挑那组，同 buildSlaStatus。
 */
export function nodeBudgetMinutes(
  s: SlaStatus,
  node: EscalationSlaNode,
  ctx: EscalationContext
): number | null {
  const stored = s.budgets?.[node]
  if (typeof stored === 'number' && stored > 0) return stored
  if (!ctx.timing) return null
  const start = nodeRoundStart(s, node)
  if (!start) return null
  const inBusiness = !ctx.bh || isWithinBusinessHours(start, ctx.bh)
  const cfg = (inBusiness ? ctx.timing.business : ctx.timing.nonBusiness) as Record<string, unknown> | null
  const v = cfg?.[NODE_MINUTES[node]]
  return typeof v === 'number' && v > 0 ? v : null
}

/**
 * 某 SLA 节点本轮时限用掉了百分之多少；节点没有截止时间或已完成返回 null。
 *
 * 已用 = 预算 − 剩余，剩余 = 现在到截止点之间的计时分钟。
 * why 用「剩余」而不是「已过 / 总长」：挂起恢复时 updateSlaMilestone 会把截止点按剩余工作分钟顺延，
 * 剩余分钟数在恢复前后不变，已用百分比也就不变；若用「起算点到现在」做分子，挂起那段会被算成已用，
 * 100 分钟时限第 50 分钟挂起 1000 分钟，恢复瞬间就算出 95%，提前触发。
 * 预算缺失（拿不到规则时限）时退化为 (起算点→截止点 − 累计挂起) 做分母，同样不把挂起算进已用。
 * 超期后继续往上涨（150 = 超期了半个时限），以支持「超期 50% 再升一级」。
 */
export function slaPercentUsed(
  s: SlaStatus,
  node: EscalationSlaNode,
  bh: BusinessHours | null,
  now: Date,
  budgetMinutes?: number | null
): number | null {
  if (nodeDone(s, node)) return null
  const dueRaw = s[NODE_DUE[node]] as string | null
  const start = nodeRoundStart(s, node)
  if (!dueRaw || !start) return null
  const due = new Date(dueRaw)
  const pausedMin = (s.totalPausedMs ?? 0) / MINUTE_MS
  // 分母取上界、剩余取上界、超期取下界：每一项的误差都只会让百分比偏小（晚触发），不会提前
  const total = budgetMinutes && budgetMinutes > 0 ? budgetMinutes : minutesAtLeast(start, due, bh) - pausedMin
  // 时限为 0（截止点就在起算点）：到点即 100%
  if (total <= 0) return now.getTime() >= due.getTime() ? 100 : 0
  if (now.getTime() <= due.getTime()) {
    return Math.max(0, ((total - minutesAtLeast(now, due, bh)) / total) * 100)
  }
  return 100 + (minutesAtMost(due, now, bh) / total) * 100
}

/**
 * 这一级现在该不该触发。只看条件本身，不看「是否已触发过」—— 幂等由
 * TicketEscalation 的唯一键在落库时保证（多实例并发也只有一个写得进去）。
 *
 * 各条件的起算点：
 *  - UNASSIGNED  从最近一次变成无负责人起（unassignedSince）；有负责人就不成立；
 *  - NO_RESPONSE 从建单起，只在仍处于 NEW 且没有首次响应（公开回复也算）时成立；
 *  - UNRESOLVED  从本轮起点起（重开过的从重开时刻起）；
 *  - SLA_PERCENT 按本轮节点起点（解决节点重开后从重开时刻）。
 * 再与 ctx.activeSince（级别 / 授权生效时刻）取较晚者：生效之前就已满足条件的存量单，
 * 时长类从生效时刻重新计时；百分比类若生效那一刻已越过阈值，这一级对它不再触发。
 * 解决 / 关闭 / 暂停的单在 isTicketEscalatable 就被挡掉。
 */
export function isStepDue(
  step: EscalationStep,
  t: EscalationTicketView,
  ctx: EscalationContext,
  now: Date
): boolean {
  if (!isTicketEscalatable(t)) return false
  const { bh, activeSince } = ctx
  const after = step.afterMinutes ?? Infinity
  switch (step.trigger) {
    case 'UNASSIGNED': {
      if (t.assigneeId) return false
      const from = laterOf(laterOf(t.createdAt, t.unassignedSince), activeSince)
      return elapsedMinutes(t, bh, now, from) >= after
    }
    case 'NO_RESPONSE':
      // 公开回复也算首响（slaStatus.firstResponseAt，见 sla.ts recordFirstResponse）：回过客户但状态还在 NEW 的不升
      return (
        t.status === 'NEW' &&
        !t.slaStatus?.firstResponseAt &&
        elapsedMinutes(t, bh, now, laterOf(t.createdAt, activeSince)) >= after
      )
    case 'UNRESOLVED': {
      const reopened = t.slaStatus?.reopenedAt ? new Date(t.slaStatus.reopenedAt) : null
      const from = laterOf(laterOf(t.createdAt, reopened), activeSince)
      return elapsedMinutes(t, bh, now, from) >= after
    }
    case 'SLA_PERCENT': {
      const s = t.slaStatus
      if (!s || !step.slaNode || !step.percent) return false
      const budget = nodeBudgetMinutes(s, step.slaNode, ctx)
      const used = slaPercentUsed(s, step.slaNode, bh, now, budget)
      if (used === null || used < step.percent) return false
      const start = nodeRoundStart(s, step.slaNode)
      if (activeSince && start && activeSince.getTime() > start.getTime()) {
        const usedAtActivation = slaPercentUsed(s, step.slaNode, bh, activeSince, budget)
        if (usedAtActivation !== null && usedAtActivation >= step.percent) return false
      }
      return true
    }
  }
}

const PRIORITY_RANK: Record<string, number> = { P1: 1, P2: 2, P3: 3, P4: 4 }

/** 目标优先级比当前更高才提升；返回 null 表示不动 */
export function raisedPriority(current: string, target: string | null | undefined): string | null {
  if (!target) return null
  const cur = PRIORITY_RANK[current] ?? 99
  const tgt = PRIORITY_RANK[target]
  return tgt !== undefined && tgt < cur ? target : null
}
