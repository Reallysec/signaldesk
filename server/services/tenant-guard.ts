// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { prisma } from '../lib/prisma'

/** 任何带 count 的 Prisma 委托 —— 这里只用到 where 里的 id / tenantId */
type CountableDelegate = {
  count(args: { where: Record<string, unknown> }): Promise<number>
}

/**
 * 校验一批 id 都属于本租户。
 *
 * why 必须有这道：这类 id 数组是客户端直接给的裸字符串，不校验就能把别的租户的
 * 记录挂到自己的工单 / 问题上，随后详情页会把对方的标题一并显示出来 —— 实打实的
 * 跨租户泄露。资产侧还更进一步：「按资产查工单」会把两个租户的工单串到一起。
 *
 * why 用 count 而不是逐个查：一次往返即可，且 unique 去重后数量对不上就整批拒绝
 * —— 部分成功会留下一半越界的关联，比直接失败更难排查。
 */
export async function assertIdsInTenant(
  delegate: CountableDelegate,
  ids: string[],
  tenantId: string,
  label: string,
  extraWhere: Record<string, unknown> = {}
): Promise<void> {
  if (ids.length === 0) return
  const unique = [...new Set(ids)]
  const found = await delegate.count({
    where: { id: { in: unique }, tenantId, ...extraWhere },
  })
  if (found !== unique.length) {
    throw new Error(`存在不属于当前租户的${label} id`)
  }
}

export function assertAssetsInTenant(assetIds: string[], tenantId: string): Promise<void> {
  return assertIdsInTenant(prisma.asset, assetIds, tenantId, '资产')
}

export function assertTicketsInTenant(ticketIds: string[], tenantId: string): Promise<void> {
  return assertIdsInTenant(prisma.ticket, ticketIds, tenantId, '工单', { isDeleted: false })
}
