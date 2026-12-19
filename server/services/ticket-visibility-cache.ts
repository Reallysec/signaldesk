// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * SSE 用的工单「可见性属性」缓存：进程级、按 ticketId 共享。
 *
 * why：非全租户范围的连接（报单人、GROUP 分析师）每收到一条带 ticketId 的事件都要判断看不看得到。
 * 原先每个连接各查一次库，告警风暴时是「事件数 × 连接数」次查询，能把连接池打满。
 * 改为：每张单的可见性属性（租户、是否删除、创建人、负责人、负责组）全进程只查一次、缓存 30 秒，
 * 并发同一 ticketId 的查询合并成同一个 Promise；各连接在内存里按自己的范围判定
 * （access-scope.ts ticketMatchesScope，与 scopeToTicketWhere 同一口径，有对照测试）。
 *
 * 归属可能变化的事件（改派、升级、工单更新）要拿最新属性：按事件对象去重 —— 同一条事件在本进程
 * 分发给所有连接时是同一个对象，所以不管多少连接，每条事件最多查一次库。
 */
import { prisma } from '../lib/prisma'
import type { TicketScopeAttrs } from './access-scope'

export interface TicketVisibilityAttrs extends TicketScopeAttrs {
  tenantId: string
  isDeleted: boolean
}

type Fetcher = (ticketId: string) => Promise<TicketVisibilityAttrs | null>

export class TicketVisibilityCache {
  private entries = new Map<string, { attrs: TicketVisibilityAttrs | null; at: number }>()
  private inflight = new Map<string, Promise<TicketVisibilityAttrs | null>>()
  private perEvent = new WeakMap<object, Map<string, Promise<TicketVisibilityAttrs | null>>>()

  constructor(
    private readonly fetch: Fetcher,
    private readonly opts: { ttlMs: number; max: number; now?: () => number } = { ttlMs: 30_000, max: 5000 }
  ) {}

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now()
  }

  /**
   * 取某张单的可见性属性。fresh 传事件对象时，跳过缓存取最新值（同一事件对象只查一次），
   * 并刷新缓存；不传时 TTL 内走缓存。不存在的工单返回 null（同样缓存，防止反复查）。
   */
  get(ticketId: string, fresh?: object): Promise<TicketVisibilityAttrs | null> {
    if (fresh) {
      let byTicket = this.perEvent.get(fresh)
      if (!byTicket) {
        byTicket = new Map()
        this.perEvent.set(fresh, byTicket)
      }
      const pending = byTicket.get(ticketId)
      if (pending) return pending
      const p = this.load(ticketId)
      byTicket.set(ticketId, p)
      return p
    }
    const hit = this.entries.get(ticketId)
    if (hit && this.now() - hit.at < this.opts.ttlMs) {
      // LRU：命中的挪到最后
      this.entries.delete(ticketId)
      this.entries.set(ticketId, hit)
      return Promise.resolve(hit.attrs)
    }
    const pending = this.inflight.get(ticketId)
    if (pending) return pending
    return this.load(ticketId)
  }

  private load(ticketId: string): Promise<TicketVisibilityAttrs | null> {
    const p = this.fetch(ticketId)
      .then((attrs) => {
        this.entries.delete(ticketId)
        this.entries.set(ticketId, { attrs, at: this.now() })
        while (this.entries.size > this.opts.max) {
          const oldest = this.entries.keys().next().value as string
          this.entries.delete(oldest)
        }
        return attrs
      })
      .finally(() => {
        if (this.inflight.get(ticketId) === p) this.inflight.delete(ticketId)
      })
    this.inflight.set(ticketId, p)
    return p
  }

  /** 主动失效（工单属性在别处被改了、又没有对应事件时用） */
  invalidate(ticketId: string): void {
    this.entries.delete(ticketId)
  }
}

export const ticketVisibilityCache = new TicketVisibilityCache((ticketId) =>
  prisma.ticket.findUnique({
    where: { id: ticketId },
    select: { tenantId: true, isDeleted: true, createdById: true, assigneeId: true, assignmentGroup: true },
  })
)
