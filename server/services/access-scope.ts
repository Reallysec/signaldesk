// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 记录级可见范围（5-3）。
 *
 * 清单这一项写的是「字段可见性与记录范围（仅本人／本组／本租户）」。做之前先核实了
 * 两件事，结论直接决定了这里做什么、不做什么：
 *
 * 1. `User.permissions` 有数据（seed 里写了 'ticket:*'、'asset:read' 这类串），
 *    但**全库零消费** —— 只被读出来塞进 JWT 再塞进 context，没有任何一处做过判断。
 * 2. `Role` 表整张零 Prisma 调用（与本轮 5-1 接手前的 Asset 表一样）。
 *
 * **这里刻意不去激活它们。** why：
 *  - 它们与 requireRoles 是两套并行门禁。接上就有两套真源，第一个问题就是
 *    「角色说不行、权限串说行，听谁的」—— 这个问题没有正确答案，只能靠约定，
 *    而约定会被下一个人破坏。一套能用的门禁好过两套互相打架的。
 *  - `Role.permissions` 与 `User.permissions` 之间没有任何同步机制，改角色不会
 *    更新用户；接上去等于把一个已经漂了的状态变成生效状态。
 *  - 真正缺的是**记录范围**（谁能看到哪些行），不是更细的动作粒度 ——
 *    动作面已经被 6 个角色 + requireRoles 覆盖住了。
 * 要清理那两处遗留，正确的动作是删列/删表（同 0-3 的 currentWip、2-3 的 memberIds），
 * 但 permissions 已经进了 JWT payload 与 SSO/SCIM 的写入路径，删它是独立的一件事，
 * 不该混在本项里做。
 *
 * 字段可见性同理：真实需求是「客户看不到内部字段」，已由 5-5 的
 * REPORTER_TICKET_SELECT 白名单覆盖。分析师之间再分字段没有任何场景驱动，
 * 做出来就是一层没人配的配置。
 */

import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import type { AuthUser } from '../middleware/auth'
import { isReporter } from './portal'

/** 仅本人 / 本组 / 本租户 */
export type RecordScope = 'OWN' | 'GROUP' | 'TENANT'

export const TICKET_VISIBILITY = ['TENANT', 'GROUP'] as const
export type TicketVisibility = (typeof TICKET_VISIBILITY)[number]

/**
 * 不受租户级收紧约束的角色。
 *
 * why 管理层必须豁免：SOC_MANAGER 要看负载看板、报表、SLA 全局；OPS_ADMIN 要能
 * 排查任何一张单子。把他们也按组切开，等于让「谁都看不到全局」，运营当场瘫痪 ——
 * 而按组隔离的诉求从来不是针对管理层的。
 */
const SCOPE_EXEMPT_ROLES = ['SOC_MANAGER', 'OPS_ADMIN'] as const

/**
 * 解析某个用户在工单上的可见范围（纯函数）。
 *
 * 优先级是固定的，不可配置：
 *   1. 报单人恒为 OWN —— 这是安全边界，不是偏好，任何租户配置都不该能放宽它
 *   2. 管理层恒为 TENANT
 *   3. 其余按租户开关；开关缺失/非法值一律按 TENANT（与改动前行为相同）
 *
 * why 非法值回落到 TENANT 而不是报错：这个字段可能被直接改库写坏，而在「看不到
 * 任何工单」和「看到得比预期多」之间，前者会让整个 SOC 停摆且没人知道为什么。
 * 收紧是显式操作，失效时回到默认行为，再由配置界面把非法值暴露出来。
 */
export function resolveTicketScope(
  user: Pick<AuthUser, 'userId' | 'role'>,
  tenantVisibility?: string | null
): RecordScope {
  if (isReporter(user)) return 'OWN'
  if ((SCOPE_EXEMPT_ROLES as readonly string[]).includes(user.role)) return 'TENANT'
  return tenantVisibility === 'GROUP' ? 'GROUP' : 'TENANT'
}

/**
 * 把范围翻成 Prisma 的 where 片段（纯函数）。
 *
 * GROUP 的口径是**并集**，不是「只看本组」：本组的单 + 指派给我的 + 我自己建的。
 * why 要并集：一张单子被升级到别的组之后，原来处理它的人仍然需要能追溯自己经手过
 * 的事情；只按 assignmentGroup 过滤会让工单在升级的一瞬间从他视野里消失，
 * 而他可能正在写记录。同理，自己建的单不该因为分派到别的组就看不见了。
 *
 * 没有分组的人（assignmentGroups 为空）在 GROUP 模式下只看得到与自己直接相关的 ——
 * 这是对的：没进任何组就意味着还没被纳入协作范围。
 */
export function scopeToTicketWhere(
  scope: RecordScope,
  user: Pick<AuthUser, 'userId'> & { assignmentGroups?: string[] }
): Record<string, unknown> {
  if (scope === 'TENANT') return {}
  if (scope === 'OWN') return { createdById: user.userId }

  const groups = user.assignmentGroups ?? []
  const or: Array<Record<string, unknown>> = [
    { assigneeId: user.userId },
    { createdById: user.userId },
  ]
  if (groups.length > 0) or.push({ assignmentGroup: { in: groups } })
  return { OR: or }
}

/** 判定工单可见性要用到的字段（scopeToTicketWhere 里出现的那几个） */
export interface TicketScopeAttrs {
  createdById: string | null
  assigneeId: string | null
  assignmentGroup: string | null
}

/**
 * scopeToTicketWhere 的内存版：同一个范围、同一个人，判定某张单在不在 where 结果里。
 * SSE 用它在内存里逐连接判定（属性按 ticketId 共享缓存），不必每个连接各查一次库。
 * 两者必须等价 —— 改了一个就要改另一个，tests/server/ticket-visibility.test.ts 用真库对照钉住。
 * 租户与软删在调用方判（where 里它们也是调用方拼的）。
 */
export function ticketMatchesScope(
  scope: RecordScope,
  user: Pick<AuthUser, 'userId'> & { assignmentGroups?: string[] },
  t: TicketScopeAttrs
): boolean {
  if (scope === 'TENANT') return true
  if (scope === 'OWN') return t.createdById === user.userId
  if (t.assigneeId === user.userId || t.createdById === user.userId) return true
  const groups = user.assignmentGroups ?? []
  return t.assignmentGroup !== null && groups.includes(t.assignmentGroup)
}

/**
 * 一次拿到某人的工单 where 片段。
 *
 * why 收口成一个函数：可见范围要作用在列表、导出、详情、评论好几条路径上，
 * 每条各写一遍必然漏掉一条 —— 而漏掉的那条就是绕过口。调用方只需要
 * `...(await ticketScopeWhere(user, tenantId))`。
 */
export function buildTicketScopeWhere(
  user: Pick<AuthUser, 'userId' | 'role'> & { assignmentGroups?: string[] },
  tenantVisibility?: string | null
): Record<string, unknown> {
  return scopeToTicketWhere(resolveTicketScope(user, tenantVisibility), user)
}

/**
 * 路由侧的唯一入口：拿到某人此刻的工单 where 片段。
 *
 * 只有「非管理层、非报单人」才需要读租户配置 —— 那两类的范围是恒定的，
 * 提前判掉能让绝大多数请求不多打这一次查询。
 * 分组来自 auth() 已经查过的那行用户（顺带 select 出来的，没有额外查询）。
 */
export async function ticketScopeWhereFor(
  user: Pick<AuthUser, 'userId' | 'role'> & { assignmentGroups?: string[] },
  tenantId: string
): Promise<Record<string, unknown>> {
  return scopeToTicketWhere(await resolveTicketScopeFor(user, tenantId), user)
}

/** 解析某人此刻的工单可见范围（管理层/报单人恒定，其余读租户开关） */
export async function resolveTicketScopeFor(
  user: Pick<AuthUser, 'userId' | 'role'>,
  tenantId: string
): Promise<RecordScope> {
  if (isReporter(user)) return 'OWN'
  if ((SCOPE_EXEMPT_ROLES as readonly string[]).includes(user.role)) return 'TENANT'

  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { ticketVisibility: true },
  })
  return resolveTicketScope(user, tenant?.ticketVisibility)
}

/**
 * 把范围翻成原生 SQL 条件（纯函数），与 scopeToTicketWhere 逐条对应。
 *
 * why 需要 SQL 版：仪表盘趋势、报表处理时长、SLA 违约去重这几处是 $queryRaw 聚合
 * （按天分组、AVG(EXTRACT ...)），Prisma where 用不上。这些聚合若不带范围，
 * GROUP 模式下的 L1 就能从看板拿到全租户的数字 —— 范围必须两种写法都覆盖。
 * alias 只接受代码里的常量（表名或别名），绝不能来自请求。
 */
export function scopeToTicketSql(
  scope: RecordScope,
  user: Pick<AuthUser, 'userId'> & { assignmentGroups?: string[] },
  alias = '"Ticket"'
): Prisma.Sql {
  const col = (name: string) => Prisma.raw(`${alias}."${name}"`)
  if (scope === 'TENANT') return Prisma.sql`TRUE`
  if (scope === 'OWN') return Prisma.sql`${col('createdById')} = ${user.userId}`

  const groups = user.assignmentGroups ?? []
  const parts: Prisma.Sql[] = [
    Prisma.sql`${col('assigneeId')} = ${user.userId}`,
    Prisma.sql`${col('createdById')} = ${user.userId}`,
  ]
  if (groups.length > 0) {
    parts.push(Prisma.sql`${col('assignmentGroup')} IN (${Prisma.join(groups)})`)
  }
  return Prisma.sql`(${Prisma.join(parts, ' OR ')})`
}

/** 同一份范围的两种写法，给同时有 Prisma 查询和原生聚合的看板/报表用 */
export interface TicketScope {
  scope: RecordScope
  user: Pick<AuthUser, 'userId'> & { assignmentGroups?: string[] }
  where: Record<string, unknown>
}

export async function ticketScopeFor(
  user: Pick<AuthUser, 'userId' | 'role'> & { assignmentGroups?: string[] },
  tenantId: string
): Promise<TicketScope> {
  const scope = await resolveTicketScopeFor(user, tenantId)
  return { scope, user, where: scopeToTicketWhere(scope, user) }
}

/** TicketScope 的 SQL 写法；缺省（定时报告等无人上下文）为全租户 */
export function ticketScopeSql(s: TicketScope | undefined, alias = '"Ticket"'): Prisma.Sql {
  return s ? scopeToTicketSql(s.scope, s.user, alias) : Prisma.sql`TRUE`
}

/**
 * 从一批候选用户里筛出「能看到这张工单」的人。
 *
 * why 需要：@提及、加关注人都会把工单内容（含内部评论）推给**另一个人**。
 * 只校验同租户不够 —— GROUP 模式下别组的 L1、或者报单人，本来看不到这张单，
 * 通知却会把标题和内部评论原文送进他们的收件箱，等于绕过了记录范围。
 * 口径与该用户自己打开详情页完全一致（同一个 buildTicketScopeWhere），
 * 不另立一套「谁能收通知」的规则。
 */
export async function filterUsersWhoCanSeeTicket<
  U extends { id: string; role: string; assignmentGroups?: string[] | null },
>(tenantId: string, ticketId: string, users: U[]): Promise<U[]> {
  if (users.length === 0) return []
  const needsTenant = users.some(
    (u) => !isReporter(u) && !(SCOPE_EXEMPT_ROLES as readonly string[]).includes(u.role)
  )
  const tenantVisibility = needsTenant
    ? (
        await prisma.tenant.findUnique({
          where: { id: tenantId },
          select: { ticketVisibility: true },
        })
      )?.ticketVisibility
    : null

  const visible: U[] = []
  for (const u of users) {
    const where = buildTicketScopeWhere(
      { userId: u.id, role: u.role, assignmentGroups: u.assignmentGroups ?? [] },
      tenantVisibility
    )
    const hit = await prisma.ticket.count({
      where: { id: ticketId, tenantId, isDeleted: false, ...where },
    })
    if (hit > 0) visible.push(u)
  }
  return visible
}
