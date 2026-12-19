// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 告警策略：维护窗口、静默规则、建单阈值与「全部恢复则自动解决工单」开关。
 *
 *   GET    /api/alert-policies/policy                     读策略（SOC 角色）
 *   PUT    /api/alert-policies/policy                     改策略（SOC_MANAGER / OPS_ADMIN）
 *   GET    /api/alert-policies/maintenance-windows        列表（含此刻是否生效、压制过多少条）
 *   POST   /api/alert-policies/maintenance-windows        新建（SOC_MANAGER / OPS_ADMIN）
 *   PATCH  /api/alert-policies/maintenance-windows/:id    修改
 *   DELETE /api/alert-policies/maintenance-windows/:id    删除
 *   GET    /api/alert-policies/silences?state=active|all  列表
 *   POST   /api/alert-policies/silences                   新建（L2 及以上）
 *   POST   /api/alert-policies/silences/from-alert        从告警「静默此类 N 小时」
 *   POST   /api/alert-policies/silences/:id/expire        提前结束
 *
 * 判定逻辑在 services/alert-policy.ts，读库与缓存在 services/alert-suppression.ts。
 * 每次改动都作废本实例的压制缓存，并写审计。
 */
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { partialWithoutDefaults } from '../lib/zod-update'
import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { serverTimezone } from '../lib/locale'
import { auth, requireRoles, type AuthUser } from '../middleware/auth'
import { writeAuditLog } from '../services/audit'
import {
  alertMatcherSchema,
  isEmptyMatcher,
  isSecurityAlert,
  isTooBroadPattern,
  isValidTimezone,
  isWindowActive,
  recurrenceSchema,
  type AlertMatcher,
} from '../services/alert-policy'
import {
  invalidateSuppressionCache,
  loadAlertPolicy,
  previewMatcher,
  saveAlertPolicy,
  storedAlertFacts,
  type MatcherPreview,
} from '../services/alert-suppression'
import { summarizeRule } from '../services/alert-suppression-summary'
import type { AppEnv } from '../types'

export const alertPolicyRoutes = new Hono<AppEnv>()

const READ_ROLES = ['L1_ANALYST', 'L2_ANALYST', 'L3_EXPERT', 'SOC_MANAGER', 'OPS_ADMIN'] as const
const MANAGE_ROLES = ['SOC_MANAGER', 'OPS_ADMIN'] as const
// 静默是值班时的应急手段（变更没报备、告警刷屏），L2 以上就能建；L1 只看
const SILENCE_ROLES = ['L2_ANALYST', 'L3_EXPERT', 'SOC_MANAGER', 'OPS_ADMIN'] as const
/** 静默最长 30 天：更长的「静默」其实是该改规则或建维护窗口，不该让一条静默悄悄压一个季度 */
const MAX_SILENCE_HOURS = 24 * 30

alertPolicyRoutes.use('*', auth())
alertPolicyRoutes.use('*', requireRoles(...READ_ROLES))

// ========== 校验 ==========

async function assertMatcher(tenantId: string, matcher: AlertMatcher) {
  if (isEmptyMatcher(matcher)) throw new HTTPException(400, { message: '匹配条件至少填一项' })
  // `*`、`1*`、`*.*` 这类模式几乎匹配一切，配合别的空字段就是压掉整个租户的告警
  const values = [...matcher.hosts, ...matcher.sources, ...matcher.ruleNames, ...matcher.tags]
  if (values.some(isTooBroadPattern)) {
    throw new HTTPException(400, { message: '匹配值去掉 * 和分隔符后至少要有 3 个字符' })
  }
  if (matcher.assetIds.length > 0) {
    const n = await prisma.asset.count({ where: { tenantId, id: { in: matcher.assetIds } } })
    if (n !== new Set(matcher.assetIds).size) throw new HTTPException(400, { message: '匹配条件里的资产不存在' })
  }
}

/** 勾「包括安全告警」只给 SOC_MANAGER / OPS_ADMIN：压安全告警是要有人负责的决定 */
function assertCanIncludeSecurity(user: AuthUser, includeSecurity: boolean | undefined) {
  if (includeSecurity && !(MANAGE_ROLES as readonly string[]).includes(user.role)) {
    throw new HTTPException(403, { message: '只有 SOC 主管或平台管理员可以压制安全告警' })
  }
}

/** 勾了「包括安全告警」单独记一条 SECURITY 审计：事后查「谁让安全告警不建单的」一眼能找到 */
function auditIncludeSecurity(
  tenantId: string,
  user: AuthUser,
  resourceType: 'MaintenanceWindow' | 'AlertSilence',
  resourceId: string,
  resourceName: string
) {
  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'SECURITY', action: '压制规则包括安全告警', severity: 'WARNING',
    description: `${resourceType === 'MaintenanceWindow' ? '维护窗口' : '静默规则'}「${resourceName}」设为也压制安全告警`,
    resourceType, resourceId, resourceName,
  })
}

/** 新规则命中预估失败不该挡住创建：返回 null，界面就不显示预估 */
async function estimate(tenantId: string, matcher: AlertMatcher, includeSecurity: boolean): Promise<MatcherPreview | null> {
  return previewMatcher(tenantId, matcher, includeSecurity).catch(() => null)
}

const previewSchema = z.object({ matcher: alertMatcherSchema, includeSecurity: z.boolean().default(false) })

/** POST /api/alert-policies/preview - 匹配条件在最近 7 天告警上的命中预估（建规则前给人看） */
alertPolicyRoutes.post('/preview', async (c) => {
  const tenantId = c.get('tenantId') as string
  const body = previewSchema.parse(await c.req.json())
  await assertMatcher(tenantId, body.matcher)
  return c.json({ success: true, data: await previewMatcher(tenantId, body.matcher, body.includeSecurity) })
})

// ========== 建单阈值与自动解决 ==========

alertPolicyRoutes.get('/policy', async (c) => {
  const tenantId = c.get('tenantId') as string
  return c.json({ success: true, data: await loadAlertPolicy(tenantId) })
})

alertPolicyRoutes.put('/policy', requireRoles(...MANAGE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = await c.req.json()
  const before = await loadAlertPolicy(tenantId)
  const after = await saveAlertPolicy(tenantId, body)
  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_UPDATE', action: '更新告警建单策略',
    resourceType: 'AlertPolicy', resourceId: tenantId,
    before, after,
  })
  return c.json({ success: true, data: after })
})

// ========== 维护窗口 ==========

const windowSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).nullable().optional(),
  enabled: z.boolean().default(true),
  matcher: alertMatcherSchema,
  /** 也压安全告警（默认不压）；只有 SOC_MANAGER / OPS_ADMIN 能勾 */
  includeSecurity: z.boolean().default(false),
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date().nullable().optional(),
  recurrence: recurrenceSchema.nullable().optional(),
  // 默认租户（实例）时区：「每周日 02:00」说的是客户本地时间
  timezone: z.string().trim().min(1).max(60).default(serverTimezone()),
})
type WindowInput = z.infer<typeof windowSchema>

async function assertWindow(tenantId: string, w: WindowInput) {
  await assertMatcher(tenantId, w.matcher)
  if (!isValidTimezone(w.timezone)) throw new HTTPException(400, { message: '时区无效' })
  if (!w.recurrence && !w.endsAt) throw new HTTPException(400, { message: '一次性维护窗口必须填写结束时间' })
  if (w.endsAt && w.endsAt.getTime() <= w.startsAt.getTime()) {
    throw new HTTPException(400, { message: '结束时间必须晚于开始时间' })
  }
}

/** 每个窗口 / 静默压制过多少条告警（按 suppressRuleId 计，含已解除压制前的不算） */
async function suppressedCounts(tenantId: string, ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map()
  const rows = await prisma.alert.groupBy({
    by: ['suppressRuleId'],
    where: { tenantId, suppressRuleId: { in: ids } },
    _count: { _all: true },
  })
  return new Map(rows.map((r) => [r.suppressRuleId as string, r._count._all]))
}

alertPolicyRoutes.get('/maintenance-windows', async (c) => {
  const tenantId = c.get('tenantId') as string
  const items = await prisma.maintenanceWindow.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 500 })
  const counts = await suppressedCounts(tenantId, items.map((w) => w.id))
  const now = new Date()
  return c.json({
    success: true,
    data: items.map((w) => ({
      ...w,
      activeNow: w.enabled && safeActive(w, now),
      suppressedCount: counts.get(w.id) ?? 0,
    })),
  })
})

function safeActive(w: Parameters<typeof isWindowActive>[0], now: Date): boolean {
  try {
    return isWindowActive(w, now)
  } catch {
    return false
  }
}

alertPolicyRoutes.post('/maintenance-windows', requireRoles(...MANAGE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = windowSchema.parse(await c.req.json())
  await assertWindow(tenantId, body)
  assertCanIncludeSecurity(user, body.includeSecurity)

  const item = await prisma.maintenanceWindow.create({
    data: {
      tenantId,
      name: body.name,
      description: body.description ?? null,
      enabled: body.enabled,
      matcher: body.matcher as Prisma.InputJsonValue,
      includeSecurity: body.includeSecurity,
      startsAt: body.startsAt,
      endsAt: body.endsAt ?? null,
      recurrence: (body.recurrence ?? undefined) as Prisma.InputJsonValue | undefined,
      timezone: body.timezone,
      createdById: user.userId,
      createdByName: user.name,
    },
  })
  invalidateSuppressionCache(tenantId)
  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_CREATE', action: '创建维护窗口',
    resourceType: 'MaintenanceWindow', resourceId: item.id, resourceName: item.name,
    after: item,
  })
  if (item.includeSecurity) auditIncludeSecurity(tenantId, user, 'MaintenanceWindow', item.id, item.name)
  const preview = await estimate(tenantId, body.matcher, body.includeSecurity)
  return c.json({ success: true, data: { ...item, estimate: preview } }, 201)
})

alertPolicyRoutes.patch('/maintenance-windows/:id', requireRoles(...MANAGE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const patch = partialWithoutDefaults(windowSchema).parse(await c.req.json())

  const existing = await prisma.maintenanceWindow.findFirst({ where: { id, tenantId } })
  if (!existing) throw new HTTPException(404, { message: '维护窗口不存在' })

  // 部分更新也按合并后的整体校验：只改结束时间也可能早于开始时间
  const merged: WindowInput = {
    name: patch.name ?? existing.name,
    description: patch.description !== undefined ? patch.description : existing.description,
    enabled: patch.enabled ?? existing.enabled,
    matcher: patch.matcher ?? alertMatcherSchema.parse(existing.matcher ?? {}),
    includeSecurity: patch.includeSecurity ?? existing.includeSecurity,
    startsAt: patch.startsAt ?? existing.startsAt,
    endsAt: patch.endsAt !== undefined ? patch.endsAt : existing.endsAt,
    recurrence:
      patch.recurrence !== undefined
        ? patch.recurrence
        : existing.recurrence
          ? recurrenceSchema.parse(existing.recurrence)
          : null,
    timezone: patch.timezone ?? existing.timezone,
  }
  await assertWindow(tenantId, merged)
  assertCanIncludeSecurity(user, merged.includeSecurity && !existing.includeSecurity)

  const item = await prisma.maintenanceWindow.update({
    where: { id },
    data: {
      name: merged.name,
      description: merged.description ?? null,
      enabled: merged.enabled,
      matcher: merged.matcher as Prisma.InputJsonValue,
      includeSecurity: merged.includeSecurity,
      startsAt: merged.startsAt,
      endsAt: merged.endsAt ?? null,
      // Json? 列置空要用 DbNull，传 null 会被 Prisma 拒
      recurrence: merged.recurrence ? (merged.recurrence as Prisma.InputJsonValue) : Prisma.DbNull,
      timezone: merged.timezone,
    },
  })
  invalidateSuppressionCache(tenantId)
  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_UPDATE', action: '更新维护窗口',
    resourceType: 'MaintenanceWindow', resourceId: item.id, resourceName: item.name,
    before: existing, after: item,
  })
  if (item.includeSecurity && !existing.includeSecurity) {
    auditIncludeSecurity(tenantId, user, 'MaintenanceWindow', item.id, item.name)
  }
  return c.json({ success: true, data: item })
})

alertPolicyRoutes.delete('/maintenance-windows/:id', requireRoles(...MANAGE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const existing = await prisma.maintenanceWindow.findFirst({ where: { id, tenantId } })
  if (!existing) throw new HTTPException(404, { message: '维护窗口不存在' })

  // 已被它压制的告警保留 suppressRuleId / suppressRuleName，界面照样看得出当时是谁压的。
  // 删除前在同一事务里把还没报的那段压制摘要发掉：规则删了巡检就再也找不到它
  await prisma.$transaction(async (tx) => {
    // 事务内重读游标：巡检可能刚在事务外推进过它，拿旧值做条件更新会抢不到、这段摘要就丢了
    const fresh = await tx.maintenanceWindow.findFirst({ where: { id, tenantId }, select: { summaryCursor: true } })
    if (!fresh) return
    await summarizeRule(
      tx,
      {
        kind: 'MAINTENANCE', id: existing.id, tenantId, name: existing.name, createdById: existing.createdById,
        summaryCursor: fresh.summaryCursor, createdAt: existing.createdAt,
      },
      new Date()
    )
    await tx.maintenanceWindow.deleteMany({ where: { id, tenantId } })
  })
  invalidateSuppressionCache(tenantId)
  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_DELETE', action: '删除维护窗口', severity: 'WARNING',
    resourceType: 'MaintenanceWindow', resourceId: existing.id, resourceName: existing.name,
    before: existing,
  })
  return c.json({ success: true })
})

// ========== 静默规则 ==========

const silenceSchema = z
  .object({
    matcher: alertMatcherSchema,
    includeSecurity: z.boolean().default(false),
    reason: z.string().trim().min(1).max(500),
    startsAt: z.coerce.date().optional(),
    endsAt: z.coerce.date().optional(),
    /** 与 endsAt 二选一：从开始时间起静默多少小时 */
    durationHours: z.number().positive().optional(),
  })

function silenceEnd(startsAt: Date, endsAt: Date | undefined, hours: number | undefined): Date {
  const end = endsAt ?? (hours !== undefined ? new Date(startsAt.getTime() + hours * 3_600_000) : null)
  if (!end) throw new HTTPException(400, { message: '请填写静默截止时间或时长' })
  if (end.getTime() <= Math.max(startsAt.getTime(), Date.now())) {
    throw new HTTPException(400, { message: '静默截止时间必须晚于现在' })
  }
  if (end.getTime() - startsAt.getTime() > MAX_SILENCE_HOURS * 3_600_000) {
    throw new HTTPException(400, { message: '静默时长不能超过 30 天' })
  }
  return end
}

async function createSilence(
  tenantId: string,
  user: AuthUser,
  input: { matcher: AlertMatcher; includeSecurity: boolean; reason: string; startsAt: Date; endsAt: Date; sourceAlertId?: string }
) {
  assertCanIncludeSecurity(user, input.includeSecurity)
  const item = await prisma.alertSilence.create({
    data: {
      tenantId,
      matcher: input.matcher as Prisma.InputJsonValue,
      includeSecurity: input.includeSecurity,
      reason: input.reason,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      sourceAlertId: input.sourceAlertId ?? null,
      createdById: user.userId,
      createdByName: user.name,
    },
  })
  invalidateSuppressionCache(tenantId)
  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_CREATE', action: '创建静默规则',
    description: `静默至 ${item.endsAt.toISOString()}：${item.reason}`,
    resourceType: 'AlertSilence', resourceId: item.id, resourceName: item.reason.slice(0, 100),
    after: item,
  })
  if (item.includeSecurity) auditIncludeSecurity(tenantId, user, 'AlertSilence', item.id, item.reason.slice(0, 100))
  return { ...item, estimate: await estimate(tenantId, input.matcher, input.includeSecurity) }
}

alertPolicyRoutes.get('/silences', async (c) => {
  const tenantId = c.get('tenantId') as string
  const state = c.req.query('state') === 'all' ? 'all' : 'active'
  const now = new Date()
  const items = await prisma.alertSilence.findMany({
    where: { tenantId, ...(state === 'active' ? { endsAt: { gt: now } } : {}) },
    orderBy: { endsAt: 'desc' },
    take: 500,
  })
  const counts = await suppressedCounts(tenantId, items.map((s) => s.id))
  return c.json({
    success: true,
    data: items.map((s) => ({
      ...s,
      activeNow: s.startsAt <= now && s.endsAt > now,
      suppressedCount: counts.get(s.id) ?? 0,
    })),
  })
})

alertPolicyRoutes.post('/silences', requireRoles(...SILENCE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = silenceSchema.parse(await c.req.json())
  await assertMatcher(tenantId, body.matcher)
  const startsAt = body.startsAt ?? new Date()
  const endsAt = silenceEnd(startsAt, body.endsAt, body.durationHours)
  const item = await createSilence(tenantId, user, {
    matcher: body.matcher, includeSecurity: body.includeSecurity, reason: body.reason, startsAt, endsAt,
  })
  return c.json({ success: true, data: item }, 201)
})

const fromAlertSchema = z.object({
  alertId: z.string().min(1),
  hours: z.number().positive().max(MAX_SILENCE_HOURS),
  reason: z.string().trim().min(1).max(500),
  /** fingerprint = 同规则同实体（最精确）；rule = 同规则名，不论哪台主机 */
  scope: z.enum(['fingerprint', 'rule']).default('fingerprint'),
  includeSecurity: z.boolean().default(false),
})

alertPolicyRoutes.post('/silences/from-alert', requireRoles(...SILENCE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = fromAlertSchema.parse(await c.req.json())
  const alert = await prisma.alert.findFirst({
    where: { id: body.alertId, tenantId },
    select: {
      id: true, fingerprint: true, ruleName: true, sourcePlatform: true, severity: true, hostnames: true,
      sourceIps: true, destIps: true, tags: true, mitreTactics: true, mitreTechniques: true,
    },
  })
  if (!alert) throw new HTTPException(404, { message: '告警不存在' })
  // 安全告警不勾「包括安全告警」时静默根本不会生效，与其建一条不起作用的静默，不如直接说清楚
  if (isSecurityAlert(storedAlertFacts(alert)) && !body.includeSecurity) {
    throw new HTTPException(400, { message: '这是安全告警，静默需由 SOC 主管或平台管理员勾选「包括安全告警」' })
  }

  let matcher: AlertMatcher
  if (body.scope === 'rule') {
    if (!alert.ruleName) throw new HTTPException(400, { message: '这条告警没有规则名，只能按指纹静默' })
    // 规则名里的 * 会被当成通配，可能把静默放大到别的规则
    if (alert.ruleName.includes('*')) throw new HTTPException(400, { message: '规则名含 *，只能按指纹静默' })
    matcher = alertMatcherSchema.parse({ ruleNames: [alert.ruleName] })
  } else {
    matcher = alertMatcherSchema.parse({ fingerprints: [alert.fingerprint] })
  }
  const startsAt = new Date()
  const endsAt = silenceEnd(startsAt, undefined, body.hours)
  const item = await createSilence(tenantId, user, {
    matcher, includeSecurity: body.includeSecurity, reason: body.reason, startsAt, endsAt, sourceAlertId: alert.id,
  })
  return c.json({ success: true, data: item }, 201)
})

alertPolicyRoutes.post('/silences/:id/expire', requireRoles(...SILENCE_ROLES), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const now = new Date()
  const existing = await prisma.alertSilence.findFirst({ where: { id, tenantId } })
  if (!existing) throw new HTTPException(404, { message: '静默规则不存在' })
  if (existing.endsAt <= now) throw new HTTPException(400, { message: '静默规则已结束' })

  // 条件更新：两人同时点「提前结束」只记第一个
  const res = await prisma.alertSilence.updateMany({
    where: { id, tenantId, endsAt: { gt: now } },
    data: { endsAt: now, expiredById: user.userId, expiredByName: user.name },
  })
  if (res.count === 0) throw new HTTPException(400, { message: '静默规则已结束' })
  invalidateSuppressionCache(tenantId)
  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_UPDATE', action: '提前结束静默规则',
    resourceType: 'AlertSilence', resourceId: existing.id, resourceName: existing.reason.slice(0, 100),
    before: existing,
  })
  const item = await prisma.alertSilence.findFirst({ where: { id, tenantId } })
  return c.json({ success: true, data: item })
})
