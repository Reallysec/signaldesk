// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 告警压制的读库部分：取维护窗口、静默规则、建单阈值（Tenant.settings.alertPolicy），拼成
 * alert-policy.ts 的 SuppressionContext；计数阈值的原子计数；新规则的命中预估。
 * 判定本身在 alert-policy.ts（纯函数）。
 *
 * 红线：这里任何一步出错都返回 null（= 放行建单）并记 error 日志，绝不往 webhook 抛。
 * 宁可在维护窗口里多建几张单，也不能因为压制逻辑的 bug 把真实告警吞掉。
 *
 * 缓存：每条告警上报都要读这三样，告警风暴时就是每秒几十次相同的查询。按租户缓存 15 秒。
 * 改动规则时经 Redis（复用 SSE 的事件总线）广播失效，各实例立刻丢掉缓存 —— 停用窗口、
 * 提前结束静默要立刻生效，不能让别的实例再压 15 秒。Redis 不通时退化成最多晚 15 秒。
 * 判定时还会按「此刻」再过滤一遍起止时间，过期的规则不会因为缓存多压一条。
 */
import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { logger } from '../lib/logger'
import { eventBus, type SseEvent } from '../lib/event-bus'
import {
  BROAD_MATCH_RATIO,
  alertMatcherSchema,
  alertPolicySchema,
  decideSuppression,
  isSecurityAlert,
  matchesAlert,
  policyFromSettings,
  providerOfStored,
  type AlertFacts,
  type AlertMatcher,
  type AlertPolicy,
  type SuppressionContext,
  type SuppressionDecision,
} from './alert-policy'
import { toSourcePlatform } from './alert-normalize'

const CACHE_TTL_MS = 15_000
const cache = new Map<string, { at: number; ctx: SuppressionContext }>()

/** 广播给各实例的事件类型（走租户 SSE 频道，前端不认识的类型会忽略） */
export const SUPPRESSION_CHANGED_EVENT = 'ALERT_SUPPRESSION_CHANGED'

/** 已经订阅过失效广播的租户（每个租户只挂一个监听器） */
const subscribed = new Set<string>()

function subscribeInvalidation(tenantId: string): void {
  if (subscribed.has(tenantId)) return
  subscribed.add(tenantId)
  try {
    eventBus.on(tenantId, (event: SseEvent) => {
      if (event.type === SUPPRESSION_CHANGED_EVENT) cache.delete(tenantId)
    })
  } catch (err) {
    // 订阅不上只是退化成 TTL 过期，不影响判定
    logger.warn({ err: (err as Error)?.message, tenantId }, '[AlertSuppression] 订阅缓存失效广播失败')
  }
}

/** 本实例改了窗口 / 静默 / 策略后调用：清本地缓存，并广播让其他实例也清 */
export function invalidateSuppressionCache(tenantId: string): void {
  cache.delete(tenantId)
  try {
    eventBus.emit(tenantId, { type: SUPPRESSION_CHANGED_EVENT, payload: {} })
  } catch (err) {
    logger.warn({ err: (err as Error)?.message, tenantId }, '[AlertSuppression] 广播缓存失效失败')
  }
}

/** 单测用：只清本地缓存，不广播 */
export function clearSuppressionCacheLocal(tenantId: string): void {
  cache.delete(tenantId)
}

/** 读告警策略（建单阈值 + 自动解决）。策略 JSON 坏了回落「全部放行」并记日志 */
export async function loadAlertPolicy(tenantId: string): Promise<AlertPolicy> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } })
  const { policy, corrupt } = policyFromSettings(tenant?.settings)
  if (corrupt) logger.error({ tenantId }, '[AlertPolicy] 租户的告警策略读不出来，按全部建单处理')
  return policy
}

/** 写告警策略：只动 settings.alertPolicy 这一个键，别的模块写在 settings 里的东西原样保留 */
export async function saveAlertPolicy(tenantId: string, input: unknown): Promise<AlertPolicy> {
  const policy = alertPolicySchema.parse(input)
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } })
  const current = (tenant?.settings && typeof tenant.settings === 'object' ? tenant.settings : {}) as Record<string, unknown>
  await prisma.tenant.update({
    where: { id: tenantId },
    data: { settings: { ...current, alertPolicy: policy } as Prisma.InputJsonValue },
  })
  invalidateSuppressionCache(tenantId)
  return policy
}

/** 规则里引用到的资产 → 资产当前的主机名与 IP */
async function loadAssetHosts(tenantId: string, matchers: unknown[]): Promise<Map<string, string[]>> {
  const assetIds = new Set<string>()
  for (const raw of matchers) {
    const m = alertMatcherSchema.safeParse(raw ?? {})
    if (m.success) m.data.assetIds.forEach((id) => assetIds.add(id))
  }
  const assetHosts = new Map<string, string[]>()
  if (assetIds.size === 0) return assetHosts
  const assets = await prisma.asset.findMany({
    where: { tenantId, id: { in: [...assetIds] } },
    select: { id: true, hostname: true, ipAddresses: true },
  })
  for (const a of assets) assetHosts.set(a.id, [a.hostname ?? '', ...a.ipAddresses].filter(Boolean))
  return assetHosts
}

async function loadContext(tenantId: string, now: Date): Promise<SuppressionContext> {
  const [windows, silences, policy] = await Promise.all([
    prisma.maintenanceWindow.findMany({
      where: { tenantId, enabled: true, startsAt: { lte: new Date(now.getTime() + CACHE_TTL_MS) }, OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
      select: {
        id: true, name: true, matcher: true, includeSecurity: true, enabled: true,
        startsAt: true, endsAt: true, recurrence: true, timezone: true,
      },
    }),
    prisma.alertSilence.findMany({
      where: { tenantId, endsAt: { gt: now } },
      select: { id: true, reason: true, matcher: true, includeSecurity: true, startsAt: true, endsAt: true },
    }),
    loadAlertPolicy(tenantId),
  ])

  // 规则里引用到的资产才查，大多数规则不按资产配，省一次查询
  const assetHosts = await loadAssetHosts(tenantId, [...windows, ...silences].map((r) => r.matcher))

  return {
    windows,
    silences: silences.map((s) => ({
      id: s.id, name: s.reason, matcher: s.matcher, includeSecurity: s.includeSecurity, startsAt: s.startsAt, endsAt: s.endsAt,
    })),
    policy,
    assetHosts,
  }
}

/** 取判定上下文；失败返回 null（调用方据此放行建单） */
export async function loadSuppressionContext(tenantId: string, now: Date = new Date()): Promise<SuppressionContext | null> {
  const hit = cache.get(tenantId)
  if (hit && now.getTime() - hit.at < CACHE_TTL_MS) return hit.ctx
  try {
    const ctx = await loadContext(tenantId, now)
    subscribeInvalidation(tenantId)
    cache.set(tenantId, { at: now.getTime(), ctx })
    return ctx
  } catch (err) {
    logger.error({ err: (err as Error)?.message, tenantId }, '[AlertSuppression] 读取压制规则失败，放行建单')
    return null
  }
}

/** 判定 + 兜底：判定本身抛错同样放行 */
export function decideOrAllow(
  ctx: SuppressionContext | null,
  facts: AlertFacts,
  recent: readonly Date[] | null,
  now: Date
): SuppressionDecision | null {
  try {
    return decideSuppression(ctx, facts, recent, now, (ruleId, err) =>
      logger.error({ err: (err as Error)?.message, ruleId }, '[AlertSuppression] 规则判定出错，跳过这条规则')
    )
  } catch (err) {
    logger.error({ err: (err as Error)?.message }, '[AlertSuppression] 压制判定出错，放行建单')
    return null
  }
}

/**
 * 计数阈值的原子计数：在库里把这一次追加进 recentOccurrences、只留最近 keep 条，返回追加后的列表。
 *
 * why 一条 SQL：告警风暴时同指纹的上报是并发的，读-改-写会互相覆盖丢次数 —— 30 条并发
 * 可能只记下几次，计数永远到不了阈值，一场真实的风暴就被压成零张单（真库复现过）。
 * 时间按 UTC 墙钟写进 timestamp(3)（与 Prisma 一致），读回时用 epoch 毫秒，不经驱动的时区换算。
 * 只动仍是活跃、且还没挂工单的告警。失败返回 null（调用方按放行处理）。
 */
export async function appendOccurrenceAtomic(
  tenantId: string,
  alertId: string,
  now: Date,
  keep: number
): Promise<Date[] | null> {
  try {
    const rows = await prisma.$queryRaw<Array<{ occ: unknown }>>`
      UPDATE "Alert" SET "recentOccurrences" = (
        SELECT COALESCE(array_agg(t ORDER BY t), ARRAY[]::timestamp(3)[]) FROM (
          SELECT t FROM unnest(
            array_append(COALESCE("recentOccurrences", ARRAY[]::timestamp(3)[]), (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC')::timestamp(3))
          ) AS t
          ORDER BY t DESC LIMIT ${keep}
        ) s
      )
      WHERE "id" = ${alertId} AND "tenantId" = ${tenantId} AND "ticketId" IS NULL
        AND "status" IN ('NEW', 'ACKNOWLEDGED', 'IN_PROGRESS')
      RETURNING (
        SELECT COALESCE(json_agg(floor(extract(epoch FROM x) * 1000)), '[]'::json) FROM unnest("recentOccurrences") AS x
      ) AS occ`
    if (rows.length === 0) return null
    const raw = rows[0].occ
    const list = (typeof raw === 'string' ? JSON.parse(raw) : raw) as unknown
    if (!Array.isArray(list)) return null
    return list.map((ms) => new Date(Number(ms))).filter((d) => !isNaN(d.getTime()))
  } catch (err) {
    logger.error({ err: (err as Error)?.message, alertId }, '[AlertSuppression] 计数阈值原子计数失败，放行建单')
    return null
  }
}

/** normalizeAlert 的结果 → 判定用的事实 */
export function alertFactsOf(
  provider: string,
  a: {
    severity: string
    fingerprint: string
    ruleName: string
    hostnames: string[]
    sourceIps: string[]
    destIps: string[]
    tags: string[]
    mitreTactics?: string[]
    mitreTechniques?: string[]
  }
): AlertFacts {
  return {
    provider,
    sourcePlatform: toSourcePlatform(provider),
    severity: a.severity,
    fingerprint: a.fingerprint,
    ruleName: a.ruleName ?? '',
    hostnames: a.hostnames ?? [],
    sourceIps: a.sourceIps ?? [],
    destIps: a.destIps ?? [],
    tags: a.tags ?? [],
    mitreTactics: a.mitreTactics ?? [],
    mitreTechniques: a.mitreTechniques ?? [],
  }
}

/** 库里的告警行 → 判定用的事实 */
export function storedAlertFacts(a: {
  sourcePlatform: string
  severity: string
  fingerprint: string
  ruleName: string | null
  hostnames: string[]
  sourceIps: string[]
  destIps: string[]
  tags: string[]
  mitreTactics: string[]
  mitreTechniques: string[]
}): AlertFacts {
  return {
    provider: providerOfStored(a),
    sourcePlatform: a.sourcePlatform,
    severity: a.severity,
    fingerprint: a.fingerprint,
    ruleName: a.ruleName ?? '',
    hostnames: a.hostnames,
    sourceIps: a.sourceIps,
    destIps: a.destIps,
    tags: a.tags,
    mitreTactics: a.mitreTactics,
    mitreTechniques: a.mitreTechniques,
  }
}

/** 预估最多看多少条最近告警（再多就只看最近这些，结果标 sampled） */
const PREVIEW_LIMIT = 5000
const PREVIEW_DAYS = 7

export interface MatcherPreview {
  /** 最近 7 天会被这条规则命中的告警数（安全告警按 includeSecurity 计） */
  matched: number
  /** 其中 HIGH / CRITICAL 的条数 */
  matchedHigh: number
  /** 参与预估的告警总数 */
  total: number
  /** 告警超过上限、只看了最近 PREVIEW_LIMIT 条 */
  sampled: boolean
  /** 命中比例超过 BROAD_MATCH_RATIO：界面要二次确认 */
  broad: boolean
}

/**
 * 新规则命中预估：拿最近 7 天的告警跑一遍匹配。只看匹配条件（不看时间窗），
 * 给人判断「这条规则是不是配得太宽」。
 */
export async function previewMatcher(
  tenantId: string,
  matcher: AlertMatcher,
  includeSecurity: boolean,
  now: Date = new Date()
): Promise<MatcherPreview> {
  const rows = await prisma.alert.findMany({
    where: { tenantId, alertTime: { gte: new Date(now.getTime() - PREVIEW_DAYS * 86_400_000) } },
    orderBy: { alertTime: 'desc' },
    take: PREVIEW_LIMIT + 1,
    select: {
      sourcePlatform: true, severity: true, fingerprint: true, ruleName: true, hostnames: true,
      sourceIps: true, destIps: true, tags: true, mitreTactics: true, mitreTechniques: true,
    },
  })
  const sampled = rows.length > PREVIEW_LIMIT
  const list = sampled ? rows.slice(0, PREVIEW_LIMIT) : rows
  const assetHosts = await loadAssetHosts(tenantId, [matcher])
  let matched = 0
  let matchedHigh = 0
  for (const row of list) {
    const facts = storedAlertFacts(row)
    if (!includeSecurity && isSecurityAlert(facts)) continue
    if (!matchesAlert(matcher, facts, assetHosts)) continue
    matched++
    if (row.severity === 'HIGH' || row.severity === 'CRITICAL') matchedHigh++
  }
  const total = list.length
  return { matched, matchedHigh, total, sampled, broad: total > 0 && matched / total > BROAD_MATCH_RATIO }
}
