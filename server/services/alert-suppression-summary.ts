// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 维护窗口 / 静默结束后的「期间被压制的 HIGH+ 告警」摘要：发给规则创建人和 SOC 主管（站内信），
 * 两者都没有时发给租户的 OPS_ADMIN 兜底。
 *
 * why：窗口 / 静默期间不建单、不通知，是为了不打扰；但窗口里要是真出了高危问题，
 * 不能等到有人翻告警列表才发现。窗口一结束就把这段时间压下去的 HIGH / CRITICAL 汇总报一次。
 *
 * 从规则表出发（不按 Alert.updatedAt 回看告警表）：每 5 分钟由 workers/alert-suppression-summary.worker.ts
 * 找「已结束、且摘要游标 summaryCursor 早于这次结束时刻」的窗口 / 静默，再按 suppressRuleId 查期间被压的
 * HIGH+ 告警（走 Alert(tenantId, suppressRuleId, severity) 索引）。周期窗口每结束一次发一份。
 * 推进游标与写通知在同一事务里：游标推进了通知就一定写进去；多实例同时跑时，游标的条件更新只有一个成功。
 * 规则被删除时，删除路由在同一事务里先调 summarizeRule 把还没报的那段发掉（见 routes/alert-policies.ts）。
 */
import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { logger } from '../lib/logger'
import { eventBus } from '../lib/event-bus'
import { lastWindowEnd } from './alert-policy'

type Db = Prisma.TransactionClient

const HIGH_SEVERITIES = ['HIGH', 'CRITICAL'] as const
/** 只看最近这么久内结束的规则：更早的早就报过（或在这功能上线前就结束了） */
const LOOKBACK_MS = 8 * 86_400_000
/** 摘要里最多列几条 */
const LIST_LIMIT = 10

export interface RuleSummaryTarget {
  kind: 'MAINTENANCE' | 'SILENCE'
  id: string
  tenantId: string
  name: string
  createdById: string | null
  /** 读到的游标原值（条件更新用） */
  summaryCursor: Date | null
  createdAt: Date
}

/** 收件人：创建人 + SOC 主管；都没有时 OPS_ADMIN 兜底 */
async function recipients(db: Db, tenantId: string, createdById: string | null): Promise<string[]> {
  const managers = await db.user.findMany({
    where: { tenantId, status: 'ACTIVE', role: 'SOC_MANAGER' },
    select: { id: true },
  })
  const ids = [...new Set([...managers.map((u) => u.id), ...(createdById ? [createdById] : [])])]
  if (ids.length > 0) return ids
  const admins = await db.user.findMany({ where: { tenantId, status: 'ACTIVE', role: 'OPS_ADMIN' }, select: { id: true } })
  return admins.map((u) => u.id)
}

/**
 * 把规则在 (游标, until] 之间压下的 HIGH+ 告警汇总成站内信，并把游标推进到 until。
 * 必须在事务里调用（db 是事务客户端）：游标没抢到（别的实例 / 别的请求先推进了）返回 false，什么都不写。
 * 返回是否发了通知。
 */
export async function summarizeRule(db: Db, rule: RuleSummaryTarget, until: Date): Promise<boolean> {
  const where = { id: rule.id, tenantId: rule.tenantId, summaryCursor: rule.summaryCursor }
  const claimed =
    rule.kind === 'MAINTENANCE'
      ? await db.maintenanceWindow.updateMany({ where, data: { summaryCursor: until } })
      : await db.alertSilence.updateMany({ where, data: { summaryCursor: until } })
  if (claimed.count === 0) return false

  // 第一次发不设下限（规则压过的都算）：不用 createdAt 当下限 —— 它是数据库时钟写的，告警的 suppressedAt
  // 是应用时钟写的，两边差几秒就可能把窗口刚开始时压下的告警漏掉
  const since = rule.summaryCursor ?? new Date(0)
  const alertWhere = {
    tenantId: rule.tenantId,
    suppressRuleId: rule.id,
    severity: { in: [...HIGH_SEVERITIES] },
    OR: [
      { suppressedAt: { gt: since, lte: until } },
      { lastOccurrence: { gt: since, lte: until } },
    ],
  }
  const total = await db.alert.count({ where: alertWhere })
  if (total === 0) return false

  const alerts = await db.alert.findMany({
    where: alertWhere,
    orderBy: [{ severity: 'asc' }, { alertTime: 'desc' }],
    take: LIST_LIMIT,
    select: { title: true, severity: true, hostnames: true },
  })
  const userIds = await recipients(db, rule.tenantId, rule.createdById)
  if (userIds.length === 0) {
    logger.warn({ ruleId: rule.id, tenantId: rule.tenantId }, '[AlertSuppression] 压制摘要没有收件人（租户无 SOC 主管与平台管理员）')
    return false
  }

  const label = rule.kind === 'MAINTENANCE' ? `维护窗口「${rule.name}」` : `静默「${rule.name.slice(0, 60)}」`
  const lines = alerts.map((a) => `[${a.severity}] ${a.title}${a.hostnames.length ? ` (${a.hostnames.join(', ')})` : ''}`)
  if (total > alerts.length) lines.push(`…另有 ${total - alerts.length} 条`)
  await db.notification.createMany({
    data: userIds.map((userId) => ({
      tenantId: rule.tenantId,
      userId,
      type: 'SYSTEM_ALERT' as const,
      title: `${label}已结束，期间压制了 ${total} 条高危告警`,
      message: lines.join('\n'),
      priority: 'HIGH' as const,
      entityType: 'ALERT',
      actionUrl: '/alerts',
      channels: ['IN_APP'],
    })),
  })
  return true
}

/** 在一个事务里汇总一条规则；成功发出后推 SSE 让通知角标刷新 */
async function summarizeInTx(rule: RuleSummaryTarget, until: Date): Promise<boolean> {
  const sent = await prisma.$transaction((tx) => summarizeRule(tx, rule, until))
  if (sent) eventBus.emit(rule.tenantId, { type: 'NOTIFICATION', payload: { suppressionSummary: rule.id } })
  return sent
}

const PAGE = 500

/**
 * 分页取完（按 id 键集翻页，不用 take 截断）。why 按 id 不按 summaryCursor 翻页：
 * 处理过程中会推进 summaryCursor，按它翻页页界会移动、漏行；先取完再按游标排序处理。
 */
async function fetchAll<T extends { id: string }>(page: (cursorId: string | null) => Promise<T[]>): Promise<T[]> {
  const out: T[] = []
  let cursorId: string | null = null
  for (;;) {
    const rows = await page(cursorId)
    out.push(...rows)
    if (rows.length < PAGE) return out
    cursorId = rows[rows.length - 1].id
  }
}

export async function sweepSuppressionSummaries(now: Date = new Date()): Promise<{ sent: number }> {
  const since = new Date(now.getTime() - LOOKBACK_MS)
  let sent = 0

  // 静默：结束了（含提前结束）且还没发过。静默不能改截止时间，发过一次游标就等于 endsAt
  const silences = await fetchAll((cursorId) =>
    prisma.alertSilence.findMany({
      where: { summaryCursor: null, endsAt: { lte: now, gte: since } },
      select: { id: true, tenantId: true, reason: true, createdById: true, summaryCursor: true, createdAt: true, endsAt: true },
      orderBy: { id: 'asc' },
      take: PAGE,
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
    })
  )
  for (const s of silences) {
    try {
      if (await summarizeInTx({ kind: 'SILENCE', id: s.id, tenantId: s.tenantId, name: s.reason, createdById: s.createdById, summaryCursor: s.summaryCursor, createdAt: s.createdAt }, s.endsAt)) sent++
    } catch (err) {
      logger.error({ err: (err as Error)?.message, ruleId: s.id }, '[AlertSuppression] 静默摘要发送失败')
    }
  }

  // 维护窗口：一次性的看 endsAt，周期的算最近一次已结束的时段；游标早于这次结束才发
  const windows = await fetchAll((cursorId) =>
    prisma.maintenanceWindow.findMany({
      where: { startsAt: { lte: now }, OR: [{ endsAt: null }, { endsAt: { gte: since } }] },
      select: {
        id: true, tenantId: true, name: true, createdById: true, summaryCursor: true, createdAt: true,
        startsAt: true, endsAt: true, recurrence: true, timezone: true,
      },
      orderBy: { id: 'asc' },
      take: PAGE,
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
    })
  )
  // 游标最旧（从没发过的排最前）的先处理：巡检中途出错或被停，下一轮也先补积压最久的
  windows.sort((a, b) => (a.summaryCursor?.getTime() ?? 0) - (b.summaryCursor?.getTime() ?? 0))
  for (const w of windows) {
    try {
      const end = lastWindowEnd(w, now)
      if (!end || end.getTime() < since.getTime()) continue
      if (w.summaryCursor && w.summaryCursor.getTime() >= end.getTime()) continue
      if (await summarizeInTx({ kind: 'MAINTENANCE', id: w.id, tenantId: w.tenantId, name: w.name, createdById: w.createdById, summaryCursor: w.summaryCursor, createdAt: w.createdAt }, end)) sent++
    } catch (err) {
      logger.error({ err: (err as Error)?.message, ruleId: w.id }, '[AlertSuppression] 维护窗口摘要发送失败')
    }
  }

  if (sent > 0) logger.info(`[AlertSuppression] 已发 ${sent} 份压制摘要`)
  return { sent }
}
