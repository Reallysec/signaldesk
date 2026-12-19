// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { prisma } from '../../lib/prisma'
import { logger } from '../../lib/logger'
import { isOnDuty } from '../assignment'
import {
  parseVersions,
  versionAt,
  whoIsOnCall,
  type LayerOnCall,
  type OnCallLayer,
  type OverrideView,
  type ScheduleView,
} from './rotation'

/**
 * 值班表的读库层：当前值班人（过滤掉停用 / 离职账号、同层顺延）、值班主管、按组找表。
 * 升级策略的 ON_CALL 目标、呼叫、交接都从这里取人。
 */

/** 内部、在职、可登录的用户 —— 值班人只从这里认（同 services/escalation-runner.ts 的 ACTIVE_STAFF） */
export const ACTIVE_STAFF = {
  status: 'ACTIVE' as const,
  isActive: true,
  isDeleted: false,
  role: { not: 'CUSTOMER_USER' as const },
}

/** 值班主管表的参与者角色：兜底不能落到 L1 / L2 身上 */
export const DUTY_MANAGER_ROLES = ['L3_EXPERT', 'SOC_MANAGER', 'OPS_ADMIN'] as const

export interface ScheduleRow {
  id: string
  tenantId: string
  name: string
  timezone: string
  groupName: string | null
  isDutyManager: boolean
  versions: unknown
  paging: unknown
  handoverEnabled: boolean
  isActive: boolean
  createdAt: Date
}

export const SCHEDULE_SELECT = {
  id: true,
  tenantId: true,
  name: true,
  timezone: true,
  groupName: true,
  isDutyManager: true,
  versions: true,
  paging: true,
  handoverEnabled: true,
  isActive: true,
  createdAt: true,
} as const

export function toView(row: Pick<ScheduleRow, 'versions'>): ScheduleView {
  return { versions: parseVersions(row.versions) }
}

/** 某时刻生效的那一版的层（按 level 升序）；没有生效版本为空 */
export function layersAt(row: Pick<ScheduleRow, 'versions'>, at: Date): OnCallLayer[] {
  return (versionAt(toView(row), at)?.version.layers ?? []).slice().sort((a, b) => a.level - b.level)
}

export async function listActiveSchedules(tenantId: string): Promise<ScheduleRow[]> {
  return prisma.onCallSchedule.findMany({
    where: { tenantId, isDeleted: false, isActive: true },
    select: SCHEDULE_SELECT,
    orderBy: { createdAt: 'asc' },
  })
}

/** [from, to] 内与之重叠的覆盖 */
export async function loadOverrides(
  tenantId: string,
  scheduleIds: string[],
  from: Date,
  to: Date = from
): Promise<Map<string, OverrideView[]>> {
  const out = new Map<string, OverrideView[]>()
  if (!scheduleIds.length) return out
  const rows = await prisma.onCallOverride.findMany({
    where: { tenantId, scheduleId: { in: scheduleIds }, endsAt: { gt: from }, startsAt: { lte: to } },
    select: { id: true, scheduleId: true, layerId: true, userId: true, startsAt: true, endsAt: true, createdAt: true },
  })
  for (const r of rows) {
    const list = out.get(r.scheduleId) ?? []
    list.push(r)
    out.set(r.scheduleId, list)
  }
  return out
}

export interface OnCallUser {
  id: string
  name: string
  email: string
  role: string
}

export interface ResolvedLayer extends LayerOnCall {
  /**
   * 此刻实际找得到的在职值班人：候选序列里第一个在职的（覆盖人停用回落到轮换，值班人停用同层顺延）。
   * 整层都不在职为 null。
   */
  user: OnCallUser | null
  /** user 不是排班上的那个人（顺延来的） */
  fallback: boolean
}

async function activeUsersById(tenantId: string, ids: string[]): Promise<Map<string, OnCallUser>> {
  const uniq = [...new Set(ids)]
  if (!uniq.length) return new Map()
  const rows = await prisma.user.findMany({
    where: { tenantId, id: { in: uniq }, ...ACTIVE_STAFF },
    select: { id: true, name: true, email: true, role: true },
  })
  return new Map(rows.map((u) => [u.id, u]))
}

/** 一张或多张表此刻各层的值班人（带账号可用性与同层顺延） */
export async function resolveOnCall(
  tenantId: string,
  schedules: ScheduleRow[],
  at: Date
): Promise<Map<string, ResolvedLayer[]>> {
  const overrides = await loadOverrides(
    tenantId,
    schedules.map((s) => s.id),
    at
  )
  const raw = new Map<string, LayerOnCall[]>()
  for (const s of schedules) raw.set(s.id, whoIsOnCall(toView(s), overrides.get(s.id) ?? [], at))
  const users = await activeUsersById(tenantId, [...raw.values()].flat().flatMap((l) => l.candidates))
  const out = new Map<string, ResolvedLayer[]>()
  for (const [id, layers] of raw) {
    out.set(
      id,
      layers.map((l) => {
        const pick = l.candidates.find((c) => users.has(c))
        const user = pick ? users.get(pick)! : null
        return { ...l, user, fallback: !!user && user.id !== l.userId }
      })
    )
  }
  return out
}

/** 一张表的某一层（此刻生效版本里按 level 升序的序号）此刻的值班人 */
export async function onCallAtStage(
  tenantId: string,
  schedule: ScheduleRow,
  stage: number,
  at: Date
): Promise<{ layer: OnCallLayer; resolved: ResolvedLayer } | null> {
  const layer = layersAt(schedule, at)[stage]
  if (!layer) return null
  const resolved = (await resolveOnCall(tenantId, [schedule], at)).get(schedule.id)?.find((l) => l.layerId === layer.id)
  return resolved ? { layer, resolved } : null
}

/**
 * 选表：负责组对得上的表优先；没有就用全租户（groupName 为空）的表。值班主管表不参与。
 * why 不两类一起呼：组表就是「这组的事找这组的人」，再把全租户值班也叫起来是噪音。
 */
export function pickSchedulesForGroup<S extends Pick<ScheduleRow, 'groupName' | 'isDutyManager'>>(
  schedules: S[],
  group: string | null | undefined
): S[] {
  const team = schedules.filter((s) => !s.isDutyManager)
  const byGroup = group ? team.filter((s) => s.groupName === group) : []
  if (byGroup.length) return byGroup
  return team.filter((s) => !s.groupName)
}

/**
 * 升级策略 ON_CALL 目标（企业版执行端调用）：指定表（scheduleId）或按工单负责组选表，
 * 逐层找第一个在职的值班人（一线没人找二线）。多张表都对得上时按创建先后。
 * 返回 group：值班表挂的组；全租户表为 null（调用方保持工单原负责组）。
 */
export async function onCallOwnerFor(
  tenantId: string,
  target: { scheduleId?: string | null; group?: string | null },
  at: Date
): Promise<{ id: string; name: string; group: string | null; scheduleId: string } | null> {
  const all = await listActiveSchedules(tenantId)
  const candidates = target.scheduleId
    ? all.filter((s) => s.id === target.scheduleId && !s.isDutyManager)
    : pickSchedulesForGroup(all, target.group)
  for (const s of candidates) {
    const layers = (await resolveOnCall(tenantId, [s], at)).get(s.id) ?? []
    const hit = layers.find((l) => l.user)
    if (hit?.user) return { id: hit.user.id, name: hit.user.name, group: s.groupName, scheduleId: s.id }
  }
  return null
}

/**
 * 当前值班主管：启用中的值班主管表（每租户至多一张，部分唯一索引保证）一线此刻的在职值班人
 * （同层顺延）。没配、没人或读库失败返回 null，调用方回落原逻辑。
 */
export async function currentDutyManager(tenantId: string, at: Date): Promise<{ id: string; name: string } | null> {
  try {
    const s = (await listActiveSchedules(tenantId)).find((x) => x.isDutyManager)
    if (!s) return null
    const hit = await onCallAtStage(tenantId, s, 0, at)
    // 角色兜底再校验一遍：表是管理员配的，账号角色事后可能被降级
    const u = hit?.resolved.user
    return u && (DUTY_MANAGER_ROLES as readonly string[]).includes(u.role) ? { id: u.id, name: u.name } : null
  } catch (err) {
    logger.warn({ err: (err as Error).message, tenantId }, '[OnCall] 读取值班主管排班失败，回落原逻辑')
    return null
  }
}

/**
 * 参与者都必须是本租户在职内部人员（roles 给了就再限角色）；返回不合格的 ID。
 */
export async function invalidParticipants(tenantId: string, ids: string[], roles?: readonly string[]): Promise<string[]> {
  const users = await activeUsersById(tenantId, ids)
  return [...new Set(ids)].filter((id) => {
    const u = users.get(id)
    return !u || (roles ? !roles.includes(u.role) : false)
  })
}

/**
 * 值班主管挑选（纯函数）。主管优先于运维管理员，在岗（个人工作时间）优先于不在岗。
 * why 不在岗也要兜：「不能无人负责」比「半夜叫醒人」更硬 —— 没人在岗时宁可派给不在岗的主管，
 * 他上班第一眼就能看到；不派则这张单在升级后彻底没人管。
 * 升级策略执行端（services/escalation-runner.ts）与呼叫的最后一站共用。
 */
export function pickDutyManager<
  U extends { id: string; name: string; role: string; workSchedule: unknown },
>(candidates: U[], now: Date): { id: string; name: string } | null {
  const order: Array<(u: U) => boolean> = [
    (u) => u.role === 'SOC_MANAGER' && isOnDuty(u.workSchedule, now),
    (u) => u.role === 'OPS_ADMIN' && isOnDuty(u.workSchedule, now),
    (u) => u.role === 'SOC_MANAGER',
    (u) => u.role === 'OPS_ADMIN',
  ]
  for (const pred of order) {
    const hit = candidates.find(pred)
    if (hit) return { id: hit.id, name: hit.name }
  }
  return null
}

/** 没有值班主管排班时的原逻辑：按个人工作时间挑 SOC_MANAGER → OPS_ADMIN */
export async function fallbackDutyManager(tenantId: string, at: Date): Promise<{ id: string; name: string } | null> {
  const candidates = await prisma.user.findMany({
    where: { tenantId, ...ACTIVE_STAFF, role: { in: ['SOC_MANAGER', 'OPS_ADMIN'] } },
    select: { id: true, name: true, role: true, workSchedule: true },
    orderBy: { createdAt: 'asc' },
  })
  return pickDutyManager(candidates, at)
}

/** 值班主管：排班优先，取不到（没配 / 没人 / 读失败）回落原逻辑 */
export async function dutyManagerFor(tenantId: string, at: Date): Promise<{ id: string; name: string } | null> {
  return (await currentDutyManager(tenantId, at)) ?? fallbackDutyManager(tenantId, at)
}
