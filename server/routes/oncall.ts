// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 值班排班、呼叫与交接班。
 *
 *   GET    /api/oncall/now                              全租户当前值班 + 超期未推进的呼叫数（看板小部件）
 *   GET    /api/oncall/schedules                        值班表列表（含各层当前值班人）
 *   POST   /api/oncall/schedules                        新建（SOC_MANAGER / OPS_ADMIN）
 *   GET    /api/oncall/schedules/:id
 *   PATCH  /api/oncall/schedules/:id                    修改；改层 / 时区追加新版本，默认下一交接时刻生效
 *   DELETE /api/oncall/schedules/:id                    软删
 *   GET    /api/oncall/schedules/:id/calendar?from&to   日历数据（≤ 31 天）
 *   GET    /api/oncall/schedules/:id/overrides?from&to
 *   POST   /api/oncall/schedules/:id/overrides          管理层任意；分析员只能在自己参与的层里建「自己顶班」
 *   DELETE /api/oncall/overrides/:id                    管理层或创建人
 *   GET    /api/oncall/pages?status=OPEN|ALL&mine=1     标题按查看人的记录范围过滤
 *   GET    /api/oncall/pages/stats?days=30              MTTA
 *   GET    /api/oncall/pages/:id                        被呼过的人 / 看得到工单的人：呼叫详情 + 工单只读摘要
 *   POST   /api/oncall/pages/:id/ack
 *   POST   /api/oncall/pages/ack-mine                   确认呼到我的全部 OPEN 呼叫
 *   GET    /api/oncall/handovers?scheduleId&limit
 *   GET    /api/oncall/handovers/:id                    快照按查看人过滤
 *   PATCH  /api/oncall/handovers/:id                    交接备注（交班人 / 管理层）
 *   POST   /api/oncall/handovers/:id/submit
 *   POST   /api/oncall/handovers/:id/accept             确认接班（接班人 / 管理层）
 *   POST   /api/oncall/handovers/:id/ai-summary
 *
 * 读侧对全部内部角色开放（报单人由 reporter-guard 一律拒绝）；排班与覆盖的改动写审计。
 */
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { prisma } from '../lib/prisma'
import { partialWithoutDefaults } from '../lib/zod-update'
import { auth, requireRoles, type AuthUser } from '../middleware/auth'
import { writeAuditLog } from '../services/audit'
import { isManager } from '../services/roles'
import { AiEmptyAnswerError } from '../services/ai'
import { AiQuotaExceededError } from '../services/ai-guardrail'
import {
  MAX_CALENDAR_DAYS,
  appendVersion,
  buildCalendar,
  calendarLayers,
  isValidTimezone,
  layersSchema,
  nextHandoff,
  pagingSchema,
  parsePaging,
  validateLayers,
  versionAt,
  whoIsOnCall,
  type OnCallLayer,
  type ScheduleVersion,
} from '../services/oncall/rotation'
import {
  DUTY_MANAGER_ROLES,
  SCHEDULE_SELECT,
  invalidParticipants,
  layersAt,
  loadOverrides,
  resolveOnCall,
  toView,
  type ScheduleRow,
} from '../services/oncall/schedule'
import { ackMyPages, ackPage, canActOnPage, overduePageCount, pageStats } from '../services/oncall/paging'
import {
  acceptHandover,
  filterSnapshotForViewer,
  generateAiSummary,
  updateNotes,
  visibleTicketIds,
} from '../services/oncall/handover'
import type { AppEnv } from '../types'

export const oncallRoutes = new Hono<AppEnv>()

const READ_ROLES = ['L1_ANALYST', 'L2_ANALYST', 'L3_EXPERT', 'SOC_MANAGER', 'OPS_ADMIN'] as const
const MANAGE_ROLES = ['SOC_MANAGER', 'OPS_ADMIN'] as const

oncallRoutes.use('*', auth())
oncallRoutes.use('*', requireRoles(...READ_ROLES))

const DAY = 86_400_000

// ========== 校验 ==========

const scheduleSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).nullable().optional(),
  timezone: z.string().trim().min(1).max(64),
  groupName: z.string().trim().min(1).max(100).nullable().optional(),
  isDutyManager: z.boolean().default(false),
  layers: layersSchema.default([]),
  paging: pagingSchema.default(pagingSchema.parse({})),
  handoverEnabled: z.boolean().default(true),
  isActive: z.boolean().default(true),
})
/** 改层 / 时区什么时候生效：默认下一个交接时刻；NOW = 立即（当前这一班可能马上换人） */
const scheduleUpdateSchema = partialWithoutDefaults(scheduleSchema).extend({
  effective: z.enum(['NEXT_HANDOFF', 'NOW']).optional(),
})

async function assertScheduleBody(
  tenantId: string,
  body: { timezone?: string; groupName?: string | null; layers?: OnCallLayer[] },
  isDutyManager: boolean
) {
  if (body.timezone !== undefined && !isValidTimezone(body.timezone)) {
    throw new HTTPException(400, { message: '时区无效' })
  }
  if (body.groupName) {
    const g = await prisma.userGroup.findFirst({ where: { tenantId, name: body.groupName, isDeleted: false }, select: { id: true } })
    if (!g) throw new HTTPException(400, { message: '用户组不存在' })
  }
  if (body.layers) {
    const err = validateLayers(body.layers)
    if (err) throw new HTTPException(400, { message: err })
    const ids = body.layers.flatMap((l) => l.participants)
    if ((await invalidParticipants(tenantId, ids)).length) {
      throw new HTTPException(400, { message: '值班参与者必须是本租户在职的内部人员' })
    }
    // 值班主管表是兜底那一站：不能落到 L1 / L2 身上
    if (isDutyManager && (await invalidParticipants(tenantId, ids, DUTY_MANAGER_ROLES)).length) {
      throw new HTTPException(400, { message: '值班主管表的参与者必须是 L3 专家、SOC 主管或平台管理员' })
    }
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string })?.code === 'P2002'
}

/** 撞上「每租户一张启用中的值班主管表」的部分唯一索引 */
function rethrowDutyManagerConflict(err: unknown): never {
  if (isUniqueViolation(err)) throw new HTTPException(409, { message: '每个租户只能有一张启用中的值班主管表' })
  throw err
}

type ScheduleFull = ScheduleRow & { description: string | null }

async function loadSchedule(tenantId: string, id: string): Promise<ScheduleFull> {
  const s = await prisma.onCallSchedule.findFirst({
    where: { id, tenantId, isDeleted: false },
    select: { ...SCHEDULE_SELECT, description: true },
  })
  if (!s) throw new HTTPException(404, { message: '值班表不存在' })
  return s
}

/** 用户 ID → 名字（列表、日历、当前值班展示用；停用的人也要显示名字，所以不过滤在职） */
async function nameMap(tenantId: string, ids: string[]): Promise<Record<string, string>> {
  const uniq = [...new Set(ids.filter(Boolean))]
  if (!uniq.length) return {}
  const rows = await prisma.user.findMany({ where: { tenantId, id: { in: uniq } }, select: { id: true, name: true } })
  return Object.fromEntries(rows.map((u) => [u.id, u.name]))
}

/**
 * 交接单所属值班表的名字与是否已删。值班表是软删的，前端的表列表不含已删的表，
 * 不从这里带名字的话，表删了之后历史交接单就只剩一个「—」
 */
async function scheduleMeta(tenantId: string, ids: string[]): Promise<Map<string, { name: string; isDeleted: boolean }>> {
  const uniq = [...new Set(ids)]
  if (!uniq.length) return new Map()
  const rows = await prisma.onCallSchedule.findMany({ where: { tenantId, id: { in: uniq } }, select: { id: true, name: true, isDeleted: true } })
  return new Map(rows.map((s) => [s.id, { name: s.name, isDeleted: s.isDeleted }]))
}
const withSchedule = <T extends { scheduleId: string }>(h: T, meta: Map<string, { name: string; isDeleted: boolean }>) => ({
  ...h,
  scheduleName: meta.get(h.scheduleId)?.name ?? null,
  scheduleDeleted: meta.get(h.scheduleId)?.isDeleted ?? true,
})

function parseRange(q: { from?: string; to?: string }, defaultDays: number): { from: Date; to: Date } {
  const from = q.from ? new Date(q.from) : new Date()
  const to = q.to ? new Date(q.to) : new Date(from.getTime() + defaultDays * DAY)
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) {
    throw new HTTPException(400, { message: '时间范围无效' })
  }
  if (to.getTime() - from.getTime() > MAX_CALENDAR_DAYS * DAY) {
    throw new HTTPException(400, { message: '时间范围最多 31 天' })
  }
  return { from, to }
}

/** 列表 / 详情的形状：layers / timezone 是此刻生效的那一版；还有未生效的新版就带上 upcoming */
function scheduleOut(s: ScheduleFull, now: Date = new Date()) {
  const view = toView(s)
  const current = versionAt(view, now)
  const upcoming = view.versions.find((v) => Date.parse(v.effectiveFrom) > now.getTime()) ?? null
  return {
    id: s.id,
    name: s.name,
    description: s.description ?? null,
    timezone: current?.version.timezone ?? s.timezone,
    groupName: s.groupName,
    isDutyManager: s.isDutyManager,
    layers: layersAt(s, now),
    upcoming: upcoming ? { effectiveFrom: upcoming.effectiveFrom, timezone: upcoming.timezone, layers: upcoming.layers } : null,
    paging: parsePaging(s.paging),
    handoverEnabled: s.handoverEnabled,
    isActive: s.isActive,
    createdAt: s.createdAt,
  }
}

async function withCurrent(tenantId: string, rows: ScheduleFull[], at: Date) {
  const current = await resolveOnCall(tenantId, rows.filter((r) => r.isActive), at)
  const names = await nameMap(
    tenantId,
    [...current.values()].flat().flatMap((l) => [l.userId, l.user?.id].filter((x): x is string => !!x))
  )
  return rows.map((s) => ({
    ...scheduleOut(s, at),
    current: (current.get(s.id) ?? []).map((l) => ({
      layerId: l.layerId,
      layerName: l.layerName,
      level: l.level,
      // 实际在岗的人（同层顺延后）；排班上那个人停用时，scheduledUserId 是原排的人
      userId: l.user?.id ?? l.userId,
      userName: l.user?.name ?? (l.userId ? names[l.userId] ?? null : null),
      scheduledUserId: l.userId,
      available: !!l.user,
      fallback: l.fallback,
      source: l.source,
      start: l.start,
      end: l.end,
    })),
  }))
}

// ========== 当前值班 / 值班表 ==========

oncallRoutes.get('/now', async (c) => {
  const tenantId = c.get('tenantId') as string
  const now = new Date()
  const rows = await prisma.onCallSchedule.findMany({
    where: { tenantId, isDeleted: false, isActive: true },
    select: { ...SCHEDULE_SELECT, description: true },
    orderBy: { createdAt: 'asc' },
  })
  return c.json({
    success: true,
    data: {
      at: now,
      // 巡检停摆的信号：到点很久还没推进的呼叫
      overduePages: await overduePageCount(now, tenantId),
      schedules: await withCurrent(tenantId, rows, now),
    },
  })
})

oncallRoutes.get('/schedules', async (c) => {
  const tenantId = c.get('tenantId') as string
  const rows = await prisma.onCallSchedule.findMany({
    where: { tenantId, isDeleted: false },
    select: { ...SCHEDULE_SELECT, description: true },
    orderBy: { createdAt: 'asc' },
  })
  return c.json({ success: true, data: await withCurrent(tenantId, rows, new Date()) })
})

oncallRoutes.get('/schedules/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const s = await loadSchedule(tenantId, c.req.param('id'))
  return c.json({ success: true, data: (await withCurrent(tenantId, [s], new Date()))[0] })
})

oncallRoutes.post('/schedules', requireRoles(...MANAGE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = scheduleSchema.parse(await c.req.json())
  await assertScheduleBody(tenantId, body, body.isDutyManager)
  const now = new Date()
  const version: ScheduleVersion = { effectiveFrom: now.toISOString(), timezone: body.timezone, layers: body.layers }
  const s = await prisma.onCallSchedule
    .create({
      data: {
        tenantId,
        name: body.name,
        description: body.description ?? null,
        timezone: body.timezone,
        groupName: body.groupName ?? null,
        isDutyManager: body.isDutyManager,
        versions: JSON.parse(JSON.stringify([version])),
        paging: body.paging,
        handoverEnabled: body.handoverEnabled,
        isActive: body.isActive,
        createdById: user.userId,
        createdByName: user.name,
      },
      select: { ...SCHEDULE_SELECT, description: true },
    })
    .catch(rethrowDutyManagerConflict)
  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'ONCALL_SCHEDULE_CREATE', action: '新建值班表',
    resourceType: 'OnCallSchedule', resourceId: s.id, resourceName: s.name,
    after: scheduleOut(s),
  })
  return c.json({ success: true, data: scheduleOut(s) }, 201)
})

oncallRoutes.patch('/schedules/:id', requireRoles(...MANAGE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const before = await loadSchedule(tenantId, c.req.param('id') as string)
  const body = scheduleUpdateSchema.parse(await c.req.json())
  const isDutyManager = body.isDutyManager ?? before.isDutyManager
  const now = new Date()
  const view = toView(before)
  const latest = view.versions[view.versions.length - 1]
  // 主管表开关改了但没传层：拿现有的层再校验一遍角色
  await assertScheduleBody(tenantId, { ...body, layers: body.layers ?? (body.isDutyManager ? latest?.layers : undefined) }, isDutyManager)

  // 改层 / 时区：追加一个新版本，不覆盖旧的（评审 7）。默认下一交接时刻生效，没有可等的交接就立即
  let versions = view.versions
  let effectiveFrom: Date | null = null
  if (body.layers !== undefined || body.timezone !== undefined) {
    effectiveFrom = body.effective === 'NOW' ? now : (nextHandoff(view, now) ?? now)
    versions = appendVersion(view.versions, {
      effectiveFrom: effectiveFrom.toISOString(),
      timezone: body.timezone ?? latest?.timezone ?? before.timezone,
      layers: body.layers ?? latest?.layers ?? [],
    })
  }
  const res = await prisma.onCallSchedule
    .updateMany({
      where: { id: before.id, tenantId, isDeleted: false },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.timezone !== undefined ? { timezone: body.timezone } : {}),
        ...(body.groupName !== undefined ? { groupName: body.groupName } : {}),
        ...(body.isDutyManager !== undefined ? { isDutyManager: body.isDutyManager } : {}),
        ...(effectiveFrom ? { versions: JSON.parse(JSON.stringify(versions)) } : {}),
        ...(body.paging !== undefined ? { paging: body.paging } : {}),
        ...(body.handoverEnabled !== undefined ? { handoverEnabled: body.handoverEnabled } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      },
    })
    .catch(rethrowDutyManagerConflict)
  if (!res.count) throw new HTTPException(404, { message: '值班表不存在' })
  const after = await loadSchedule(tenantId, before.id)
  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'ONCALL_SCHEDULE_UPDATE', action: '修改值班表',
    description: effectiveFrom
      ? `排班改动${body.effective === 'NOW' ? '立即生效' : '于下一交接时刻生效'}：${effectiveFrom.toISOString()}`
      : undefined,
    resourceType: 'OnCallSchedule', resourceId: after.id, resourceName: after.name,
    before: { ...scheduleOut(before, now), versions: view.versions },
    after: { ...scheduleOut(after, now), versions },
    metadata: effectiveFrom ? { effective: body.effective ?? 'NEXT_HANDOFF', effectiveFrom: effectiveFrom.toISOString() } : undefined,
  })
  return c.json({ success: true, data: { ...scheduleOut(after), effectiveFrom } })
})

oncallRoutes.delete('/schedules/:id', requireRoles(...MANAGE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const s = await loadSchedule(tenantId, c.req.param('id') as string)
  await prisma.onCallSchedule.updateMany({
    where: { id: s.id, tenantId },
    data: { isDeleted: true, deletedAt: new Date(), isActive: false },
  })
  // 还开着的呼叫会在下一次推进时发现值班表没了、直接落到值班主管（paging.ts），不在这里批量取消
  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'ONCALL_SCHEDULE_DELETE', action: '删除值班表',
    resourceType: 'OnCallSchedule', resourceId: s.id, resourceName: s.name,
    before: scheduleOut(s),
  })
  return c.json({ success: true })
})

oncallRoutes.get('/schedules/:id/calendar', async (c) => {
  const tenantId = c.get('tenantId') as string
  const s = await loadSchedule(tenantId, c.req.param('id'))
  const { from, to } = parseRange(c.req.query(), 14)
  const view = toView(s)
  const overrides = (await loadOverrides(tenantId, [s.id], from, to)).get(s.id) ?? []
  const segments = buildCalendar(view, overrides, from, to)
  const names = await nameMap(tenantId, segments.flatMap((x) => (x.userId ? [x.userId] : [])))
  return c.json({
    success: true,
    data: {
      from,
      to,
      timezone: versionAt(view, from)?.version.timezone ?? s.timezone,
      layers: calendarLayers(view, from, to),
      segments: segments.map((x) => ({ ...x, userName: x.userId ? names[x.userId] ?? null : null })),
    },
  })
})

// ========== 覆盖 ==========

const overrideSchema = z.object({
  layerId: z.string().trim().min(1).max(40),
  userId: z.string().trim().min(1).max(64),
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date(),
  reason: z.string().trim().max(300).nullable().optional(),
})

/** 覆盖时长上限：管理层 31 天（更长的「顶班」该改轮换），分析员 7 天 */
const MAX_OVERRIDE_MS = MAX_CALENDAR_DAYS * DAY
const MAX_SELF_OVERRIDE_MS = 7 * DAY

oncallRoutes.get('/schedules/:id/overrides', async (c) => {
  const tenantId = c.get('tenantId') as string
  const s = await loadSchedule(tenantId, c.req.param('id'))
  const q = c.req.query()
  const from = q.from ? new Date(q.from) : new Date()
  const to = q.to ? new Date(q.to) : new Date(from.getTime() + 60 * DAY)
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new HTTPException(400, { message: '时间范围无效' })
  const rows = await prisma.onCallOverride.findMany({
    where: { tenantId, scheduleId: s.id, endsAt: { gt: from }, startsAt: { lt: to } },
    orderBy: { startsAt: 'asc' },
    take: 500,
  })
  const names = await nameMap(tenantId, rows.map((r) => r.userId))
  return c.json({ success: true, data: rows.map((r) => ({ ...r, userName: names[r.userId] ?? null })) })
})

oncallRoutes.post('/schedules/:id/overrides', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const s = await loadSchedule(tenantId, c.req.param('id') as string)
  const body = overrideSchema.parse(await c.req.json())
  const now = new Date()
  const manager = isManager(user.role)
  if (body.endsAt <= body.startsAt) throw new HTTPException(400, { message: '覆盖的结束时间必须晚于开始时间' })
  if (body.endsAt <= now) throw new HTTPException(400, { message: '不能为已经结束的时段创建覆盖' })
  // 层按覆盖开始那一刻生效的版本找（改了配置、下一班才生效的新层也能提前排顶班）
  const layer = layersAt(s, body.startsAt).find((l) => l.id === body.layerId) ?? layersAt(s, now).find((l) => l.id === body.layerId)
  if (!layer) throw new HTTPException(400, { message: '值班层不存在' })
  if (!manager) {
    // 分析员：只能在自己参与的层里建「我来顶班」，不能替别人排，时长 ≤ 7 天
    if (body.userId !== user.userId) throw new HTTPException(403, { message: '只能为自己创建顶班' })
    if (!layer.participants.includes(user.userId)) throw new HTTPException(403, { message: '只能在自己参与的值班层里顶班' })
    if (body.endsAt.getTime() - body.startsAt.getTime() > MAX_SELF_OVERRIDE_MS) {
      throw new HTTPException(400, { message: '分析员单条顶班最长 7 天' })
    }
  }
  if (body.endsAt.getTime() - body.startsAt.getTime() > MAX_OVERRIDE_MS) {
    throw new HTTPException(400, { message: '单条覆盖最长 31 天' })
  }
  if ((await invalidParticipants(tenantId, [body.userId], s.isDutyManager ? DUTY_MANAGER_ROLES : undefined)).length) {
    throw new HTTPException(400, { message: '值班参与者必须是本租户在职的内部人员' })
  }
  // 被顶掉的人：覆盖开始那一刻排班上原本该谁
  const existing = (await loadOverrides(tenantId, [s.id], body.startsAt)).get(s.id) ?? []
  const displaced = whoIsOnCall(toView(s), existing, body.startsAt).find((l) => l.layerId === layer.id)?.userId ?? null

  const row = await prisma.onCallOverride.create({
    data: {
      tenantId,
      scheduleId: s.id,
      layerId: body.layerId,
      userId: body.userId,
      startsAt: body.startsAt,
      endsAt: body.endsAt,
      reason: body.reason ?? null,
      createdById: user.userId,
      createdByName: user.name,
    },
  })
  const names = await nameMap(tenantId, [body.userId, ...(displaced ? [displaced] : [])])
  if (displaced && displaced !== body.userId) {
    await prisma.notification
      .create({
        data: {
          tenantId,
          userId: displaced,
          type: 'REMINDER',
          title: `值班调整：${s.name}`,
          message: `${names[body.userId] ?? body.userId} 将在 ${body.startsAt.toISOString()} – ${body.endsAt.toISOString()} 顶替你的 ${layer.name} 值班`,
          priority: 'HIGH',
          entityType: 'ONCALL_SCHEDULE',
          entityId: s.id,
          actionUrl: '/oncall',
          channels: ['IN_APP'],
        },
      })
      .catch(() => {})
  }
  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'ONCALL_OVERRIDE_CREATE', action: '新建值班覆盖',
    description: `${s.name} / ${layer.name}：${names[body.userId] ?? body.userId} ${body.startsAt.toISOString()} – ${body.endsAt.toISOString()}`,
    resourceType: 'OnCallOverride', resourceId: row.id, resourceName: s.name,
    after: row,
    metadata: { displacedUserId: displaced },
  })
  return c.json({ success: true, data: { ...row, userName: names[body.userId] ?? null } }, 201)
})

oncallRoutes.delete('/overrides/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const row = await prisma.onCallOverride.findFirst({ where: { id: c.req.param('id'), tenantId } })
  if (!row) throw new HTTPException(404, { message: '覆盖不存在' })
  if (!isManager(user.role) && row.createdById !== user.userId) {
    throw new HTTPException(403, { message: '只能删除自己创建的顶班' })
  }
  await prisma.onCallOverride.deleteMany({ where: { id: row.id, tenantId } })
  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'ONCALL_OVERRIDE_DELETE', action: '删除值班覆盖',
    resourceType: 'OnCallOverride', resourceId: row.id,
    before: row,
  })
  return c.json({ success: true })
})

// ========== 呼叫 ==========

const PAGE_LIST_SELECT = {
  id: true, ticketId: true, scheduleId: true, source: true, title: true, priority: true, status: true,
  stage: true, attempt: true, nextActionAt: true, targetUserId: true, targetUserIds: true, ackedAt: true, ackedByName: true,
  ackVia: true, mttaSeconds: true, history: true, createdAt: true,
} as const

/**
 * 标题等工单内容按查看人过滤（评审 5）：看得到工单、或被这次呼叫呼过的人才看得到标题；
 * 其余只留状态与时间（title 置空，前端显示「不在你的可见范围」）。
 */
async function redactPages<P extends { ticketId: string | null; title: string; targetUserIds: string[] }>(
  tenantId: string,
  user: AuthUser,
  rows: P[]
): Promise<Array<Omit<P, 'title' | 'targetUserIds'> & { title: string | null; visible: boolean; mine: boolean }>> {
  const visible = isManager(user.role)
    ? null
    : await visibleTicketIds(tenantId, user, rows.flatMap((r) => (r.ticketId ? [r.ticketId] : [])))
  return rows.map(({ targetUserIds, title, ...rest }) => {
    const mine = targetUserIds.includes(user.userId)
    const ok = !visible || !rest.ticketId || visible.has(rest.ticketId) || mine
    return { ...rest, title: ok ? title : null, visible: ok, mine }
  })
}

oncallRoutes.get('/pages', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const q = c.req.query()
  const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200)
  const rows = await prisma.onCallPage.findMany({
    where: {
      tenantId,
      ...(q.status === 'ALL' ? {} : { status: 'OPEN' }),
      ...(q.mine === '1' ? { targetUserId: user.userId } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: PAGE_LIST_SELECT,
  })
  const names = await nameMap(tenantId, rows.flatMap((r) => (r.targetUserId ? [r.targetUserId] : [])))
  const out = await redactPages(tenantId, user, rows)
  return c.json({
    success: true,
    data: out.map((r) => ({
      ...r,
      targetUserName: r.targetUserId ? names[r.targetUserId] ?? null : null,
      // 看不到工单的人也看不到逐步历史里的人名之外的细节：历史本身不含工单内容，照常给
    })),
  })
})

oncallRoutes.get('/pages/stats', async (c) => {
  const tenantId = c.get('tenantId') as string
  const days = Math.min(Math.max(Number(c.req.query('days')) || 30, 1), 365)
  return c.json({ success: true, data: { days, ...(await pageStats(tenantId, new Date(Date.now() - days * DAY))) } })
})

/** 呼叫详情 + 工单只读摘要：被呼过的人即使不在工单的记录范围里也看得到（评审 3），其余按记录范围 */
oncallRoutes.get('/pages/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const page = await prisma.onCallPage.findFirst({ where: { id: c.req.param('id'), tenantId }, select: PAGE_LIST_SELECT })
  if (!page) throw new HTTPException(404, { message: '呼叫不存在' })
  if (!(await canActOnPage(tenantId, page, user.userId))) throw new HTTPException(403, { message: '没有权限查看这次呼叫' })
  const ticket = page.ticketId
    ? await prisma.ticket.findFirst({
        where: { id: page.ticketId, tenantId },
        select: {
          id: true, ticketNumber: true, title: true, priority: true, status: true, assignmentGroup: true,
          description: true, createdAt: true, assignee: { select: { name: true } },
        },
      })
    : null
  const names = await nameMap(tenantId, page.targetUserId ? [page.targetUserId] : [])
  const { targetUserIds, ...rest } = page
  return c.json({
    success: true,
    data: {
      ...rest,
      mine: targetUserIds.includes(user.userId),
      targetUserName: page.targetUserId ? names[page.targetUserId] ?? null : null,
      ticket: ticket
        ? {
            id: ticket.id,
            ticketNumber: ticket.ticketNumber,
            title: ticket.title,
            priority: ticket.priority,
            status: ticket.status,
            assignmentGroup: ticket.assignmentGroup,
            assigneeName: ticket.assignee?.name ?? null,
            description: ticket.description.slice(0, 2000),
            createdAt: ticket.createdAt,
          }
        : null,
    },
  })
})

oncallRoutes.post('/pages/ack-mine', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const n = await ackMyPages(tenantId, { userId: user.userId, name: user.name }, 'WEB')
  return c.json({ success: true, data: { acked: n } })
})

oncallRoutes.post('/pages/:id/ack', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const r = await ackPage(tenantId, c.req.param('id'), { userId: user.userId, name: user.name }, 'WEB')
  if (r.ok) return c.json({ success: true, data: r })
  if (r.code === 'NOT_FOUND') throw new HTTPException(404, { message: '呼叫不存在' })
  if (r.code === 'FORBIDDEN') throw new HTTPException(403, { message: '没有权限确认这次呼叫' })
  // 已被别人确认 / 已结束：不是错误，回当前状态让界面刷新
  return c.json({ success: true, data: r })
})

// ========== 交接班 ==========

oncallRoutes.get('/handovers', async (c) => {
  const tenantId = c.get('tenantId') as string
  const q = c.req.query()
  const limit = Math.min(Math.max(Number(q.limit) || 30, 1), 100)
  // 列表不含快照内容（只有人名与时刻），不需要按查看人过滤
  const rows = await prisma.onCallHandover.findMany({
    where: { tenantId, ...(q.scheduleId ? { scheduleId: q.scheduleId } : {}) },
    orderBy: { shiftEnd: 'desc' },
    take: limit,
    select: {
      id: true, scheduleId: true, layerId: true, shiftStart: true, shiftEnd: true, fromUserId: true, fromUserName: true,
      toUserId: true, toUserName: true, status: true, backfilled: true, submittedAt: true, acceptedAt: true,
      acceptedByName: true, createdAt: true,
    },
  })
  const meta = await scheduleMeta(tenantId, rows.map((r) => r.scheduleId))
  return c.json({ success: true, data: rows.map((r) => withSchedule(r, meta)) })
})

/** 交接单详情：快照按查看人的可见范围过滤（评审 5） */
async function handoverForViewer(tenantId: string, user: AuthUser, id: string) {
  const h = await prisma.onCallHandover.findFirst({ where: { id, tenantId } })
  if (!h) throw new HTTPException(404, { message: '交接单不存在' })
  const f = await filterSnapshotForViewer(tenantId, user, h)
  const meta = await scheduleMeta(tenantId, [h.scheduleId])
  return withSchedule({ ...h, snapshot: f.snapshot, aiSummary: f.aiSummary, hiddenCount: f.hiddenCount }, meta)
}

oncallRoutes.get('/handovers/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  return c.json({ success: true, data: await handoverForViewer(tenantId, user, c.req.param('id')) })
})

const notesSchema = z.object({ notes: z.string().max(10_000) })
const acceptSchema = z.object({ note: z.string().trim().max(1000).nullable().optional() })

function handoverError(code: string): never {
  if (code === 'NOT_FOUND') throw new HTTPException(404, { message: '交接单不存在' })
  if (code === 'FORBIDDEN') throw new HTTPException(403, { message: '只有交接双方或管理层可以操作交接单' })
  if (code === 'SELF_ACCEPT') throw new HTTPException(403, { message: '交班人不能自己确认接班' })
  throw new HTTPException(409, { message: '交接单已确认接班，不能再修改' })
}

oncallRoutes.patch('/handovers/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const { notes } = notesSchema.parse(await c.req.json())
  const r = await updateNotes(tenantId, c.req.param('id'), user, notes, false)
  if (!r.ok) handoverError(r.code)
  return c.json({ success: true, data: await handoverForViewer(tenantId, user, c.req.param('id')) })
})

oncallRoutes.post('/handovers/:id/submit', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const raw = await c.req.json().catch(() => ({}))
  const current = await prisma.onCallHandover.findFirst({ where: { id: c.req.param('id'), tenantId }, select: { id: true, notes: true } })
  if (!current) throw new HTTPException(404, { message: '交接单不存在' })
  const { notes } = notesSchema.parse({ notes: (raw as { notes?: unknown }).notes ?? current.notes ?? '' })
  const r = await updateNotes(tenantId, current.id, user, notes, true)
  if (!r.ok) handoverError(r.code)
  return c.json({ success: true, data: await handoverForViewer(tenantId, user, current.id) })
})

oncallRoutes.post('/handovers/:id/accept', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const { note } = acceptSchema.parse(await c.req.json().catch(() => ({})))
  const r = await acceptHandover(tenantId, c.req.param('id'), user, note ?? null)
  if (!r.ok) handoverError(r.code)
  return c.json({ success: true, data: await handoverForViewer(tenantId, user, c.req.param('id')) })
})

oncallRoutes.post('/handovers/:id/ai-summary', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  // 摘要会提到快照里的全部条目：只给看得到全部条目的人生成（否则等于把滤掉的内容换个说法给他看）
  const view = await handoverForViewer(tenantId, user, c.req.param('id'))
  if (view.hiddenCount > 0) throw new HTTPException(403, { message: '交接单里有你无权查看的工单，不能生成 AI 摘要' })
  try {
    const r = await generateAiSummary(tenantId, c.req.param('id'), user)
    if (!r.ok) {
      if (r.code === 'NO_AI') throw new HTTPException(400, { message: '未配置可用的 AI 模型' })
      handoverError(r.code)
    }
    return c.json({ success: true, data: { summary: r.summary } })
  } catch (err) {
    if (err instanceof AiQuotaExceededError) throw new HTTPException(429, { message: err.message })
    if (err instanceof HTTPException) throw err
    if (err instanceof AiEmptyAnswerError) throw new HTTPException(502, { message: err.message })
    throw new HTTPException(502, { message: 'AI 摘要生成失败，请稍后重试' })
  }
})
