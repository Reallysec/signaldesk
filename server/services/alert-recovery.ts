// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 恢复事件：来源发来「告警条件已解除」（约定见 alert-policy.ts isRecoveryEvent），把同指纹的
 * 活跃告警置为已解决；可选地在工单名下告警全部恢复后自动解决运维类工单。
 *
 * 只解决告警、不建任何东西：恢复事件对不上活跃告警（早就被人结了、或从没进来过）就什么都不做，
 * 不能为一条恢复事件新建告警或工单。
 *
 * 防伪造：恢复只能解决「同一来源、同一接入凭据」进来的告警 —— 指纹是可推算的（规则名 + 主机），
 * 不校验来源的话，任何一个能往 webhook 推数据的 key 都能把别的来源的告警「解决」掉。
 * 安全告警默认不接受恢复事件（租户可在策略里显式开启）：攻击「停了」不等于处置完了。
 * 对外一律只回 recovered:false，不说为什么（凭据不对、是安全告警、没对上）—— 原因只记日志，
 * 不给拿到别的 key 的人试探「这个指纹存在、只是 key 不对」的机会。
 * 接入凭据轮换后，轮换前入库的告警收不到新 key 发来的恢复事件（fail-safe：宁可不自动恢复，人工处理）。
 */
import { tr } from '../lib/locale'
import { prisma } from '../lib/prisma'
import { logger } from '../lib/logger'
import { eventBus } from '../lib/event-bus'
import { ACTIVE_ALERT_STATUSES, ALERT_RECOVERY_RESOLVER } from './alert-status'
import { allAlertsRecovered, isOpsCategory, isSecurityAlert, pathToResolved, providerOfStored } from './alert-policy'
import { loadAlertPolicy } from './alert-suppression'
import { elkEntities, elkFingerprint, isElkHostless, toSourcePlatform } from './alert-normalize'
import { changeTicketStatus } from './ticket-lifecycle'
import { TERMINAL_STATUSES, type TicketStatus } from './ticket-state-machine'

export const RECOVERY_RESOLUTION = '来源发来恢复事件，告警自动解决'
/** 自动解决工单时时间线与审计里显示的操作者 */
const RECOVERY_ACTOR = { userId: null, name: 'SignalDesk' }

export interface RecoveryResult {
  recovered: boolean
  alertId?: string
  ticketId?: string | null
  ticketNumber?: string | null
  ticketResolved?: boolean
}

const TICKET_ALERT_SELECT = {
  status: true, resolvedBy: true, sourcePlatform: true, tags: true, mitreTactics: true, mitreTechniques: true,
} as const

/**
 * 按指纹找「同一来源、同一凭据」的活跃告警并置为已恢复；工单名下告警全部恢复时尝试自动解决工单。
 * @param ingestKeyId 这次请求的接入凭据（ApiKey id 或旧 WebhookConfig id）
 */
export async function applyRecovery(
  tenantId: string,
  fingerprint: string,
  provider: string,
  ingestKeyId: string | null
): Promise<RecoveryResult> {
  if (!fingerprint) return { recovered: false }
  const sourcePlatform = toSourcePlatform(provider)
  const alert = await prisma.alert.findFirst({
    where: {
      tenantId,
      fingerprint,
      status: { in: [...ACTIVE_ALERT_STATUSES] },
      sourcePlatform,
      // 未登记的 provider 都落 OTHER：再按入库时记下的 source:xxx 标签区分是谁送来的
      ...(sourcePlatform === 'OTHER' && provider !== 'OTHER' ? { tags: { has: `source:${provider.toLowerCase()}` } } : {}),
    },
    select: {
      id: true, alertId: true, title: true, ticketId: true, ticketNumber: true, ingestKeyId: true,
      sourcePlatform: true, tags: true, mitreTactics: true, mitreTechniques: true,
    },
  })
  if (!alert) return { recovered: false }

  // 入库时记了凭据的，恢复必须来自同一个凭据；加列之前的老告警没有记录，只按来源校验
  if (alert.ingestKeyId && alert.ingestKeyId !== ingestKeyId) {
    logger.warn({ alertId: alert.id }, '[Recovery] 恢复事件与告警不是同一个接入凭据，忽略')
    return { recovered: false }
  }

  if (isSecurityAlert({ ...alert, provider: providerOfStored(alert) })) {
    const policy = await loadAlertPolicy(tenantId)
    if (!policy.acceptSecurityRecovery) {
      logger.info({ alertId: alert.id }, '[Recovery] 安全告警默认不接受恢复事件，忽略')
      return { recovered: false }
    }
  }

  const now = new Date()
  // 条件更新：与分析员手动改状态、工单结案连带处置、同指纹新上报并发时只有一个生效
  const res = await prisma.alert.updateMany({
    where: { id: alert.id, tenantId, status: { in: [...ACTIVE_ALERT_STATUSES] } },
    data: { status: 'RESOLVED', resolvedAt: now, resolvedBy: ALERT_RECOVERY_RESOLVER, resolution: RECOVERY_RESOLUTION },
  })
  if (res.count === 0) return { recovered: false }

  logger.info(`[Webhook] ${provider} 恢复事件 → 告警 ${alert.alertId} 已恢复`)
  if (!alert.ticketId) return { recovered: true, alertId: alert.id, ticketId: null, ticketNumber: null, ticketResolved: false }

  await prisma.ticketTimeline
    .create({
      data: {
        ticketId: alert.ticketId,
        action: 'ALERT_RECOVERED',
        description: tr(
          `告警已恢复（来源 ${provider} 发来恢复事件）: ${alert.title}`,
          `Alert recovered (recovery event from ${provider}): ${alert.title}`
        ),
        isAutomatic: true,
        metadata: { alertId: alert.id, provider },
      },
    })
    .catch((err: Error) => logger.error({ err: err.message, ticketId: alert.ticketId }, '[Recovery] 写时间线失败'))
  eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId: alert.ticketId } })

  // 自动解决失败不影响告警恢复本身：只记日志，回给来源的仍是「已恢复」
  const ticketResolved = await maybeAutoResolveTicket(tenantId, alert.ticketId).catch((err: Error) => {
    logger.error({ err: err.message, ticketId: alert.ticketId }, '[Recovery] 自动解决工单失败')
    return false
  })
  return { recovered: true, alertId: alert.id, ticketId: alert.ticketId, ticketNumber: alert.ticketNumber, ticketResolved }
}

/**
 * ELK Watcher 的恢复事件：同一 watch 名下可能有多条告警（每台主机一条，或一份报文多台主机的规则级一条）。
 *  - 确定不带主机（条件解除后查询没有命中，最常见）：整个 watch 都恢复了，名下活跃告警全部恢复
 *  - 带主机：只恢复这些主机；规则级那条要最近一次涉及的主机全被覆盖才恢复，否则还有主机没好
 *  - 有认不出的内容：只动同样认不出主机的规则级告警，不碰各主机自己的
 */
export async function applyElkRecovery(
  tenantId: string,
  watchId: string,
  payload: unknown,
  provider: string,
  ingestKeyId: string | null
): Promise<RecoveryResult> {
  const entities = elkEntities(payload)
  const fingerprints = entities.map((e) => elkFingerprint(watchId, e))
  const wholeWatch = isElkHostless(payload)
  const ruleLevel = await prisma.alert.findFirst({
    where: { tenantId, sourcePlatform: 'ELK', status: { in: [...ACTIVE_ALERT_STATUSES] }, fingerprint: watchId },
    select: { rawPayload: true },
  })
  if (ruleLevel) {
    const covers = elkEntities(ruleLevel.rawPayload)
    const covered = covers.length ? covers.every((e) => entities.includes(e)) : entities.length === 0
    if (wholeWatch || covered) fingerprints.push(watchId)
  }
  if (wholeWatch) {
    const prefix = elkFingerprint(watchId, '')
    const active = await prisma.alert.findMany({
      where: { tenantId, sourcePlatform: 'ELK', status: { in: [...ACTIVE_ALERT_STATUSES] }, fingerprint: { startsWith: prefix } },
      select: { fingerprint: true },
    })
    // 再比一次前缀：startsWith 走 LIKE，watch_id 里的 _ 会被当成通配符，误伤名字相近的规则
    fingerprints.push(...active.map((a) => a.fingerprint).filter((f) => f.startsWith(prefix)))
  }

  // 逐条恢复：凭据、安全告警等校验每条各做一遍；工单在最后一条恢复时才会自动解决
  let result: RecoveryResult = { recovered: false }
  for (const fp of fingerprints) {
    const r = await applyRecovery(tenantId, fp, provider, ingestKeyId)
    if (r.recovered && (!result.recovered || r.ticketResolved)) result = r
  }
  return result
}

async function ticketAlertsRecovered(tenantId: string, ticketId: string, opsSources: string[]): Promise<boolean> {
  const alerts = await prisma.alert.findMany({ where: { tenantId, ticketId }, select: TICKET_ALERT_SELECT })
  return allAlertsRecovered(alerts, opsSources)
}

/**
 * 「全部恢复则自动解决工单」钩子。租户没开、工单分类不是运维类、名下有活跃告警 / 安全告警 /
 * 运维来源白名单以外的告警，都不动。返回是否已解决。
 */
export async function maybeAutoResolveTicket(tenantId: string, ticketId: string): Promise<boolean> {
  const policy = await loadAlertPolicy(tenantId)
  if (!policy.autoResolve.enabled) return false

  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, tenantId, isDeleted: false },
    select: {
      id: true, ticketNumber: true, title: true, status: true, priority: true, category: true,
      assigneeId: true, createdById: true, customerId: true, customerName: true, createdAt: true, slaStatus: true,
    },
  })
  if (!ticket || TERMINAL_STATUSES.includes(ticket.status as TicketStatus)) return false
  if (!isOpsCategory(ticket.category, policy.autoResolve.opsCategories)) return false
  if (!(await ticketAlertsRecovered(tenantId, ticketId, policy.autoResolve.opsSources))) return false

  const path = pathToResolved(ticket.status)
  if (!path) return false

  let current = { ...ticket }
  for (const step of path) {
    // 走到 RESOLVED 之前再读一遍告警：判定与解决之间，同指纹可能刚复发并回了这张单
    // （「恢复后又触发」并回原单）。changeTicketStatus 自带乐观锁事务，这里把窗口缩到最小；
    // 极端并发下仍漏过的那条告警会挂在已解决工单上，下次上报按「工单已结案」建新单，不会丢
    if (step === 'RESOLVED' && !(await ticketAlertsRecovered(tenantId, ticketId, policy.autoResolve.opsSources))) {
      logger.info({ ticketId }, '[Recovery] 解决前复查发现新的活跃告警，取消自动解决')
      return false
    }
    // 走到 RESOLVED 时显式带系统结案码 AUTO_RECOVERED：不给的话系统路径兜底落 AUTO_CLOSED，
    // 报表里分不出「来源告警自动恢复」与「自动化规则关单」
    const r = await changeTicketStatus(tenantId, RECOVERY_ACTOR, current, step, {
      reason: tr('所有关联告警已恢复，自动解决', 'All related alerts have recovered, resolved automatically'),
      ...(step === 'RESOLVED' ? { closure: { code: 'AUTO_RECOVERED' } } : {}),
    })
    if (!r.ok) {
      logger.warn({ ticketId, step, code: r.code, reason: r.reason }, '[Recovery] 自动解决工单未完成')
      return false
    }
    current = { ...current, status: step }
  }
  logger.info(`[Recovery] 工单 ${ticket.ticketNumber} 所有告警已恢复，已自动解决`)
  return true
}
