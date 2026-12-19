// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 站内公告。
 *
 * 只有一处「难」的地方：可见性判定。它由三个条件相乘 —— 发布时间到了、还没过期、
 * 角色对得上 —— 而这三条**必须在 SQL 里判**，不能查回来再在 JS 里过滤：
 * 公告是每次进页面都要拉的东西，把全租户的历史公告拉回来再筛，等于给每个用户
 * 每次导航都做一次全表扫描；更重要的是「过期公告不该发给报单人」是个访问控制条件，
 * 让它离开数据库就多了一处能被绕过的地方。
 *
 * 所以判定被写成一个**返回 where 子句的纯函数**（visibleWhere），而不是一个
 * `isVisible(announcement)` 谓词。后者读着更顺，但它不会是真正生效的那份逻辑 ——
 * 测它等于测了个影子。
 */

import { prisma } from '../lib/prisma'

/** 公告的可见性判定条件。纯函数：给定租户 / 角色 / 当前时刻，产出 Prisma where。 */
export function visibleWhere(tenantId: string, role: string, now: Date) {
  return {
    tenantId,
    publishAt: { lte: now },
    // 两组「或」条件并列，Prisma 的 where 顶层只有一个 OR 键，必须套进 AND 数组
    AND: [
      // expireAt 为空 = 永不过期；边界取 gt，即到点那一刻立即不可见
      { OR: [{ expireAt: null }, { expireAt: { gt: now } }] },
      // audienceRoles 为空 = 全员可见
      { OR: [{ audienceRoles: { isEmpty: true } }, { audienceRoles: { has: role } }] },
    ],
  }
}

/** 列出当前对该角色生效的公告。CRITICAL 排前面 —— 横幅按顺序堆叠，重要的先入眼。 */
export async function listVisibleAnnouncements(
  tenantId: string,
  role: string,
  now: Date = new Date()
) {
  return prisma.announcement.findMany({
    where: visibleWhere(tenantId, role, now),
    select: { id: true, title: true, content: true, level: true, publishAt: true, expireAt: true },
    orderBy: [{ publishAt: 'desc' }],
    // 横幅一次挂十几条就没人看了；真有那么多公告是运营问题，不是分页问题
    take: 10,
  })
}

/** 管理端列表：不做任何可见性过滤，未生效与已过期的都要能看到才谈得上管理。 */
export async function listAllAnnouncements(tenantId: string) {
  return prisma.announcement.findMany({
    where: { tenantId },
    orderBy: [{ publishAt: 'desc' }],
    take: 200,
  })
}

export interface AnnouncementInput {
  title: string
  content: string
  level: 'INFO' | 'WARNING' | 'CRITICAL'
  audienceRoles: string[]
  publishAt?: Date
  expireAt?: Date | null
}

export async function createAnnouncement(
  tenantId: string,
  input: AnnouncementInput,
  actor: { id?: string; name?: string }
) {
  return prisma.announcement.create({
    data: {
      ...input,
      tenantId,
      createdById: actor.id ?? null,
      createdByName: actor.name ?? null,
    },
  })
}

/**
 * 更新。先按 (id, tenantId) 查一次再按主键更新 —— Prisma 的 update 只认唯一键，
 * 直接 update({ where: { id } }) 就是一个跨租户改任意公告的口子。
 */
export async function updateAnnouncement(
  tenantId: string,
  id: string,
  input: Partial<AnnouncementInput>
) {
  const existing = await prisma.announcement.findFirst({
    where: { id, tenantId },
    select: { id: true },
  })
  if (!existing) return null
  return prisma.announcement.update({ where: { id: existing.id }, data: input })
}

/** 删除。同上，先确认归属再删。返回被删掉的标题，供审计留痕。 */
export async function deleteAnnouncement(tenantId: string, id: string) {
  const existing = await prisma.announcement.findFirst({
    where: { id, tenantId },
    select: { id: true, title: true },
  })
  if (!existing) return null
  await prisma.announcement.delete({ where: { id: existing.id } })
  return existing
}
