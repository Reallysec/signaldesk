// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 处理人绩效与 CSAT 的示例数据：从已种的工单**反推**，不种随机值。
 *
 * why：teams.ts 早就不种 totalTicketsHandled / avgResolutionTimeMinutes（运行时由
 * services/user-metrics 在结案时累加），结果 demo 库里所有人都是 0，报表记分卡与
 * 团队负载视图整页全 0。真值就在工单上：RESOLVED / CLOSED 工单的
 * slaStatus.resolvedAt 减 createdAt 就是处理时长，按 assigneeId 聚合就是处理量。
 * 这里把它算出来写回 User，并把 Ticket.resolvedAt 列补齐（此前只写了 JSON），
 * 让「每日处理量」「逐日处理时长」两条序列有事实源。
 *
 * CSAT：给已解决工单补 TicketSurvey（发出率约七成、回收率约六成、分数偏高），
 * 否则报表 CSAT 卡永远「暂无数据」。token 随机、已过期链接不可再评。
 */
import { randomBytes } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { pick, rand } from './helpers'

/** 评价评语跟数据集走（演示数据不做双语切换），默认中文数据集 */
const ZH_COMMENTS = [null, null, '处理很及时', '解释清楚，感谢', '响应稍慢']

export async function seedHandlingMetrics(
  prisma: PrismaClient,
  tenantId: string,
  comments: readonly (string | null)[] = ZH_COMMENTS
) {
  const done = await prisma.ticket.findMany({
    where: { tenantId, isDeleted: false, status: { in: ['RESOLVED', 'CLOSED'] } },
    select: { id: true, assigneeId: true, createdAt: true, resolvedAt: true, slaStatus: true },
  })

  // 1. Ticket.resolvedAt 列从 slaStatus JSON 补齐（缺的按创建后 2 到 48 小时补一个）
  const resolvedById = new Map<string, Date>()
  for (const t of done) {
    const fromJson = (t.slaStatus as { resolvedAt?: string } | null)?.resolvedAt
    const resolvedAt =
      t.resolvedAt ??
      (fromJson ? new Date(fromJson) : new Date(t.createdAt.getTime() + rand(120, 2880) * 60_000))
    resolvedById.set(t.id, resolvedAt)
    if (!t.resolvedAt) {
      await prisma.ticket.update({ where: { id: t.id }, data: { resolvedAt } })
    }
  }

  // 2. 按处理人聚合：处理量 + 平均处理时长（分钟）
  const byUser = new Map<string, { count: number; minutes: number }>()
  for (const t of done) {
    if (!t.assigneeId) continue
    const minutes = Math.max(0, (resolvedById.get(t.id)!.getTime() - t.createdAt.getTime()) / 60_000)
    const acc = byUser.get(t.assigneeId) ?? { count: 0, minutes: 0 }
    acc.count += 1
    acc.minutes += minutes
    byUser.set(t.assigneeId, acc)
  }
  for (const [userId, acc] of byUser) {
    await prisma.user.updateMany({
      where: { id: userId, tenantId },
      data: {
        totalTicketsHandled: acc.count,
        avgResolutionTimeMinutes: Math.round(acc.minutes / acc.count),
      },
    })
  }

  // 3. CSAT：已解决工单七成发出评价，其中六成已回收
  let sent = 0
  let responded = 0
  for (const t of done) {
    if (Math.random() > 0.7) continue
    const resolvedAt = resolvedById.get(t.id)!
    const sentAt = new Date(resolvedAt.getTime() + rand(1, 30) * 60_000)
    const answered = Math.random() < 0.6
    const respondedAt = answered ? new Date(sentAt.getTime() + rand(30, 48 * 60) * 60_000) : null
    await prisma.ticketSurvey.upsert({
      where: { ticketId: t.id },
      update: {},
      create: {
        tenantId,
        ticketId: t.id,
        token: randomBytes(32).toString('hex'),
        score: answered ? pick([5, 5, 5, 4, 4, 4, 3, 2]) : null,
        comment: answered ? pick(comments) : null,
        sentAt,
        respondedAt,
        expiresAt: new Date(sentAt.getTime() + 30 * 24 * 3600_000),
      },
    })
    sent += 1
    if (answered) responded += 1
  }

  console.log(
    `Derived handling metrics for ${byUser.size} assignees from ${done.length} resolved tickets; ${sent} surveys (${responded} responded)`
  )
  return byUser.size
}
