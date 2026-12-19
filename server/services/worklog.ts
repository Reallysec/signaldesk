// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { prisma } from '../lib/prisma'

/**
 * 工单工时记录。
 *
 * why 单条上限 24 小时：工时是报表和成本口径的输入，一次手滑把 30 分钟敲成
 * 3000 分钟，整月的人均工时就直接报废，而且没人会去核对一个「看起来很大」的
 * 数字来源。跨天的工作本来就该拆成多条（每条有自己的 workedAt），所以这个上限
 * 不会挡住任何真实场景。
 */
export const WORKLOG_MAX_MINUTES = 1440

/** 工时归属人 —— 冗余存名字，人销号后历史工时仍要能出报表 */
export interface WorklogAuthor {
  userId: string
  userName: string
}

/** 某工单的工时明细 + 合计。合计在库里算，不在前端把分页后的几条加起来。 */
export async function listTicketWorklogs(tenantId: string, ticketId: string) {
  const [items, agg] = await Promise.all([
    prisma.ticketWorklog.findMany({
      where: { tenantId, ticketId },
      orderBy: { workedAt: 'desc' },
    }),
    prisma.ticketWorklog.aggregate({
      where: { tenantId, ticketId },
      _sum: { minutes: true },
    }),
  ])
  return { items, totalMinutes: agg._sum.minutes ?? 0 }
}

export async function createWorklog(input: {
  tenantId: string
  ticketId: string
  author: WorklogAuthor
  minutes: number
  note?: string | null
  workedAt: Date
}) {
  return prisma.ticketWorklog.create({
    data: {
      tenantId: input.tenantId,
      ticketId: input.ticketId,
      userId: input.author.userId,
      userName: input.author.userName,
      minutes: input.minutes,
      note: input.note ?? null,
      workedAt: input.workedAt,
    },
  })
}

/**
 * 取一条工时 —— 路由拿它做「是不是自己登记的」判断，所以必须同时钉住
 * tenantId 和 ticketId：只按 id 查的话，URL 里的 :id 就形同虚设。
 */
export async function findWorklog(tenantId: string, ticketId: string, worklogId: string) {
  return prisma.ticketWorklog.findFirst({ where: { id: worklogId, tenantId, ticketId } })
}

export async function updateWorklog(
  tenantId: string,
  worklogId: string,
  data: { minutes?: number; note?: string | null; workedAt?: Date }
) {
  // updateMany + tenantId：update({ where: { id } }) 会绕过租户过滤
  await prisma.ticketWorklog.updateMany({ where: { id: worklogId, tenantId }, data })
  return prisma.ticketWorklog.findFirst({ where: { id: worklogId, tenantId } })
}

export async function deleteWorklog(tenantId: string, worklogId: string) {
  await prisma.ticketWorklog.deleteMany({ where: { id: worklogId, tenantId } })
}

export interface WorklogSummary {
  totalMinutes: number
  byUser: Array<{ userId: string; userName: string; minutes: number }>
}

/**
 * 按人聚合一个时间窗内的工时（报表用）。
 *
 * 窗口按 workedAt 而不是 createdAt：允许补录是这张表的前提，用录入时间算的话
 * 周一补录上周五的工时会落进错误的周报里。
 */
export async function summarizeWorklog(
  tenantId: string,
  start: Date,
  end: Date,
  // 查看者的工单可见范围（access-scope 的 where 片段）；缺省/空对象 = 全租户
  ticketScopeWhere?: Record<string, unknown>
): Promise<WorklogSummary> {
  const hasScope = ticketScopeWhere && Object.keys(ticketScopeWhere).length > 0
  const rows = await prisma.ticketWorklog.groupBy({
    by: ['userId', 'userName'],
    where: {
      tenantId,
      workedAt: { gte: start, lte: end },
      ...(hasScope ? { ticket: ticketScopeWhere } : {}),
    },
    _sum: { minutes: true },
    orderBy: { _sum: { minutes: 'desc' } },
  })

  // 名字是冗余列，同一个人改过名就会分裂成两行 —— 按 userId 合并回一行，
  // 显示名取工时最多的那条（rows 已按分钟数降序）。
  const merged = new Map<string, { userId: string; userName: string; minutes: number }>()
  for (const r of rows) {
    const hit = merged.get(r.userId)
    if (hit) hit.minutes += r._sum.minutes ?? 0
    else merged.set(r.userId, { userId: r.userId, userName: r.userName, minutes: r._sum.minutes ?? 0 })
  }

  const byUser = [...merged.values()].sort((a, b) => b.minutes - a.minutes)
  return { totalMinutes: byUser.reduce((n, u) => n + u.minutes, 0), byUser }
}
