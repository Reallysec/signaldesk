// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { tr } from '../lib/locale'
import type { Prisma } from '@prisma/client'
import { aiTriageQueue } from '../lib/queue'
import { prisma } from '../lib/prisma'
import { eventBus } from '../lib/event-bus'
import { autoAssignTicket } from './assignment'
import { logger } from '../lib/logger'
import { canTransition, isEnteringTerminal, TERMINAL_STATUSES, type TicketStatus } from './ticket-state-machine'
import { ACTIVE_ALERT_STATUSES, TICKET_CASCADE_RESOLVER } from './alert-status'
import { updateSlaMilestoneWithRule, diffSlaStatus, patchSlaStatus, type SlaStatus } from './sla'
import { recordTicketHandled, resolutionMinutes } from './user-metrics'
import { checkCloseAllowed } from './approval'
import { issueSurvey } from './survey'
import { triggerNotification } from './notification'
import { writeAuditLog } from './audit'
import { enqueueAutomation, buildTicketFacts } from './automation-events'
import { decideClosure } from './closure'

/**
 * 建单后的公共收尾：入队 AI 分诊 + 自动分派。
 *
 * why 收口成一个函数：此前只有 UI 手工建单入队分诊，告警转单 / Open API /
 * 邮件建单各自复制了一半链路（有的漏分诊、有的漏分派）。产品是告警驱动的，
 * 主路径反而没有分诊。五个建单点都调这一个，以后再加建单入口也不会漏。
 *
 * 两步都是 fire-and-forget：分诊与分派是增强能力，失败不能让建单请求 5xx。
 */
export async function afterTicketCreated(
  ticketId: string,
  tenantId: string,
  opts: {
    /** 默认 true。周期工单内容由模板写死，没什么可推断的，那条链路显式关掉省 token */
    triage?: boolean
    /** 默认 true。UI 建单已手动指定处置人时不再自动分派 */
    autoAssign?: boolean
  } = {}
): Promise<void> {
  if (opts.triage !== false) {
    // 重试策略用 queue 的 defaultJobOptions（3 次、指数退避 5s）；
    // 是否真的重试由 triageTicket 决定：只有瞬时错误才会 rethrow
    await aiTriageQueue
      .add('triage', { ticketId, tenantId })
      .catch((err) => logger.error({ err: err.message, ticketId }, '[Triage] 入队失败'))
  }

  const assigned =
    opts.autoAssign !== false
      ? autoAssignTicket(ticketId, tenantId).catch((err) =>
          logger.error({ err: err.message, ticketId }, '[Assignment] 自动分派失败')
        )
      : Promise.resolve()

  // 值班呼叫（P1/P2 等，按值班表配置）排在自动派工之后：派工定下负责组，才知道该呼哪张值班表。
  // 这里只入队（jobId 按工单定死）：告警风暴时建单链路上不能多一次排班查询和几路外发。
  // 动态 import 同 soc；入队自己吞错，这里再兜一层
  void assigned.then(() =>
    import('./oncall/paging')
      .then((m) => m.enqueueNewTicketPaging(tenantId, ticketId))
      .catch((err) => logger.error({ err: err.message, ticketId }, '[OnCall] 新工单呼叫入队失败'))
  )

  // AI 值班助手（话题通报、自动调查）。动态 import：soc 的子模块会反过来用到本文件
  import('./soc')
    .then((m) => m.socAfterTicketCreated(tenantId, ticketId))
    .catch((err) => logger.error({ err: err.message, ticketId }, '[SOC] 建单钩子失败'))
}

/**
 * 告警并入已有工单（指纹去重进已有告警、按实体关联归并）后调用：不建新单，
 * 但 AI 值班助手要知道（如认领这条告警带来的 ES notable）。不阻塞、不抛错。
 */
export function afterAlertLinked(tenantId: string, ticketId: string, alertId: string): void {
  import('./soc')
    .then((m) => m.socAfterAlertLinked(tenantId, ticketId, alertId))
    .catch((err) => logger.error({ err: err.message, ticketId, alertId }, '[SOC] 告警并入钩子失败'))
}

// ========== 状态流转 ==========

/** 谁在改状态：人（路由的 AuthUser）或系统（邮件回信重开、自动化），系统 userId 为 null */
/** 静默流转在时间线与审计描述末尾追加的说明 */
const silentNote = () => tr('（静默结案，未推送）', ' (closed silently, not pushed)')

export interface StatusActor {
  userId: string | null
  name: string
}

/** 状态流转只读到的那份工单快照：路由 loadTicketInScope 与邮件分支各自 select 出来 */
export interface StatusTicket {
  id: string
  ticketNumber: string
  title: string
  status: string
  priority: string
  assigneeId: string | null
  createdById: string | null
  customerId: string | null
  customerName: string | null
  createdAt: Date
  slaStatus: unknown
  [key: string]: unknown
}

export type ChangeStatusResult =
  | { ok: true }
  /** 状态机不允许 / 关单审批没过 / 乐观锁没抢到 / 人工关单没给结案码，reason 是给人看的中文 */
  | { ok: false; code: 'INVALID_TRANSITION' | 'CLOSE_BLOCKED' | 'CONFLICT' | 'CLOSURE_REQUIRED'; reason: string }

/** 关单时随状态一起提交的结案码与说明。系统路径可以不给（落 AUTO_CLOSED），也可以给 AUTO_RECOVERED 等系统码 */
export interface ClosureInput {
  code?: string | null
  note?: string | null
}

/** 乐观锁没抢到、要连同 inClaimTx 的写入一起回滚时在事务里抛出，事务外换回 CONFLICT */
class ClaimLost extends Error {}

/**
 * 工单状态流转的唯一入口：状态机校验 → 关单审批闸门 → SLA 里程碑 → 乐观锁写状态
 * → 时间线 + 绩效计数 → 满意度评价 → 通知 → 审计 / 自动化 / SSE。
 *
 * why 抽出来：此前这条链路内联在 routes/tickets.ts 的单条与批量两处，邮件回信要
 * 重开已结案工单时只能「只评论不重开」，再复制第三份就是三处漂移。
 * 不抛 HTTPException 而返回 code：调用方各自决定是 400 / 409 还是进 skipped。
 */
export async function changeTicketStatus(
  tenantId: string,
  actor: StatusActor,
  ticket: StatusTicket,
  status: TicketStatus,
  opts: {
    reason?: string
    bulk?: boolean
    closure?: ClosureInput
    /**
     * 操作来源，原样并进时间线与审计的 metadata（Telegram 群命令传 { source: 'telegram', chatId, messageId }）。
     * 网页端不传：没有来源标记的就是网页端
     */
    origin?: Record<string, unknown>
    /**
     * 在写状态的同一个事务里、条件更新之前执行（开放接口插幂等记录，见 services/open-status.ts）。
     * 它抛的错让整个事务回滚并原样抛给调用方；乐观锁没抢到时它写下的东西也一起回滚，返回 CONFLICT
     */
    inClaimTx?: (tx: Prisma.TransactionClient) => Promise<void>
    /**
     * 静默流转（开放接口 notify=false）：不推任何 Telegram 群（状态钩子带 silent，notifier 统一跳过；
     * 事件通知管线也跳过 TELEGRAM 渠道）。时间线与审计照写，并注明「静默结案，未推送」
     */
    silent?: boolean
    /** 预留：AI 直接改状态时传 'ai'（结案说明来源记为 ai） */
    actorKind?: 'ai'
  } = {}
): Promise<ChangeStatusResult> {
  if (!canTransition(ticket.status, status)) {
    return { ok: false, code: 'INVALID_TRANSITION', reason: `不允许从 ${ticket.status} 转换到 ${status}` }
  }

  // 结案码在任何写入之前判：人工关单没选码直接挡下，不留「已关闭但没有判定」的数据。
  // 系统 actor（userId 为空：自动化、告警恢复连带）不会因此失败，见 decideClosure
  const closure = decideClosure({
    to: status,
    isSystem: actor.userId === null,
    existingCode: (ticket.closureCode as string | null | undefined) ?? null,
    existingNote: (ticket.closureNote as string | null | undefined) ?? null,
    code: opts.closure?.code,
    note: opts.closure?.note,
  })
  if (!closure.ok) return { ok: false, code: 'CLOSURE_REQUIRED', reason: closure.reason }
  const closureCode = closure.kind === 'set' ? closure.code : null
  // 结案说明的来源跟着说明走，不跟本次操作人：这次给了新说明就记这次的来源；沿用旧说明（RESOLVED→CLOSED 不带说明）
  // 就沿用旧来源。客户群闭环通知据此决定要不要清洗（存量没有来源的按机器写的处理）
  const newNoteGiven = !!opts.closure?.note?.trim()
  const thisSource =
    opts.origin?.source === 'open_api' ? 'open_api' : opts.actorKind === 'ai' ? 'ai' : actor.userId ? 'user' : 'system'
  const closureNoteSource =
    closure.kind === 'set' && closure.note
      ? newNoteGiven
        ? thisSource
        : ((ticket as { closureNoteSource?: string | null }).closureNoteSource ?? null)
      : null

  // 关单审批闸门放在乐观锁之前：只读判断，抢不到锁的请求反正下一步会被挡掉
  if (status === 'CLOSED') {
    const blocked = await closeBlockReason(tenantId, ticket.id)
    if (blocked) return { ok: false, code: 'CLOSE_BLOCKED', reason: blocked }
  }

  let updatedSla: SlaStatus | undefined
  if (ticket.slaStatus) {
    updatedSla = await updateSlaMilestoneWithRule(
      tenantId,
      ticket.slaStatus as SlaStatus,
      ticket.status,
      status
    )
  }

  // 条件更新：把「读到的旧状态」写进 where 作乐观锁。canTransition 用的是读快照，
  // 读与写之间没有互斥，并发 8 个请求实测 6 个都能通过校验；加 status 条件后同一
  // 时刻只有一个能改。resolvedAt 与状态同一次写入：分开写会有「已 CLOSED 但
  // resolvedAt 还空着」的中间态被看板读到。slaStatus 只写本次变化的键（jsonb 合并）：
  // 巡检 worker 会往 breachedNodes 追加节点，整体回写会把它们抹掉。
  const enteringTerminal = isEnteringTerminal(ticket.status, status)
  const slaPatch = updatedSla ? diffSlaStatus(ticket.slaStatus as SlaStatus, updatedSla) : {}
  const claimed = await prisma.$transaction(async (tx) => {
    if (opts.inClaimTx) await opts.inClaimTx(tx)
    const res = await tx.ticket.updateMany({
      where: { id: ticket.id, tenantId, isDeleted: false, status: ticket.status as TicketStatus },
      data: {
        status,
        closedById: status === 'CLOSED' ? actor.userId : status === 'REOPENED' ? null : undefined,
        resolvedAt: enteringTerminal ? new Date() : status === 'REOPENED' ? null : undefined,
        ...(closure.kind === 'set'
          ? { closureCode: closure.code, closureNote: closure.note, closureNoteSource }
          : closure.clear
            ? { closureCode: null, closureNote: null, closureNoteSource: null }
            : {}),
      },
    })
    if (res.count > 0) {
      await patchSlaStatus(ticket.id, slaPatch, tx)
      // 人工判定记到这张单**最新一条**调查上，与 AI 结论配对（影子模式准确率的事实源）。
      // 同事务：结案成功而判定没记上，这张单就从一致率统计里悄悄消失了。
      // why 取最新一条（含 RUNNING）：若只挑已完成的，结案时恰好有一条在跑，判定就会配给更早的旧调查，
      // 拿旧结论和新判定比。写在 RUNNING 那条上，调查跑完只更新结论字段，humanVerdict 保留。
      // 排除 FAILED：它没有结论，配上去这张单就只能算「不可比」，白白丢掉前一条有结论的调查。
      // 进程崩溃留下的僵尸 RUNNING 可能被配上（verdict 为空、按不可比计），量极少，可以接受。
      // 只入队、worker 还没建行的那一瞬间配不上 —— 那份调查不在结案时的决策依据里，不配是对的。
      // RESOLVED → CLOSED 沿用原码时不重写：humanVerdictAt 是「判定落下的时刻」，统计按它落窗
      // 开放接口（外部自动分诊程序）给的结案码不配：humanVerdict 是衡量 AI 调查准确率的「人工基准」，
      // 拿另一台机器的结论当基准，一致率量的就是两台机器像不像，不是 AI 对不对。
      // 已知空档（有意不补）：开放接口先结案、值班人员随后用同一个码 /close 时 verdictChanged 为假，这张单不会配上判定、
      // 不进一致率；换了码则照常配。要补得记下「当前结案码是谁给的」（加列），等一致率口径要求更严时再做
      const verdictChanged = closure.kind === 'set' && closure.code !== (ticket.closureCode ?? null)
      if (closure.kind === 'set' && verdictChanged && opts.origin?.source !== 'open_api') {
        const inv = await tx.aiInvestigation.findFirst({
          where: { tenantId, ticketId: ticket.id, status: { in: ['DONE', 'BUDGET_EXHAUSTED', 'RUNNING'] } },
          orderBy: { startedAt: 'desc' },
          select: { id: true },
        })
        if (inv) {
          await tx.aiInvestigation.update({
            where: { id: inv.id },
            data: { humanVerdict: closure.code, humanVerdictAt: new Date() },
          })
        }
      }
      // 重开 = 原判定被推翻：清掉配过的人工判定，否则重开期间它还在一致率里算数，
      // 再次结案又会配到（可能是另一条）调查上，同一张单被计两次
      if (closure.kind === 'none' && closure.clear) {
        await tx.aiInvestigation.updateMany({
          where: { tenantId, ticketId: ticket.id, humanVerdict: { not: null } },
          data: { humanVerdict: null, humanVerdictAt: null },
        })
      }
      // 结案连带处置名下仍活跃的告警，与状态同事务。
      // why：告警去重只认活跃告警，告警不跟着结案的话，结案后同指纹再次触发只会给挂着
      // 已结案工单的旧告警加计数 —— 不建新单、不发通知，复发被静默吞掉。
      // 只动活跃态：分析员标的 FALSE_POSITIVE / RESOLVED / CLOSED 保持原样；SIEM 回写字段
      // （closedInSiem 等）不碰；resolvedBy 记系统标记，重开时据此只翻回这一批
      if (TERMINAL_STATUSES.includes(status)) {
        await tx.alert.updateMany({
          where: { tenantId, ticketId: ticket.id, status: { in: [...ACTIVE_ALERT_STATUSES] } },
          data: { status: 'RESOLVED', resolvedAt: new Date(), resolvedBy: TICKET_CASCADE_RESOLVER },
        })
      }
    }
    // 没抢到锁而 inClaimTx 写过东西：抛出去让它一起回滚。不带 inClaimTx 时事务里什么都没写，照常返回
    if (res.count === 0 && opts.inClaimTx) throw new ClaimLost()
    return res
  }).catch((e: unknown) => {
    if (e instanceof ClaimLost) return { count: 0 }
    throw e
  })
  if (claimed.count === 0) {
    return { ok: false, code: 'CONFLICT', reason: '工单状态已被其他人变更，请刷新后重试' }
  }

  if (status === 'REOPENED') await reactivateCascadedAlerts(tenantId, ticket.id)

  // 时间线与绩效计数同事务：计数漏写没有补偿任务，时间线成功而计数失败就永远对不上账
  const label = `${opts.bulk ? tr('批量状态变更', 'Bulk status change') : tr('状态变更', 'Status changed')}: ${ticket.status} → ${status}`
  // 结案说明也进描述：时间线界面只渲染 description，放在 metadata 里人看不到
  const closureLabel = closureCode
    ? ` [${tr('结案码', 'Closure code')}: ${closureCode}]${closure.kind === 'set' && closure.note ? ` ${tr('结案说明', 'Closure note')}: ${closure.note}` : ''}`
    : ''
  // 静默流转在时间线与审计里写明：群里看不到这次结案，回头查的人要知道是有意不推的
  const silentLabel = opts.silent ? silentNote() : ''
  await prisma.$transaction([
    prisma.ticketTimeline.create({
      data: {
        ticketId: ticket.id,
        action: 'STATUS_CHANGED',
        description: `${label}${closureLabel}${opts.reason ? ` (${opts.reason})` : ''}${silentLabel}`,
        performedById: actor.userId,
        performedByName: actor.name,
        metadata: {
          from: ticket.status,
          to: status,
          reason: opts.reason ?? null,
          ...(opts.bulk ? { bulk: true } : {}),
          ...(closure.kind === 'set' ? { closureCode: closure.code, closureNote: closure.note } : {}),
          ...opts.origin,
          ...(opts.silent ? { silent: true } : {}),
        },
      },
    }),
    ...(ticket.assigneeId && enteringTerminal
      ? [recordTicketHandled(tenantId, ticket.assigneeId, resolutionMinutes(ticket.createdAt, new Date()))]
      : []),
  ])

  // 结案满意度：进终态时发出（RESOLVED 与直接 CLOSED 都算，RESOLVED→CLOSED 不发第二份）。
  // 必须 await 且排在通知之前：结案邮件要读这条记录才能放评分链接。失败吞掉，
  // 评价发不出去不该让状态流转整个失败。
  if (enteringTerminal) {
    await issueSurvey(tenantId, ticket).catch(() => null)
  }

  if (status === 'RESOLVED') {
    triggerNotification('TICKET_RESOLVED', {
      id: ticket.id,
      tenantId,
      ticketNumber: ticket.ticketNumber,
      title: ticket.title,
      priority: ticket.priority,
      status,
      assigneeId: ticket.assigneeId,
      assigneeName: null,
      createdById: ticket.createdById,
      actorId: actor.userId ?? undefined,
    }, opts.silent ? { skipChat: true } : undefined)
  }

  writeAuditLog({
    tenantId,
    userId: actor.userId ?? undefined,
    userName: actor.name,
    type: 'TICKET_STATUS',
    action: label,
    description: `工单 ${ticket.ticketNumber} 状态变更${closureLabel}${opts.reason ? `: ${opts.reason}` : ''}${silentLabel}`,
    resourceType: 'Ticket',
    resourceId: ticket.id,
    resourceName: ticket.ticketNumber,
    ...(opts.origin || opts.silent ? { metadata: { ...opts.origin, ...(opts.silent ? { silent: true } : {}) } } : {}),
  })

  // 自动化规则：facts 带 fromStatus / toStatus，规则的 triggerConfig 与条件求值都用得到
  enqueueAutomation({
    tenantId,
    trigger: 'TICKET_STATUS_CHANGED',
    entityType: 'TICKET',
    entityId: ticket.id,
    facts: {
      ...buildTicketFacts({ ...ticket, status }),
      fromStatus: ticket.status,
      toStatus: status,
      // 静默流转：自动化规则里发 TELEGRAM 的动作据此跳过（ee/services/automation.ts execSendNotification）
      ...(opts.silent ? { silent: true } : {}),
    },
    depth: 0,
  })

  // AI 值班助手（话题内通报、SIEM 回写、关闭话题）
  import('./soc')
    .then((m) =>
      m.socAfterTicketStatusChanged(tenantId, ticket.id, ticket.status, status, {
        actorUserId: actor.userId,
        actorName: actor.name,
        actorSource: typeof opts.origin?.source === 'string' ? opts.origin.source : null,
        reason: opts.reason ?? null,
        closureCode,
        closureNote: closure.kind === 'set' ? closure.note : null,
        ...(opts.silent ? { silent: true } : {}),
        closureNoteSource,
      })
    )
    .catch((err) => logger.error({ err: err.message, ticketId: ticket.id }, '[SOC] 状态钩子失败'))

  // SSE 无条件推：转 RESOLVED 才发邮件 / 站内信，但任何状态变化都要刷新别人的看板
  eventBus.emit(tenantId, {
    type: 'TICKET_STATUS_CHANGED',
    payload: { ticketId: ticket.id, ticketNumber: ticket.ticketNumber, from: ticket.status, to: status, priority: ticket.priority },
  })

  return { ok: true }
}

/**
 * 工单重开：把结案时连带处置的告警翻回 NEW，同指纹的后续触发重新并进这张单。
 *
 * 只翻 resolvedBy = TICKET_CASCADE_RESOLVER 的那批，分析员亲手处置的不动。
 * 同指纹已有活跃告警的跳过 —— 那是结案后再次触发、已另建新单的，部分唯一索引也不允许
 * 两条活跃；同一张单里同指纹有多条时只翻最近的一条。
 * 尽力而为、不进状态事务：与 webhook 新建告警并发时仍可能撞索引，失败只记日志 ——
 * 告警留在已处置，之后的触发会建新单并关联到这张单，不会丢。
 */
async function reactivateCascadedAlerts(tenantId: string, ticketId: string): Promise<void> {
  await prisma.$executeRaw`
    UPDATE "Alert" SET "status" = 'NEW', "resolvedAt" = NULL, "resolvedBy" = NULL, "updatedAt" = NOW()
    WHERE "tenantId" = ${tenantId} AND "id" IN (
      SELECT DISTINCT ON (x."fingerprint") x."id" FROM "Alert" x
      WHERE x."tenantId" = ${tenantId} AND x."ticketId" = ${ticketId}
        AND x."status" = 'RESOLVED' AND x."resolvedBy" = ${TICKET_CASCADE_RESOLVER}
        AND NOT EXISTS (
          SELECT 1 FROM "Alert" y
          WHERE y."tenantId" = x."tenantId" AND y."fingerprint" = x."fingerprint"
            AND y."status" NOT IN ('RESOLVED', 'CLOSED', 'FALSE_POSITIVE')
        )
      ORDER BY x."fingerprint", x."lastOccurrence" DESC NULLS LAST, x."alertTime" DESC
    )`.catch((err: Error) =>
    logger.error({ err: err.message, ticketId }, '[Ticket] 重开时恢复告警失败')
  )
}

/** 关单审批闸门被拦下的原因（中文，给人看）；null 表示可以关 */
export async function closeBlockReason(tenantId: string, ticketId: string): Promise<string | null> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { requireCloseApproval: true },
  })
  const reason = await checkCloseAllowed(tenantId, ticketId, tenant?.requireCloseApproval ?? false)
  if (reason === 'PENDING_APPROVAL') return '关单审批尚未完成'
  if (reason === 'APPROVAL_REQUIRED') return '本租户要求关单必须先通过审批'
  return null
}
