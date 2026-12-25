// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { tr } from '../lib/locale'
import { prisma } from '../lib/prisma'

/**
 * 负责人 / 负责组变更在时间线上的统一口径。
 *
 * why：PATCH、批量、分派规则、手动升级、升级策略、删人各自拼时间线，之前多数只写
 * 「负责人已变更」，事后答不出「当时谁在处理这张单、从谁手里转过来的」。这里统一
 * 拼「从 A 转给 B」的中文描述和 metadata（id + 当时的名字），前端按 metadata 本地化显示人名。
 * 名字随记录落库而不是前端再按 id 查：人改名 / 删号后，时间线仍显示转派当时的名字。
 */
export interface OwnershipChange {
  fromAssigneeId: string | null
  fromAssigneeName: string | null
  toAssigneeId: string | null
  toAssigneeName: string | null
  fromGroup: string | null
  toGroup: string | null
}

export function assigneeChanged(c: OwnershipChange): boolean {
  return c.fromAssigneeId !== c.toAssigneeId
}

/** 空串与 null 都算「无组」：前端清空下拉有时传空串 */
export function groupChanged(c: OwnershipChange): boolean {
  return (c.fromGroup || null) !== (c.toGroup || null)
}

/** 有 id 没名字（账号已删、查不到）时退回「未知用户」，不把裸 id 写进描述 */
function personLabel(id: string | null, name: string | null): string {
  if (!id) return tr('未指派', 'Unassigned')
  return name || tr('未知用户', 'Unknown user')
}

/** 「负责人 张三 → 李四；负责组 L1 → L2」；两边都没变返回空串 */
export function describeOwnershipChange(c: OwnershipChange): string {
  const parts: string[] = []
  if (assigneeChanged(c)) {
    parts.push(`${tr('负责人', 'Assignee')} ${personLabel(c.fromAssigneeId, c.fromAssigneeName)} → ${personLabel(c.toAssigneeId, c.toAssigneeName)}`)
  }
  if (groupChanged(c)) parts.push(`${tr('负责组', 'Group')} ${c.fromGroup || tr('无', 'none')} → ${c.toGroup || tr('无', 'none')}`)
  return parts.join(tr('；', '; '))
}

/** 时间线 metadata：六个字段总是齐全，前端据此判断这是一条转派记录 */
export function ownershipMetadata(c: OwnershipChange): Record<string, string | null> {
  return {
    fromAssigneeId: c.fromAssigneeId,
    fromAssigneeName: c.fromAssigneeId ? c.fromAssigneeName : null,
    toAssigneeId: c.toAssigneeId,
    toAssigneeName: c.toAssigneeId ? c.toAssigneeName : null,
    fromGroup: c.fromGroup || null,
    toGroup: c.toGroup || null,
  }
}

/** 按 id 查本租户用户名（含已删账号：转出方常常就是刚被删的人） */
export async function loadUserNames(tenantId: string, ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((v): v is string => !!v))]
  if (wanted.length === 0) return new Map()
  const rows = await prisma.user.findMany({
    where: { tenantId, id: { in: wanted } },
    select: { id: true, name: true },
  })
  return new Map(rows.map((u) => [u.id, u.name]))
}
