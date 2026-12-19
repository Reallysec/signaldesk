// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 处理人绩效指标 —— 真实数据来源。
 *
 * why 单独收口：totalTicketsHandled / avgResolutionTimeMinutes 历史上只有种子脚本
 * 写过随机值，运行时任何路径都不更新，API 却把它们原样返回。真实环境里恒为 0 / 0，
 * 而 slaComplianceRate 默认 100 —— 一个刚建好的账号会显示「满分达标率」，
 * 越是没干过活的人看起来越优秀。把写入收在一处，免得每个改状态的入口各写一遍、
 * 各漏一处。
 *
 * why slaComplianceRate 不落列：达标率是派生量，只要有一条路径漏更新就会永久漂
 * （currentWip 已经用一整列演示过这个后果）。SlaBreach 表本来就按 assigneeId 归档，
 * 查询时实时算一次，比再养一个冗余列可靠。
 */

import { prisma } from '../lib/prisma'

/**
 * 构造「记一次已处理工单」的更新操作 —— 返回未 await 的 PrismaPromise，
 * 由调用方放进 $transaction 与状态流转的时间线写入同批提交。
 *
 * why 用一条 SQL 而不是「读出来算好再写回」：滚动均值要拿旧的 count 当权重，
 * 分成读写两步时两个并发结案会互相覆盖，均值直接失真。Postgres 在同一条 UPDATE
 * 里对所有赋值表达式都取行的旧值求值，天然拿到一致的 (avg, count) 组合。
 */
export function recordTicketHandled(
  tenantId: string,
  assigneeId: string,
  resolutionMinutes: number
) {
  const minutes = Number.isFinite(resolutionMinutes) ? Math.max(0, resolutionMinutes) : 0
  return prisma.$executeRaw`
    UPDATE "User"
    SET "avgResolutionTimeMinutes" =
          ("avgResolutionTimeMinutes" * "totalTicketsHandled" + ${minutes}::double precision)
          / ("totalTicketsHandled" + 1),
        "totalTicketsHandled" = "totalTicketsHandled" + 1
    WHERE "id" = ${assigneeId} AND "tenantId" = ${tenantId}
  `
}

/** 工单从创建到结案的耗时（分钟），负数按 0 处理（时钟回拨/脏数据）。 */
export function resolutionMinutes(createdAt: Date, handledAt: Date): number {
  return Math.max(0, (handledAt.getTime() - createdAt.getTime()) / 60_000)
}

/**
 * 达标率 = (已处理 − 违约) / 已处理。
 *
 * why 返回 null 而不是 100：没处理过工单的人没有达标率可言，用 100 填充等于
 * 给新账号发满分。前端应把 null 显示成「—」。
 */
export function computeComplianceRate(handled: number, breached: number): number | null {
  if (handled <= 0) return null
  const ok = Math.max(0, handled - breached)
  return Math.round((ok / handled) * 1000) / 10
}

/**
 * 按处理人实时派生 SLA 达标率。
 *
 * why distinct 到 (assigneeId, ticketId)：一张工单可能在 firstResponse 和 resolve
 * 两个节点各违约一次，按行数算会把同一张单子记两次，达标率能被压到负数。
 */
export async function getSlaComplianceRates(
  tenantId: string,
  users: Array<{ id: string; totalTicketsHandled: number }>
): Promise<Map<string, number | null>> {
  const result = new Map<string, number | null>()
  if (users.length === 0) return result

  const rows = await prisma.slaBreach.findMany({
    where: { tenantId, assigneeId: { in: users.map((u) => u.id) } },
    select: { assigneeId: true, ticketId: true },
    distinct: ['assigneeId', 'ticketId'],
  })

  const breachedByUser = new Map<string, number>()
  for (const r of rows) {
    if (!r.assigneeId) continue
    breachedByUser.set(r.assigneeId, (breachedByUser.get(r.assigneeId) ?? 0) + 1)
  }

  for (const u of users) {
    result.set(u.id, computeComplianceRate(u.totalTicketsHandled, breachedByUser.get(u.id) ?? 0))
  }
  return result
}
