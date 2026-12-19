// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 开放接口：改工单状态（POST /api/open/tickets/:idOrNumber/status，作用域 tickets:update）。
 *
 * 场景：客户的 SOC 自动分诊程序跑在客户 Splunk 主机上，只能出站，分诊完要把工单转「处理中」或「已解决」
 * 并写下处置说明。一把这样的 Key 能动整个租户的工单，所以能力收得很紧：
 *   - 只能转 IN_PROGRESS / RESOLVED；关单（CLOSED）、重开（REOPENED）仍由真人在 Telegram 值班群里用命令做
 *   - 转 RESOLVED 必须给人工结案码与说明，不收 AUTO_*：外部程序的判定要和人工判定一样进准确率统计，
 *     不能借系统码绕过
 *   - 不提供删单、改处理人
 * 一律走 changeTicketStatus：状态机、乐观锁、结案连带处置告警、通知、自动化与 Telegram 状态通报都不另写一份。
 *
 * 幂等（同步程序会重试）：复用写评论的 OpenCommentRequest，dedupKey 加 "status:" 前缀与评论的键分开。
 */
import { prisma } from '../lib/prisma'
import { changeTicketStatus, type StatusTicket } from './ticket-lifecycle'
import { apiAuthorName, isUniqueViolation, type OpenError } from './open-comments'
import type { HumanClosureCodeValue } from '../domain/enums'

export const OPEN_STATUS_TARGETS = ['IN_PROGRESS', 'RESOLVED'] as const
export type OpenStatusTarget = (typeof OPEN_STATUS_TARGETS)[number]
export const OPEN_STATUS_OPERATOR_MAX = 64

export interface OpenStatusInput {
  tenantId: string
  apiKeyId: string
  apiKeyName: string
  idOrNumber: string
  status: OpenStatusTarget
  /** 转 RESOLVED 时必填（路由层校验），只会是人工码 */
  closureCode?: HumanClosureCodeValue
  closureNote?: string
  operatorName?: string
  sourceRef?: string
  idempotencyKey?: string
  /**
   * 是否推 Telegram 群，默认 true。false = 静默流转（批量结案不刷屏）：两类群都不推，
   * 只写审计与时间线并注明「静默结案，未推送」
   */
  notify?: boolean
}

export type OpenStatusResult =
  | {
      ok: true
      ticketId: string
      ticketNumber: string
      /** 这次请求（重放时是第一次请求）的结果状态 */
      status: string
      closureCode: string | null
      /**
       * 工单此刻的状态。重放时 status 是第一次的结果，工单之后可能已被重开、关闭：调用方要以它为准，
       * 只看 status 会把一次旧的成功当成「现在已解决」
       */
      currentStatus: string
      duplicate: boolean
    }
  | OpenError

const err = (status: 404 | 409, code: string, message: string): OpenError => ({ ok: false, status, code, message })

/**
 * 去重键。Idempotency-Key 是「这一次请求」的标识，原样用；sourceRef 是外部事件的引用（如 Splunk notable id），
 * 同一个事件先转处理中、再转已解决是正常流程，所以把目标状态拼进键里 —— 否则第二步会被当成第一步的重放，
 * 返回 duplicate 而工单根本没结案
 */
function dedupKeyOf(input: OpenStatusInput): string | null {
  if (input.idempotencyKey) return `status:idem:${input.idempotencyKey}`
  if (input.sourceRef) return `status:ref:${input.status}:${input.sourceRef}`
  return null
}

async function replayOf(
  tenantId: string,
  apiKeyId: string,
  dedupKey: string,
  ticket: { id: string; ticketNumber: string },
  status: string
): Promise<OpenStatusResult | null> {
  const prev = await prisma.openCommentRequest.findUnique({
    where: { apiKeyId_dedupKey: { apiKeyId, dedupKey } },
    select: { ticketId: true, toStatus: true, closureCode: true },
  })
  if (!prev) return null
  // 同一个幂等键换了单、或换了目标状态：多半是客户端拼键的 bug，按重放返回只会让它以为改成了
  if (prev.ticketId !== ticket.id) return err(409, 'IDEMPOTENCY_KEY_REUSED', '该幂等键已用于另一张工单')
  if (prev.toStatus !== status) return err(409, 'IDEMPOTENCY_KEY_REUSED', '该幂等键已用于另一个目标状态')
  // 现读：开头读到的工单可能早于并发的第一个请求提交，拿它当 currentStatus 会说成「还没改」
  const now = await prisma.ticket.findFirst({ where: { id: ticket.id, tenantId }, select: { status: true } })
  return {
    ok: true,
    ticketId: ticket.id,
    ticketNumber: ticket.ticketNumber,
    status: prev.toStatus,
    closureCode: prev.closureCode,
    currentStatus: now?.status ?? prev.toStatus,
    duplicate: true,
  }
}

export async function changeOpenTicketStatus(input: OpenStatusInput): Promise<OpenStatusResult> {
  const { tenantId, apiKeyId } = input
  // 整行读出：changeTicketStatus 的自动化 facts、满意度评价都要用到工单的其他字段（与网页端 loadTicketInScope 一致）
  const ticket = await prisma.ticket.findFirst({
    where: { tenantId, isDeleted: false, OR: [{ id: input.idOrNumber }, { ticketNumber: input.idOrNumber }] },
  })
  if (!ticket) return err(404, 'TICKET_NOT_FOUND', '工单不存在')

  const dedupKey = dedupKeyOf(input)
  // 重放先于「已是目标状态」判：第一次成功后工单就已经是目标状态了，重试要拿到 duplicate 而不是 409
  if (dedupKey) {
    const replay = await replayOf(tenantId, apiKeyId, dedupKey, ticket, input.status)
    if (replay) return replay
  }
  // 不静默成功：调用方以为自己改了状态，其实是别人（或它自己上一轮没带幂等键的请求）改的
  if (ticket.status === input.status) {
    return err(409, 'ALREADY_IN_STATUS', `工单已经是 ${input.status}`)
  }

  const actorName = apiAuthorName(input.operatorName, input.apiKeyName)
  const closureCode = input.status === 'RESOLVED' ? (input.closureCode ?? null) : null

  /*
   * 幂等记录与状态变更放在同一个事务里（changeTicketStatus 的 inClaimTx，在条件更新之前插）：
   *  - 同键并发：后到的请求在唯一索引上等先到的提交，然后撞 P2002，连同它的状态写入整体回滚，按重放返回
   *  - 乐观锁没抢到：幂等记录跟着回滚，客户端重试不会拿到一个「其实没改成」的 duplicate
   *  - 进程在提交前崩溃：两样都没落库，重试照常执行
   * 剩下的窗口与写评论相同：事务提交后、时间线 / 审计 / 通知 / 群通报做完之前崩溃，重试命中幂等记录直接返回
   * duplicate，这次流转就缺时间线和通报。状态本身是对的；窗口只有几次写库，理由同 open-comments.ts 的审查 L2
   */
  let r: Awaited<ReturnType<typeof changeTicketStatus>>
  try {
    r = await changeTicketStatus(
      tenantId,
      // userId 为空：没有对应的平台用户。结案码已在路由层限定为人工码且必填，不会落到系统兜底的 AUTO_CLOSED
      { userId: null, name: actorName },
      ticket as unknown as StatusTicket,
      input.status,
      {
        ...(input.status === 'RESOLVED' ? { closure: { code: input.closureCode, note: input.closureNote } } : {}),
        origin: { source: 'open_api', apiKeyId, ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}) },
        ...(input.notify === false ? { silent: true } : {}),
        ...(dedupKey
          ? {
              inClaimTx: async (tx) => {
                await tx.openCommentRequest.create({
                  data: { tenantId, apiKeyId, dedupKey, ticketId: ticket.id, commentId: '', toStatus: input.status, closureCode },
                })
              },
            }
          : {}),
      }
    )
  } catch (e) {
    if (dedupKey && isUniqueViolation(e)) {
      const replay = await replayOf(tenantId, apiKeyId, dedupKey, ticket, input.status)
      if (replay) return replay
    }
    throw e
  }

  if (!r.ok) {
    if (r.code === 'CONFLICT') return err(409, 'CONFLICT', r.reason)
    if (r.code === 'INVALID_TRANSITION') return err(409, 'INVALID_TRANSITION', r.reason)
    // CLOSE_BLOCKED（只有转 CLOSED 才会）、CLOSURE_REQUIRED（路由层已挡）按理到不了这里；到了也不吞成 200
    return err(409, r.code, r.reason)
  }
  return {
    ok: true,
    ticketId: ticket.id,
    ticketNumber: ticket.ticketNumber,
    status: input.status,
    closureCode,
    currentStatus: input.status,
    duplicate: false,
  }
}
