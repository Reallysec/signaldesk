// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { prisma } from '../lib/prisma'

/**
 * 工单关注人。
 *
 * why 不复用 Favorite：Favorite 是个人书签（只能自己收藏自己的，别人加不进来），
 * 关注人是**通知名单** —— 「把这单抄送给老王」是别人替老王加的，价值全在
 * 老王随后收到的状态变更 / 评论 / SLA 通知（见 notification.ts 的 WATCHER_EVENTS）。
 */

/** 某工单的关注人（带用户展示信息，给详情页用） */
export async function listWatchers(tenantId: string, ticketId: string) {
  return prisma.ticketWatcher.findMany({
    where: { tenantId, ticketId },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      userId: true,
      addedById: true,
      createdAt: true,
      user: { select: { id: true, name: true, email: true, role: true } },
    },
  })
}

/**
 * 加关注人。已经关注了就原样返回已有记录，不报错 ——
 * 「关注」按钮双击、两个人先后把同一个人拉进来，都不该是错误。
 */
export async function addWatcher(input: {
  tenantId: string
  ticketId: string
  userId: string
  addedById: string
}) {
  const existing = await prisma.ticketWatcher.findFirst({
    where: { tenantId: input.tenantId, ticketId: input.ticketId, userId: input.userId },
  })
  if (existing) return existing

  return prisma.ticketWatcher.create({
    data: {
      tenantId: input.tenantId,
      ticketId: input.ticketId,
      userId: input.userId,
      addedById: input.addedById,
    },
  })
}

/** 移除关注人；返回是否真的删掉了一条。 */
export async function removeWatcher(tenantId: string, ticketId: string, userId: string) {
  const { count } = await prisma.ticketWatcher.deleteMany({
    where: { tenantId, ticketId, userId },
  })
  return count > 0
}

/** 通知链路用：某工单的关注人 userId 列表。 */
export async function watcherUserIds(tenantId: string, ticketId: string): Promise<string[]> {
  const rows = await prisma.ticketWatcher.findMany({
    where: { tenantId, ticketId },
    select: { userId: true },
  })
  return rows.map((r) => r.userId)
}
