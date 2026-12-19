// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { prisma } from '../lib/prisma'
import { filterUsersWhoCanSeeTicket } from './access-scope'
import { withoutInAppOptOuts } from './notification-prefs'
import { isReporter } from './portal'

/**
 * 评论 @提及 的收件人解析。
 *
 * 提及通知会把评论前 200 字发进被提及者的站内信。此前按显示名在整个租户里匹配、
 * 不看角色也不看可见范围：内部评论里 @ 一个与客户联系人同名的人，内部处置内容就
 * 进了客户的收件箱（报单人能读 /api/notifications）。这里收紧成三条：
 *  1. 被提及者必须能看到这张工单 —— 口径与他自己打开详情页相同（access-scope）；
 *  2. 内部评论永远不通知报单人（CUSTOMER_USER），即使他是这张单的提单人；
 *  3. 优先按 userId 匹配（编辑器下拉选中的人）；手打的名字只在「有资格的人」里
 *     精确匹配，同名多于一人就不通知 —— 猜错一个人就是一次泄露，宁可漏发。
 */
export async function resolveMentionRecipients(input: {
  tenantId: string
  ticketId: string
  authorId: string
  internal: boolean
  names?: string[]
  userIds?: string[]
}): Promise<Array<{ id: string; name: string }>> {
  const names = [...new Set((input.names ?? []).map((n) => n.trim()).filter(Boolean))]
  const userIds = [...new Set(input.userIds ?? [])]
  if (names.length === 0 && userIds.length === 0) return []

  const candidates = await prisma.user.findMany({
    where: {
      tenantId: input.tenantId,
      status: 'ACTIVE',
      isActive: true,
      isDeleted: false,
      OR: [
        ...(userIds.length > 0 ? [{ id: { in: userIds } }] : []),
        ...(names.length > 0 ? [{ name: { in: names } }] : []),
      ],
      // 不通知自己
      NOT: { id: input.authorId },
    },
    select: { id: true, name: true, role: true, assignmentGroups: true },
  })

  const roleOk = candidates.filter((u) => !(input.internal && isReporter(u)))
  const eligible = await filterUsersWhoCanSeeTicket(input.tenantId, input.ticketId, roleOk)

  const picked = new Map<string, { id: string; name: string }>()
  for (const u of eligible) {
    if (userIds.includes(u.id)) picked.set(u.id, { id: u.id, name: u.name })
  }
  for (const name of names) {
    const hits = eligible.filter((u) => u.name === name)
    if (hits.length === 1) picked.set(hits[0].id, { id: hits[0].id, name: hits[0].name })
  }
  return withoutInAppOptOuts(input.tenantId, [...picked.values()], 'MENTION')
}
