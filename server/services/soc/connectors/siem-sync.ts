// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 工单状态 → Splunk ES notable 状态回写（闭环的最后一环：在 ES 里看到的也是处置结果），
 * 以及建单后的 notable 认领。
 *
 * 触发：工单状态流转（connectors 模块的 onTicketStatusChanged）→ 队列 soc-siem-sync → 这里；
 * 建单（onTicketCreated）与告警并入已有工单（onAlertLinked：指纹去重、关联归并）→ 同一队列的延迟 claim 任务。
 * why 走队列：回写要先搜 notable 再更新，Splunk 慢或经 VPN 抖动时要能重试，不能占住状态流转。
 *
 * 只回写来自 Splunk 的告警（sourcePlatform=SPLUNK），且租户开了 enableSiemSync、
 * 有启用中的 ES 连接器。找不到对应 notable 就记 siemCloseError，不猜。
 *
 * 三条保护：
 *  1. 去重：先读 notable 当前状态，已经是目标状态（及目标 disposition）的不再写 ——
 *     否则每次重试、每次重复流转都会在 ES 里多一条一模一样的备注。
 *  2. 重开 / 结案保护：已是终态的 notable，只在「是 SignalDesk 关的」（Alert.closedInSiem）时
 *     才去动 —— 重开工单不翻出 ES 分析员自己结掉的 notable（状态读不到时同样不动），
 *     工单结案也不把分析员的 Closed 改成 Resolved、更不把它记成 SignalDesk 关的。
 *     closedInSiem 是告警级的：一条告警下有多条 notable、其中有的是分析员结的、有的是我们结的，
 *     重开时会一起重开 —— 要精确到 notable 得逐条记账，目前不做。
 *  3. disposition 只来自分析员在 SignalDesk 里手动标的告警状态（连接器 dispositionMap），
 *     不来自 AI 研判：模型说「误报」不能替人在 SIEM 里下结论。没有可信来源就不写。
 */
import { Worker, type JobsOptions, type Queue } from 'bullmq'
import { prisma } from '../../../lib/prisma'
import { getRedisConnection } from '../../../lib/redis'
import { JobQueue } from '../../../lib/job-queue'
import { trackWorker } from '../../../lib/shutdown'
import { logger } from '../../../lib/logger'
import { stripNul } from '../../../lib/nul-bytes'
import { serverLang } from '../../../lib/locale'
import { writeAuditLog } from '../../audit'
import type { ResolvedConnector } from '../contracts'
import { listEnabledConnectors } from './store'
import { readSplunkConfig, type ParsedSplunkConfig } from './schemas'
import { findNotablesForRefs, updateNotables, type NotableRef, type NotableState } from './splunk'
import { legacySiemRefs, sidOf, type SiemRef } from '../../alert-normalize'
import { isSystemResolver } from '../../alert-status'

export { sidOf }

/**
 * SignalDesk 工单状态 → ES notable 状态 id（ES 8.7 默认的 reviewstatuses：
 * 1 New、2 In Progress、3 Pending、4 Resolved、5 Closed）。没列出的状态不回写。
 * 客户改过 ES 状态表时，用连接器 config.statusMap 覆盖。
 */
export const DEFAULT_STATUS_MAP: Readonly<Record<string, string>> = {
  IN_PROGRESS: '2',
  PENDING: '3',
  RESOLVED: '4',
  CLOSED: '5',
  REOPENED: '2',
}

const TERMINAL = new Set(['RESOLVED', 'CLOSED'])

export function esStatusFor(to: string, statusMap?: Record<string, string>): string | null {
  return statusMap?.[to] ?? DEFAULT_STATUS_MAP[to] ?? null
}

/** 告警状态（分析员标的）→ ES disposition id；没配映射返回 null，不写 disposition */
export function esDispositionFor(alertStatus: string, dispositionMap?: ParsedSplunkConfig['dispositionMap']): string | null {
  return (dispositionMap as Record<string, string | undefined> | undefined)?.[alertStatus] ?? null
}

export interface SiemSyncJob {
  tenantId: string
  ticketId: string
  from: string
  to: string
}

export interface SiemSyncResult {
  skipped?: string
  alerts: number
  updated: number
  unmatched: number
  /** 已经是目标状态，没再写 */
  unchanged: number
  /** 保护拦下的：ES 那边是别人结的（或状态读不到），SignalDesk 既不重开、也不改它的结案状态 */
  guarded: number
  /** 回写时顺带认领的 notable 数（配了 esOwner 且负责人还不是它）；为 0 时不出现 */
  claimed?: number
}

type AlertRow = {
  id: string
  externalAlertId: string
  rawPayload: unknown
  alertTime: Date
  status: string
  /** 系统处置的告警是 system: 开头的标记（结案连带处置、来源恢复），不算分析员的结论（见 disposition） */
  resolvedBy?: string | null
  closedInSiem: boolean
  siemRefs?: unknown
}

/**
 * 告警上记着的全部 Splunk 引用（每次触发一条，见 alert-normalize.ts SiemRef）。
 * 加列之前的老告警 siemRefs 是空数组，从 externalAlertId + rawPayload 还原。
 */
export function refsOf(alert: AlertRow): NotableRef[] {
  const stored = Array.isArray(alert.siemRefs) ? (alert.siemRefs as SiemRef[]) : []
  const refs = stored.length ? stored : legacySiemRefs(alert)
  return refs
    .filter((r) => r && typeof r === 'object' && (typeof r.sid === 'string' || typeof r.eventId === 'string'))
    .map((r) => {
      const at = typeof r.at === 'string' ? new Date(r.at) : null
      return {
        ...(typeof r.sid === 'string' ? { sid: r.sid } : {}),
        ...(typeof r.eventId === 'string' ? { eventId: r.eventId } : {}),
        ...(r.row && typeof r.row === 'object' ? { row: r.row as Record<string, unknown> } : {}),
        at: at && !isNaN(at.getTime()) ? at : alert.alertTime,
      }
    })
}

async function notablesOf(
  conn: ResolvedConnector,
  alert: AlertRow,
  signal?: AbortSignal
): Promise<{ notables: NotableState[]; missing: number } | null> {
  const refs = refsOf(alert)
  // 既没有 event_id 也认不出 sid：无从查起（null 与「查了没有」区分开）
  if (refs.length === 0) return null
  return findNotablesForRefs(conn, refs, signal)
}

async function esConnector(tenantId: string): Promise<{ conn: ResolvedConnector; cfg: ParsedSplunkConfig } | string> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { enableSiemSync: true } })
  if (!tenant?.enableSiemSync) return 'SIEM_SYNC_DISABLED'
  const conn = (await listEnabledConnectors(tenantId, 'SPLUNK')).find((c: ResolvedConnector) => readSplunkConfig(c.config)?.enterpriseSecurity)
  if (!conn) return 'NO_ES_CONNECTOR'
  return { conn, cfg: readSplunkConfig(conn.config)! }
}

const ALERT_SELECT = {
  id: true,
  externalAlertId: true,
  rawPayload: true,
  alertTime: true,
  status: true,
  resolvedBy: true,
  closedInSiem: true,
  siemRefs: true,
} as const

export async function syncTicketToSiem(job: SiemSyncJob, signal?: AbortSignal): Promise<SiemSyncResult> {
  const { tenantId, ticketId, from } = job
  const none = (skipped: string): SiemSyncResult => ({ skipped, alerts: 0, updated: 0, unmatched: 0, unchanged: 0, guarded: 0 })

  const es = await esConnector(tenantId)
  if (typeof es === 'string') return none(es)
  const { conn, cfg } = es

  const [ticket, alerts] = await Promise.all([
    prisma.ticket.findFirst({ where: { id: ticketId, tenantId }, select: { ticketNumber: true, status: true } }),
    prisma.alert.findMany({ where: { tenantId, ticketId, sourcePlatform: 'SPLUNK' }, select: ALERT_SELECT }),
  ])
  if (!ticket) return none('TICKET_NOT_FOUND')

  // 以工单**当前**状态为准，而不是入队时的目标状态。
  // why：VPN 中断时「处理中」那次回写排进重试，期间「已解决」先写成功；旧任务随后重试成功，
  // 把 notable 改回处理中 —— SignalDesk 已解决而 ES 显示处理中（联调实测）。按当前状态写，
  // 迟到的重试只会再写一遍最新状态（被「已是目标状态」跳过），顺序再乱也收敛到同一个结果。
  const to = ticket.status
  const stale = to !== job.to
  const status = esStatusFor(to, cfg.statusMap)
  if (!status) return none('STATUS_NOT_MAPPED')
  const terminal = TERMINAL.has(to)
  // 用来判断「notable 现在是不是终态」的兜底（ES 读不到 status_end 时）：本连接器映射出的结案状态
  const terminalEs = new Set([esStatusFor('RESOLVED', cfg.statusMap), esStatusFor('CLOSED', cfg.statusMap)].filter(Boolean))

  if (alerts.length === 0) return none('NO_SPLUNK_ALERTS')

  const comment = stale
    ? `SignalDesk ${ticket.ticketNumber}: 当前状态 ${to}（同步最新状态）`
    : `SignalDesk ${ticket.ticketNumber}: ${from} → ${to}`
  // 顺带认领（认领任务的兜底）：建单后的认领任务可能因 VPN 中断等重试耗尽而放弃，回写反正要
  // 碰这些 notable，负责人还不是 esOwner 的就在同一次 notable_update 里一起改掉。
  // 规则与认领任务相同：ES 那边别人结掉的 notable 不碰（见下面的保护）。
  const owner = cfg.esOwner ?? null
  const claimText = owner ? claimComment(ticket.ticketNumber, ticketLink(ticketId)) : ''
  const needsOwner = (n: NotableState) => !!owner && n.owner.toLowerCase() !== owner.toLowerCase()
  const endedOf = (n: NotableState) => n.ended ?? (n.status ? terminalEs.has(n.status) : null)

  const r: SiemSyncResult = { alerts: alerts.length, updated: 0, unmatched: 0, unchanged: 0, guarded: 0 }
  let claimed = 0
  for (const alert of alerts as AlertRow[]) {
    let error: string | null = null
    let reopened = false
    let closedByUs = false
    try {
      const found = await notablesOf(conn, alert, signal)
      if (!found || found.notables.length === 0) {
        r.unmatched++
        error = '在 ES 中找不到对应的 notable'
      } else {
        // 系统处置的告警（resolvedBy 是 system: 开头的标记：工单结案连带处置、来源恢复事件自动解决……）
        // 不是分析员标的，不写 disposition（保护 3）。按前缀判断：以后再加系统标记也不会漏
        const disposition =
          terminal && !isSystemResolver(alert.resolvedBy) ? esDispositionFor(alert.status, cfg.dispositionMap) : null
        const wantDisposition = disposition ? `disposition:${disposition}` : null
        const targets: NotableState[] = []
        const ownerOnly: NotableState[] = []
        for (const n of found.notables) {
          const ended = endedOf(n)
          // 保护：notable 已结（非结案流转时连「读不到状态」也算），而且不是 SignalDesk 结的
          // （closedInSiem=false）—— 是 ES 分析员自己结的，不去动它：
          //  - 非结案流转：不重开；
          //  - 结案流转：也不改。否则分析员的 Closed(5) 会被改成 Resolved(4)，本地还记成
          //    「SignalDesk 关的」，下次重开工单就把分析员结掉的 notable 翻出来（联调实测）。
          if (!alert.closedInSiem && (terminal ? ended === true : ended !== false)) {
            r.guarded++
            continue
          }
          if (n.status === status && (!wantDisposition || n.disposition === wantDisposition)) {
            r.unchanged++
            if (terminal) closedByUs = true
            if (needsOwner(n)) ownerOnly.push(n)
            continue
          }
          targets.push(n)
        }
        const groups: Array<[NotableState[], boolean]> = [
          [targets.filter(needsOwner), true],
          [targets.filter((n) => !needsOwner(n)), false],
        ]
        for (const [group, claim] of groups) {
          if (group.length === 0) continue
          const res = await updateNotables(conn, {
            eventIds: group.map((n) => n.eventId),
            status,
            ...(disposition ? { disposition } : {}),
            ...(claim ? { newOwner: owner! } : {}),
            comment: claim ? `${comment}\n${claimText}` : comment,
            signal,
          })
          r.updated += res.success
          if (claim) claimed += res.success
          if (res.failure > 0) error = `ES 回写部分失败：${res.failure} 条`
        }
        if (ownerOnly.length > 0) {
          const res = await updateNotables(conn, { eventIds: ownerOnly.map((n) => n.eventId), newOwner: owner!, comment: claimText, signal })
          claimed += res.success
        }
        if (terminal && targets.length > 0) closedByUs = true
        // 重开：我们关过的，改回了处理中；或者都已不是终态（有人在 ES 里先重开了）—— 本地标记跟着撤
        reopened = !terminal && alert.closedInSiem
      }
    } catch (err) {
      error = `ES 回写失败：${(err as Error).message}`.slice(0, 500)
      // 先把这条的错误记下，再抛给队列重试（其余告警下次重试会再跑；已是目标状态的会被去重跳过）
      await recordResult(alert.id, false, false, error)
      throw err
    }
    await recordResult(alert.id, closedByUs, reopened, error)
  }
  if (claimed > 0) r.claimed = claimed

  writeAuditLog({
    tenantId,
    userName: 'SignalDesk',
    type: 'TICKET_UPDATE',
    action: 'soc.siem.writeback',
    description:
      `${ticket.ticketNumber} 状态 ${from} → ${to} 回写 ES：更新 ${r.updated} 条 notable，${r.unchanged} 条已是目标状态，` +
      `${r.guarded} 条因非 SignalDesk 结案未重开，${r.unmatched} 条告警未找到对应 notable` +
      (claimed > 0 ? `；顺带认领 ${claimed} 条（负责人 ${owner}）` : ''),
    resourceType: 'Ticket',
    resourceId: ticketId,
    resourceName: ticket.ticketNumber,
  })
  return r
}

/** closedByUs：这次结案流转里至少有一条 notable 是 SignalDesk 结的（写成了或本来就是目标状态） */
async function recordResult(alertId: string, closedByUs: boolean, reopened: boolean, error: string | null): Promise<void> {
  const closed = closedByUs && !error
  await prisma.alert.update({
    where: { id: alertId },
    data: {
      // 报错文本来自 Splunk 的响应体，可能带 NUL
      siemCloseError: error === null ? null : stripNul(error),
      ...(closed ? { closedInSiem: true, closedInSiemAt: new Date() } : {}),
      // 重开：ES 那边已改回处理中，本地的「已在 SIEM 关闭」也要撤掉
      ...(reopened && !error ? { closedInSiem: false, closedInSiemAt: null } : {}),
    },
  })
}

// ================================================================
// 认领
// ================================================================

export interface SiemClaimJob {
  tenantId: string
  ticketId: string
}

export interface SiemClaimResult {
  skipped?: string
  claimed: number
  alreadyOwned: number
  /** 已是终态的 notable 不认领（ES 里已经有人结了） */
  ended: number
}

/** notable 还没写出来（关联搜索的告警动作先于 notable 落盘几秒）：抛给队列按退避重试 */
export class NotableNotReadyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NotableNotReadyError'
  }
}

/** 配了公网地址（WEBSITE_DOMAIN）才带链接；本机地址对 ES 分析员没用 */
export function ticketLink(ticketId: string, base = process.env.WEBSITE_DOMAIN): string | null {
  if (!base || !/^https?:\/\//i.test(base)) return null
  try {
    const host = new URL(base).hostname
    if (host === 'localhost' || host.startsWith('127.') || host === '[::1]') return null
  } catch {
    return null
  }
  return `${base.replace(/\/+$/, '')}/tickets/${encodeURIComponent(ticketId)}`
}

export function claimComment(ticketNumber: string, link: string | null): string {
  const text = serverLang() === 'zh' ? `[SignalDesk] 已由 ${ticketNumber} 接管` : `[SignalDesk] Taken over by ${ticketNumber}`
  return link ? `${text} ${link}` : text
}

/**
 * 建单后把对应的 notable 认领给连接器配置的 ES 用户（产品约定：关联了 SignalDesk 工单的
 * notable 归 SignalDesk，兄弟产品 Copilot 对这类 notable 只留言不改状态）。
 * 没配 esOwner 就不认领；已经归 esOwner 的跳过（重试不重复留言）；已是终态的不碰（SignalDesk
 * 自己结的除外）。工单下每条告警的每条引用（重复触发的 sid、event_id）都认领。
 * 有告警找不到 notable 时抛 NotableNotReadyError，由队列退避重试。
 */
export async function claimTicketNotables(job: SiemClaimJob, signal?: AbortSignal): Promise<SiemClaimResult> {
  const { tenantId, ticketId } = job
  const none = (skipped: string): SiemClaimResult => ({ skipped, claimed: 0, alreadyOwned: 0, ended: 0 })

  const es = await esConnector(tenantId)
  if (typeof es === 'string') return none(es)
  const { conn, cfg } = es
  if (!cfg.esOwner) return none('NO_ES_OWNER')
  const owner = cfg.esOwner

  const [ticket, alerts] = await Promise.all([
    prisma.ticket.findFirst({ where: { id: ticketId, tenantId }, select: { id: true, ticketNumber: true } }),
    prisma.alert.findMany({ where: { tenantId, ticketId, sourcePlatform: 'SPLUNK' }, select: ALERT_SELECT }),
  ])
  if (!ticket) return none('TICKET_NOT_FOUND')
  if (alerts.length === 0) return none('NO_SPLUNK_ALERTS')

  const r: SiemClaimResult = { claimed: 0, alreadyOwned: 0, ended: 0 }
  let missing = 0
  const comment = claimComment(ticket.ticketNumber, ticketLink(ticket.id))
  for (const alert of alerts as AlertRow[]) {
    const found = await notablesOf(conn, alert, signal)
    if (found === null) continue
    // 按引用计：去重进来的重复触发各带一个 sid，它的 notable 晚几秒才落盘
    missing += found.missing
    const targets = found.notables.filter((n) => {
      if (n.owner.toLowerCase() === owner.toLowerCase()) {
        r.alreadyOwned++
        return false
      }
      // 已结的不碰 —— 除非是 SignalDesk 自己结的（closedInSiem）：认领任务在建单 20 秒后才跑，
      // 工单可能已经被快速结案，这时 notable 仍该记在 SignalDesk 名下（联调实测负责人一直是 unassigned）
      if (n.ended === true && !alert.closedInSiem) {
        r.ended++
        return false
      }
      return true
    })
    if (targets.length) {
      const res = await updateNotables(conn, { eventIds: targets.map((n) => n.eventId), newOwner: owner, comment, signal })
      r.claimed += res.success
    }
  }
  if (r.claimed > 0) {
    writeAuditLog({
      tenantId,
      userName: 'SignalDesk',
      type: 'TICKET_UPDATE',
      action: 'soc.siem.claim',
      description: `${ticket.ticketNumber} 认领 ES notable ${r.claimed} 条（负责人 ${owner}）`,
      resourceType: 'Ticket',
      resourceId: ticketId,
      resourceName: ticket.ticketNumber,
    })
  }
  if (missing > 0) throw new NotableNotReadyError(`${missing} alert reference(s) have no notable yet`)
  return r
}

// ================================================================
// 队列
// ================================================================

export const SIEM_SYNC_QUEUE = 'soc-siem-sync'

/**
 * 认领任务：notable 在告警动作触发后几秒才落盘，先等 20 秒；找不到（或 Splunk 连不上）就按
 * 20s、40s、80s … 指数退避，共 11 次，最后一次间隔约 2.8 小时，累计约 5.7 小时才放弃 ——
 * 经 VPN 的 Splunk 断上一两个小时，认领也不会丢（原先约 10 分钟就放弃，断网稍长就永远 unassigned）。
 * 放弃之后还有兜底：每次状态回写都会顺带认领（syncTicketToSiem）。
 */
export const CLAIM_JOB_OPTIONS: JobsOptions = {
  delay: 20_000,
  attempts: 11,
  backoff: { type: 'exponential', delay: 20_000 },
}


let queue: Queue | null = null
let worker: Worker | null = null

function getQueue(): Queue {
  if (!queue) {
    queue = new JobQueue(SIEM_SYNC_QUEUE, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        // 经 VPN 的 Splunk 偶尔抖动：重试 5 次，最长间隔约 8 分钟
        attempts: 5,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: 200,
        removeOnFail: 500,
      },
    })
  }
  return queue
}

export async function enqueueSiemSync(job: SiemSyncJob): Promise<void> {
  await getQueue().add('writeback', job)
}

/**
 * 建单钩子 / 告警并入钩子：工单带 Splunk 告警时才入队，其余在任务里判（租户开关、ES 连接器、esOwner）。
 * debounce：告警并入已有工单时用。规则每分钟重复触发、风暴时同一张单会连续并入很多条，
 * 按「工单 + 分钟」给任务定 jobId，同一分钟里重复入队的被 BullMQ 忽略；认领任务本身按工单
 * 把所有告警的全部引用过一遍，一次就够。
 */
export async function enqueueSiemClaim(job: SiemClaimJob, opts: { debounce?: boolean } = {}): Promise<void> {
  const n = await prisma.alert.count({ where: { tenantId: job.tenantId, ticketId: job.ticketId, sourcePlatform: 'SPLUNK' } })
  if (n === 0) return
  // 告警并入已有工单时的防抖：同一张单只在「还没跑」的认领任务上合并。
  // why 不用固定 jobId：BullMQ 遇到已存在的 jobId（包括已完成、还留在 removeOnComplete 里的）
  // 会静默丢弃新任务 —— 联调实测同一分钟内第二条并入的告警因此永远没被认领。
  // deduplication 不设 ttl 是「简单模式」：去重键只在任务完成 / 失败之前有效，跑完就放行。
  const jobOpts = opts.debounce
    ? { ...CLAIM_JOB_OPTIONS, deduplication: { id: `claim-${job.ticketId}` } }
    : CLAIM_JOB_OPTIONS
  await getQueue().add('claim', job, jobOpts)
}

export function startSiemSyncWorker(): void {
  if (worker) return
  worker = trackWorker(
    new Worker(
      SIEM_SYNC_QUEUE,
      async (j) => (j.name === 'claim' ? claimTicketNotables(j.data as SiemClaimJob) : syncTicketToSiem(j.data as SiemSyncJob)),
      {
        connection: getRedisConnection(),
        // 同一张单的多次状态变化要按顺序落到 ES，串行
        concurrency: 1,
      }
    )
  )
  worker.on('failed', (j, err) => {
    logger.error(
      { job: j?.name, ticketId: (j?.data as SiemSyncJob | undefined)?.ticketId, attempt: j?.attemptsMade, err: err.message },
      j?.name === 'claim' ? '[SOC] ES notable 认领失败' : '[SOC] ES 回写失败'
    )
  })
  logger.info('[SOC] ES 回写 Worker 已启动')
}
