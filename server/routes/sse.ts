// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { auth, type AuthUser } from '../middleware/auth'
import { eventBus, type SseEvent } from '../lib/event-bus'
import { logger } from '../lib/logger'
import { prisma } from '../lib/prisma'
import { resolveTicketScope, ticketMatchesScope } from '../services/access-scope'
import { ticketVisibilityCache } from '../services/ticket-visibility-cache'
import { isReporter } from '../services/portal'
import type { AppEnv } from '../types'

/**
 * 可见范围不是 TENANT 的连接（报单人恒为 OWN，GROUP 模式下的分析师）下发什么。
 *
 * 事件总线按租户广播，工单与 SLA 事件的 payload 带工单号 / 标题 / 优先级 / 状态。
 * **默认拒绝**：只有白名单里的类型才下发，新加的事件类型对这类连接默认不推 ——
 * 原先只收窄 TICKET_* 前缀，SLA_WARNING / SLA_BREACHED 带着标题原样推给了报单人。
 *  - 工单类（TICKET_* / SLA_*）：只留 ticketId（批量事件留 bulk / count），再由调用方按可见范围过滤
 *  - NOTIFICATION：只是「站内信有变化」的刷新信号，payload 清空（站内信本身按人存、按人取）
 *  - 审批、告警压制、AI 配额：不含工单内容，内部人员照常收；报单人一律不收
 * 返回 null 表示不下发。
 */
const TICKET_EVENT = /^(TICKET_|SLA_)/
// ONCALL_CHANGED 的 payload 恒为空，只是「值班 / 呼叫 / 交接有变化」的刷新信号（services/oncall）
const STAFF_EVENTS = new Set(['APPROVAL_CREATED', 'APPROVAL_UPDATED', 'ALERT_SUPPRESSION_CHANGED', 'AI_QUOTA_EXCEEDED', 'ONCALL_CHANGED'])

export function eventForScopedConnection(event: SseEvent, reporter: boolean): SseEvent | null {
  if (TICKET_EVENT.test(event.type)) {
    const { ticketId, bulk, count } = event.payload
    return { type: event.type, payload: { ticketId, bulk, count } }
  }
  if (event.type === 'NOTIFICATION') return { type: event.type, payload: {} }
  if (!reporter && STAFF_EVENTS.has(event.type)) return event
  return null
}

/** 这些事件意味着负责人 / 负责组可能刚变过：判定可见性要用最新属性，不走缓存（按事件去重，每条最多查一次） */
const OWNERSHIP_EVENTS = new Set(['TICKET_ASSIGNED', 'TICKET_ESCALATED', 'TICKET_UPDATED'])

/**
 * 某个非全租户连接看不看得到这张单。属性走进程级共享缓存（ticket-visibility-cache.ts），
 * 判定在内存里做，与列表 / 详情的 where（scopeToTicketWhere）同一口径
 */
export async function scopedConnectionCanSee(
  conn: { tenantId: string; scope: 'OWN' | 'GROUP' | 'TENANT'; user: { userId: string; assignmentGroups?: string[] } },
  ticketId: string,
  event?: SseEvent
): Promise<boolean> {
  const attrs = await ticketVisibilityCache.get(ticketId, event && OWNERSHIP_EVENTS.has(event.type) ? event : undefined)
  return !!attrs && attrs.tenantId === conn.tenantId && !attrs.isDeleted && ticketMatchesScope(conn.scope, conn.user, attrs)
}

export const sseRoutes = new Hono<AppEnv>()

sseRoutes.use('*', auth())

/**
 * 每个用户的并发 SSE 连接上限。
 *
 * why:每条连接都持有一个 eventBus 监听器 + 一个 30s interval，而 EventBus 里
 * `setMaxListeners(0)` 把「监听器过多」的告警也关掉了 —— 泄漏时没有任何信号。
 * 正常场景一个用户最多开几个标签页，8 足够；超过就拒绝，不让单个账号把进程拖垮。
 */
const MAX_CONNECTIONS_PER_USER = Number(process.env.SSE_MAX_CONNECTIONS_PER_USER) || 8

/**
 * 单连接积压上限（事件条数）。
 *
 * why:ReadableStream 默认策略下 enqueue 永不阻塞也永不报错，慢客户端（挂起的
 * 标签页、断网但 TCP 未超时）会让事件无上限地堆在 Node 的写缓冲里。这里超过阈值
 * 直接断开：SSE 本来就靠客户端重连恢复，丢几条事件远好过把内存吃光。
 */
const MAX_PENDING_EVENTS = 256

const connectionsByUser = new Map<string, number>()

sseRoutes.get('/events', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const userId = user.userId

  // 连接建立时定一次范围；租户切换 GROUP/TENANT 后要重连才生效，可接受
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { ticketVisibility: true } })
  const scope = resolveTicketScope(user, tenant?.ticketVisibility)
  const fullScope = scope === 'TENANT'
  const reporter = isReporter(user)
  // 非 TENANT 范围：带 ticketId 的事件还要确认这张单他看得到，看不到的连 ticketId 都不推
  const conn = { tenantId, scope, user }

  const active = connectionsByUser.get(userId) ?? 0
  if (active >= MAX_CONNECTIONS_PER_USER) {
    throw new HTTPException(429, { message: '实时连接数已达上限，请关闭多余的页面' })
  }
  connectionsByUser.set(userId, active + 1)

  // 闭包变量：用于在 cancel 回调中执行清理
  let cleanup: (() => void) | null = null
  let released = false
  const release = () => {
    if (released) return
    released = true
    const n = (connectionsByUser.get(userId) ?? 1) - 1
    if (n > 0) connectionsByUser.set(userId, n)
    else connectionsByUser.delete(userId)
    cleanup?.()
  }

  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      let pending = 0

      const send = (data: string) => {
        try {
          controller.enqueue(encoder.encode(data))
          // desiredSize < 0 表示消费端跟不上；连续积压到阈值就主动断开。
          pending = (controller.desiredSize ?? 0) < 0 ? pending + 1 : 0
          if (pending > MAX_PENDING_EVENTS) {
            logger.warn({ userId, tenantId }, '[SSE] 客户端消费过慢，主动断开')
            release()
            controller.close()
          }
        } catch {
          // 流已关闭（enqueue 抛错时 cancel 未必会触发），这里兜底释放资源，
          // 否则 interval 与 eventBus 监听器会一直留着，成为静默泄漏。
          release()
        }
      }

      // 先注册监听与清理，再发首个事件：反过来的话首发失败会走 release()，
      // 而此时 cleanup 还是 null，随后创建的 interval 就永远不会被清掉。
      const deliver = async (event: SseEvent) => {
        // 值班呼叫只推被呼的那个人（不论可见范围），payload 只留 pageId —— 别人连「有人被呼了」都不该收到
        if (event.type === 'ONCALL_PAGE') {
          if (event.payload.userId !== userId) return
          return send(`data: ${JSON.stringify({ type: event.type, payload: { pageId: event.payload.pageId ?? null } })}\n\n`)
        }
        if (fullScope) return send(`data: ${JSON.stringify(event)}\n\n`)
        const out = eventForScopedConnection(event, reporter)
        if (!out) return
        const ticketId = out.payload.ticketId
        if (typeof ticketId === 'string' && !(await scopedConnectionCanSee(conn, ticketId, event))) return
        send(`data: ${JSON.stringify(out)}\n\n`)
      }
      const handler = (event: SseEvent) => {
        // 查可见性失败时宁可不推（安全方向）；前端还有轮询兜底
        deliver(event).catch((err) => logger.warn({ userId, err: (err as Error).message }, '[SSE] 事件可见性判定失败，已跳过'))
      }
      eventBus.on(tenantId, handler)

      // 每 30 秒发送 keepalive ping
      const pingInterval = setInterval(() => {
        send(`: ping\n\n`)
      }, 30_000)

      cleanup = () => {
        clearInterval(pingInterval)
        eventBus.off(tenantId, handler)
      }

      // 发送初始连接成功事件
      send(`data: ${JSON.stringify({ type: 'CONNECTED', payload: { tenantId } })}\n\n`)
    },
    cancel() {
      // 客户端断开连接时清理订阅和定时器
      release()
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no', // nginx 不缓冲
    },
  })
})
