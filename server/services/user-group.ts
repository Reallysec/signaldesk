// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 用户组（UserGroup）—— 组级配置的读写与在手量统计。
 *
 * 定位：这张表只管**组级配置**（组长 / 技能画像 / 组级 WIP 上限 / 可派工开关）。
 * 成员关系的唯一真源是 `User.assignmentGroups`（字符串数组，按组名匹配）——
 * 派工引擎、SLA 升级规则、工单的 assignmentGroup 全都按组名工作，再存一份
 * memberIds 只会漂移，所以那一列在迁移里删掉了。
 */
import { prisma } from '../lib/prisma'
import { OPEN_TICKET_STATUSES } from './ticket-state-machine'


export interface GroupConfig {
  id: string
  name: string
  type: string
  managerId: string | null
  skills: string[]
  maxWip: number
  isActive: boolean
  availableForAssignment: boolean
}

/**
 * 组级在手量：按 Ticket.assignmentGroup 实时统计未结案工单。
 *
 * why 不落列：与 0-3 删掉的 User.currentWip 同源问题 —— 只增不减的计数列会在
 * 累积后把整个组判成「已满」，让派工静默停摆。工单表是唯一真源，一次 groupBy
 * 就能算准。
 */
export async function countOpenTicketsByGroup(
  tenantId: string,
  groupNames: string[]
): Promise<Map<string, number>> {
  if (groupNames.length === 0) return new Map()

  const rows = await prisma.ticket.groupBy({
    by: ['assignmentGroup'],
    where: {
      tenantId,
      isDeleted: false,
      assignmentGroup: { in: groupNames },
      status: { in: OPEN_TICKET_STATUSES as unknown as never },
    },
    _count: { _all: true },
  })

  return new Map(rows.map((r) => [r.assignmentGroup as string, r._count._all]))
}

/** 取某个组的配置；组未建档返回 null（此时按「无组级约束」处理，行为与启用实体前一致） */
export async function getGroupConfig(
  tenantId: string,
  name: string
): Promise<GroupConfig | null> {
  const g = await prisma.userGroup.findFirst({
    where: { tenantId, name, isDeleted: false },
    select: {
      id: true,
      name: true,
      type: true,
      managerId: true,
      skills: true,
      maxWip: true,
      isActive: true,
      availableForAssignment: true,
    },
  })
  return g
}

/**
 * 客户归属：找负责该客户的用户组（UserGroup.responsibleCustomers 含工单的客户 id 或客户名）。
 *
 * why 名字和 id 都认、且不分大小写：工单的 customerName 来自邮件发件人显示名、门户或
 * 手工录入，写法不稳定；customerId 只在部分入口有。组里登记哪种都能命中。
 * 多个组都负责同一客户时取组名字典序第一个，保证同一张单每次落到同一组。
 * 停用或已删除的组不算（派工闸门之后还会再挡一次不可派工 / 满载）。
 */
export async function findResponsibleGroup(
  tenantId: string,
  customer: { customerId: string | null; customerName: string | null }
): Promise<string | null> {
  const keys = [customer.customerId, customer.customerName]
    .map((v) => v?.trim().toLowerCase())
    .filter((v): v is string => Boolean(v))
  if (keys.length === 0) return null

  const groups = await prisma.userGroup.findMany({
    where: { tenantId, isDeleted: false, isActive: true, NOT: { responsibleCustomers: { isEmpty: true } } },
    select: { name: true, responsibleCustomers: true },
    orderBy: { name: 'asc' },
  })
  const hit = groups.find((g) =>
    g.responsibleCustomers.some((c) => keys.includes(c.trim().toLowerCase()))
  )
  return hit?.name ?? null
}

export type GroupBlockReason = 'INACTIVE' | 'NOT_AVAILABLE' | 'WIP_FULL' | null

/**
 * 组级派工闸门（纯函数，便于把边界钉死在测试里）。
 *
 * - 组未建档（config 为 null）→ 放行，保持启用实体前的行为
 * - maxWip = 0 → 不限（迁移出来的组默认就是 0，所以迁移后行为不变）
 */
export function checkGroupAssignable(
  config: GroupConfig | null,
  openCount: number
): GroupBlockReason {
  if (!config) return null
  if (!config.isActive) return 'INACTIVE'
  if (!config.availableForAssignment) return 'NOT_AVAILABLE'
  if (config.maxWip > 0 && openCount >= config.maxWip) return 'WIP_FULL'
  return null
}

/** 组成员：按组名反查 User.assignmentGroups */
export async function listGroupMembers(tenantId: string, name: string) {
  return prisma.user.findMany({
    where: { tenantId, isDeleted: false, assignmentGroups: { has: name } },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      status: true,
      maxWip: true,
      availableForAssignment: true,
    },
    orderBy: { name: 'asc' },
  })
}
