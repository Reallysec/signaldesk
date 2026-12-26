// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { tr } from '../lib/locale'
import { Hono } from 'hono'
import { z } from 'zod'
import { HTTPException } from 'hono/http-exception'
import { hash } from 'bcryptjs'
import { prisma } from '../lib/prisma'
import { pageQuery, limitQuery } from '../lib/pagination'
import { auth, type AuthUser, requireRoles } from '../middleware/auth'
import { countOpenTicketsByAssignee } from '../services/assignment'
import { skillNames } from '../services/assignment-basic'
import { getSlaComplianceRates } from '../services/user-metrics'
import { getWorkload, DEFAULT_WORKLOAD_DAYS, MAX_WORKLOAD_DAYS } from '../services/workload'
import { assertCanManageRole } from '../services/roles'
import { passwordSchema } from '../lib/password-policy'
import { writeAuditLog } from '../services/audit'
import { auditRequestContext } from '../services/audit-view'
import { randomBytes } from 'node:crypto'
import { generateResetToken, hashResetToken } from '../lib/auth'
import { loadEmailBrand, renderInvite, sendEmail, withEmailBrand, type SmtpConfig } from '../services/email'
import { OPEN_TICKET_STATUSES, type TicketStatus } from '../services/ticket-state-machine'
import { ownershipMetadata } from '../services/ownership-change'
import type { AppEnv } from '../types'

export const userRoutes = new Hono<AppEnv>()

userRoutes.use('*', auth())

// ========== Schemas ==========

const skillsSchema = z.array(z.string().trim().min(1).max(50)).max(50).transform(skillNames)

const createUserSchema = z.object({
  username: z.string().min(2).max(50),
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(1),
  role: z.enum(['L1_ANALYST', 'L2_ANALYST', 'L3_EXPERT', 'SOC_MANAGER', 'OPS_ADMIN', 'CUSTOMER_USER']),
  phone: z.string().optional(),
  assignmentGroups: z.array(z.string()).optional(),
  skills: skillsSchema.optional(),
})

// 邮件邀请：同 createUserSchema 去掉 password，密码由受邀人点链接自己设
const inviteUserSchema = createUserSchema.omit({ password: true })

const updateUserSchema = z.object({
  name: z.string().min(1).optional(),
  phone: z.string().optional(),
  role: z.enum(['L1_ANALYST', 'L2_ANALYST', 'L3_EXPERT', 'SOC_MANAGER', 'OPS_ADMIN', 'CUSTOMER_USER']).optional(),
  status: z.enum(['ACTIVE', 'INACTIVE', 'ON_LEAVE', 'SUSPENDED']).optional(),
  assignmentGroups: z.array(z.string()).optional(),
  // 「技能匹配」分派规则按它选人
  skills: skillsSchema.optional(),
  // 上限不能只写 min(1)：2^40 是合法的 JS 安全整数，能过 zod，却撑爆
  // Postgres 的 int4（≤ 2147483647），最终以 500 冒出来。1000 已远超任何
  // 真实排班上限，取它做业务侧的硬边界，越界返回 400 而不是 500。
  maxWip: z.number().int().min(1).max(1000).optional(),
  availableForAssignment: z.boolean().optional(),
})

const workloadQuerySchema = z.object({
  // 复用 limitQuery 的钳制语义（非法值回落默认、越界夹到上限），而不是 z.coerce 后报 400：
  // 天数是显示偏好，客户端传歪了该给个合理页面，不该让看板整页崩掉。
  days: limitQuery(DEFAULT_WORKLOAD_DAYS, MAX_WORKLOAD_DAYS),
  limit: limitQuery(500, 500),
})

/**
 * 团队页 Filters 芯片直接映射的筛选值：多值逗号分隔，整串以 "!" 开头表示取反
 * （is not / is none of / does not contain）。why 用前缀而不是每个字段再加一个
 * xxxNot 参数：五个字段就是十个参数，前缀一个 split 就完事。
 */
// 与前端 app/features/team/components/members-grid.tsx 列 id 同名
const SORTABLE_COLUMNS = ['name', 'email', 'role', 'status', 'lastLoginAt', 'createdAt'] as const

const listQuerySchema = z.object({
  page: pageQuery,
  limit: limitQuery(25),
  role: z.string().optional(),
  status: z.string().optional(),
  /** 姓名 / 邮箱：contains insensitive */
  name: z.string().optional(),
  email: z.string().optional(),
  /** 分组名，命中 assignmentGroups 任一即可 */
  group: z.string().optional(),
  search: z.string().optional(),
  // 白名单：sortBy 直接进 Prisma orderBy，自由串会打出 500；非法值回落默认（同 routes/tickets.ts）
  sortBy: z.enum(SORTABLE_COLUMNS).catch('createdAt'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
})

/** "!" 前缀 → 取反；返回 [取反, 值列表] */
function parseFilterValue(raw: string): [boolean, string[]] {
  const negated = raw.startsWith('!')
  const values = (negated ? raw.slice(1) : raw).split(',').filter(Boolean)
  return [negated, values]
}

function inFilter(raw: string) {
  const [negated, values] = parseFilterValue(raw)
  return negated ? { notIn: values } : { in: values }
}

function containsFilter(raw: string) {
  const negated = raw.startsWith('!')
  const value = negated ? raw.slice(1) : raw
  // Prisma 的 mode 只能放在字段过滤的顶层，塞进 not 里会报 Invalid invocation
  return negated
    ? { not: { contains: value }, mode: 'insensitive' as const }
    : { contains: value, mode: 'insensitive' as const }
}

// ========== Routes ==========

/**
 * GET /api/users - 用户列表
 */
userRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const query = listQuerySchema.parse(c.req.query())

  const where: any = { tenantId, isDeleted: false }

  if (query.role) where.role = inFilter(query.role)
  if (query.status) where.status = inFilter(query.status)
  if (query.name) where.name = containsFilter(query.name)
  if (query.email) where.email = containsFilter(query.email)
  if (query.group) {
    const [negated, values] = parseFilterValue(query.group)
    if (negated) where.NOT = { assignmentGroups: { hasSome: values } }
    else where.assignmentGroups = { hasSome: values }
  }
  if (query.search) {
    where.OR = [
      { name: { contains: query.search, mode: 'insensitive' } },
      { email: { contains: query.search, mode: 'insensitive' } },
      { username: { contains: query.search, mode: 'insensitive' } },
    ]
  }

  const [items, total, activeCount] = await Promise.all([
    prisma.user.findMany({
      where,
      select: {
        id: true,
        username: true,
        email: true,
        name: true,
        avatar: true,
        role: true,
        status: true,
        assignmentGroups: true,
        skills: true,
        maxWip: true,
        availableForAssignment: true,
        totalTicketsHandled: true,
        lastLoginAt: true,
        // 前端团队页的登录方式列要看有没有开 2FA，是个布尔位，不算敏感信息
        totpEnabled: true,
        createdAt: true,
      },
      orderBy: { [query.sortBy]: query.sortOrder },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.user.count({ where }),
    // 团队页头部的「在岗」数是全租户的事实，不随筛选与分页变
    prisma.user.count({ where: { tenantId, isDeleted: false, status: 'ACTIVE' } }),
  ])

  // 在手量按工单表实算(见 countOpenTicketsByAssignee)；
  // 达标率由 SlaBreach 派生，不落列(见 services/user-metrics)
  const [wipByUser, rateByUser] = await Promise.all([
    countOpenTicketsByAssignee(tenantId, items.map((u) => u.id)),
    getSlaComplianceRates(tenantId, items),
  ])
  const itemsWithWip = items.map((u) => ({
    ...u,
    skills: skillNames(u.skills),
    currentWip: wipByUser.get(u.id) ?? 0,
    slaComplianceRate: rateByUser.get(u.id) ?? null,
  }))

  return c.json({
    success: true,
    data: {
      items: itemsWithWip,
      total,
      activeCount,
      page: query.page,
      limit: query.limit,
      totalPages: Math.ceil(total / query.limit),
    },
  })
})

/**
 * GET /api/users/workload - 人员负载聚合（4-1）
 *
 * why 挂在 users.ts 而不是 dashboard.ts：数据主体是「人」，本文件已经 import 了
 * countOpenTicketsByAssignee / getSlaComplianceRates，GET /api/users 返回的
 * currentWip / slaComplianceRate 与这里必须是同一套口径，同一个文件里最难写歪。
 *
 * why 不加 requireFeature 门禁：人员负载是社区版的基础运营能力（没有它就不知道
 * 该把工单派给谁），FEATURES 里也没有对得上的键。
 *
 * why 不加额外角色门槛：本文件的读接口（GET / 与 GET /:id）对所有已认证用户开放，
 * 且 GET /api/users 早就返回了 currentWip / slaComplianceRate。这里再单独收紧只会
 * 造成「列表能看、看板不能看」的割裂，收紧要收就两处一起收。
 *
 * 必须放在 GET /:id 之前注册 —— 否则 "workload" 会被当成用户 id 吃掉。
 */
userRoutes.get('/workload', async (c) => {
  const tenantId = c.get('tenantId') as string
  const query = workloadQuerySchema.parse(c.req.query())

  const data = await getWorkload(tenantId, { days: query.days, limit: query.limit })

  return c.json({ success: true, data })
})

/**
 * GET /api/users/:id - 用户详情
 */
userRoutes.get('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const user = await prisma.user.findFirst({
    where: { id, tenantId, isDeleted: false },
    select: {
      id: true,
      username: true,
      email: true,
      name: true,
      avatar: true,
      phone: true,
      role: true,
      permissions: true,
      status: true,
      assignmentGroups: true,
      primaryGroup: true,
      skills: true,
      specializations: true,
      maxWip: true,
      workSchedule: true,
      availableForAssignment: true,
      totalTicketsHandled: true,
      avgResolutionTimeMinutes: true,
      lastLoginAt: true,
      totpEnabled: true,
      createdAt: true,
      updatedAt: true,
    },
  })

  if (!user) {
    throw new HTTPException(404, { message: '用户不存在' })
  }

  const [wipByUser, rateByUser] = await Promise.all([
    countOpenTicketsByAssignee(tenantId, [user.id]),
    getSlaComplianceRates(tenantId, [user]),
  ])
  return c.json({
    success: true,
    data: {
      ...user,
      skills: skillNames(user.skills),
      currentWip: wipByUser.get(user.id) ?? 0,
      slaComplianceRate: rateByUser.get(user.id) ?? null,
    },
  })
})

/**
 * POST /api/users - 创建用户
 */
userRoutes.post('/', requireRoles('SOC_MANAGER', 'OPS_ADMIN'), async (c) => {
  const tenantId = c.get('tenantId') as string
  const actor = c.get('user') as AuthUser
  const body = createUserSchema.parse(await c.req.json())

  // 纵向提权防线：不能建高于自身等级的账号（见 services/roles.ts）
  assertCanManageRole(actor.role, body.role)

  // 检查重复
  const existing = await prisma.user.findFirst({
    where: {
      tenantId,
      OR: [{ email: body.email }, { username: body.username }],
      isDeleted: false,
    },
  })

  if (existing) {
    throw new HTTPException(409, { message: '邮箱或用户名已存在' })
  }

  const hashedPassword = await hash(body.password, 12)

  const user = await prisma.user.create({
    data: {
      tenantId,
      username: body.username,
      email: body.email,
      password: hashedPassword,
      name: body.name,
      role: body.role,
      phone: body.phone,
      assignmentGroups: body.assignmentGroups || [],
      skills: body.skills ?? [],
    },
    select: {
      id: true,
      username: true,
      email: true,
      name: true,
      role: true,
      status: true,
      createdAt: true,
    },
  })

  writeAuditLog({
    tenantId, userId: actor.userId, userName: actor.name, type: 'USER_CREATE',
    action: `创建用户 ${user.email}（角色 ${user.role}）`, severity: 'WARNING',
    resourceType: 'User', resourceId: user.id, resourceName: user.name,
    after: { role: user.role, status: user.status },
    ...auditRequestContext(c),
  })

  return c.json({ success: true, data: user }, 201)
})

/**
 * POST /api/users/invite - 邮件邀请：建号 + 发设密码链接
 *
 * why 复用 passwordResetToken 而不另建 InviteToken 表：邀请 = 建号 + 一次性设密码
 * 链接，与忘记密码机制完全一样（token 只存哈希、过期即失效、用后清空、
 * tokenVersion 自增），只是有效期从 1 小时放到 7 天，零迁移。
 * 账号建好时密码是一段随机字节的哈希，没人知道明文，链接失效前只能走邀请链接；
 * 失效了管理员在成员详情里「重置密码」即可，不用删号重邀。
 * 没有启用的 EMAIL 渠道时 400，前端按 /me.tenantSettings.emailInviteAvailable
 * 在打开抽屉前就切回临时密码模式，这里只是兜底。
 */
userRoutes.post('/invite', requireRoles('SOC_MANAGER', 'OPS_ADMIN'), async (c) => {
  const tenantId = c.get('tenantId') as string
  const actor = c.get('user') as AuthUser
  const body = inviteUserSchema.parse(await c.req.json())

  assertCanManageRole(actor.role, body.role)

  const channel = await prisma.notificationChannel.findFirst({
    where: { tenantId, type: 'EMAIL', enabled: true },
  })
  const smtp = channel?.config as SmtpConfig | undefined
  if (!channel || !smtp?.host || !smtp?.fromAddress) {
    throw new HTTPException(400, { message: '未配置邮件渠道，无法发送邀请' })
  }

  const existing = await prisma.user.findFirst({
    where: { tenantId, OR: [{ email: body.email }, { username: body.username }], isDeleted: false },
    select: { id: true },
  })
  if (existing) throw new HTTPException(409, { message: '邮箱或用户名已存在' })

  const { token } = generateResetToken()
  const expiresAt = new Date(Date.now() + 7 * 24 * 3600_000)
  const user = await prisma.user.create({
    data: {
      tenantId,
      username: body.username,
      email: body.email,
      // 不可登录的占位密码：随机 32 字节的哈希，明文谁也没有
      password: await hash(randomBytes(32).toString('hex'), 12),
      name: body.name,
      role: body.role,
      phone: body.phone,
      assignmentGroups: body.assignmentGroups || [],
      skills: body.skills ?? [],
      passwordResetToken: hashResetToken(token),
      passwordResetExpiresAt: expiresAt,
    },
    select: { id: true, username: true, email: true, name: true, role: true, status: true, createdAt: true },
  })

  const websiteDomain = process.env.WEBSITE_DOMAIN || 'http://localhost:5173'
  const acceptUrl = `${websiteDomain}/accept-invite?token=${token}`
  const brand = await loadEmailBrand(tenantId)
  const payload = withEmailBrand(brand, () => renderInvite(user.name, actor.name, acceptUrl, websiteDomain))
  try {
    await sendEmail(channel.id, smtp, { ...payload, to: user.email })
  } catch (err) {
    // 邮件没发出去，号留着没意义：删掉让管理员改好渠道再邀，免得撞「邮箱已存在」
    await prisma.user.delete({ where: { id: user.id } })
    throw new HTTPException(502, { message: `邀请邮件发送失败：${err instanceof Error ? err.message : String(err)}` })
  }

  writeAuditLog({
    tenantId, userId: actor.userId, userName: actor.name, type: 'USER_CREATE',
    action: `邮件邀请用户 ${user.email}`, resourceType: 'User', resourceId: user.id, resourceName: user.name,
  })

  return c.json({ success: true, data: user }, 201)
})

/**
 * PATCH /api/users/:id - 更新用户
 */
userRoutes.patch('/:id', requireRoles('SOC_MANAGER', 'OPS_ADMIN'), async (c) => {
  const tenantId = c.get('tenantId') as string
  const actor = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = updateUserSchema.parse(await c.req.json())

  const existing = await prisma.user.findFirst({
    where: { id, tenantId, isDeleted: false },
  })

  if (!existing) {
    throw new HTTPException(404, { message: '用户不存在' })
  }

  // 纵向提权防线：改自己的 role/status 一律拒绝（自我提权 / 自我解封）；
  // 被改的人现有角色与目标角色都不能高于操作者（见 services/roles.ts）
  if (id === actor.userId && (body.role !== undefined || body.status !== undefined)) {
    throw new HTTPException(400, { message: '不能修改自己的角色或状态' })
  }
  assertCanManageRole(actor.role, existing.role)
  if (body.role !== undefined) assertCanManageRole(actor.role, body.role)
  // 表单每次都带 skills；技能名没变就不写，免得把旧的 { name, level } 对象冲成字符串、还记一条没人做过的改动
  if (body.skills && JSON.stringify(body.skills) === JSON.stringify(skillNames(existing.skills))) delete body.skills

  const user = await prisma.user.update({
    where: { id },
    data: body,
    select: {
      id: true,
      username: true,
      email: true,
      name: true,
      role: true,
      status: true,
      updatedAt: true,
    },
  })

  // 角色变更 = 权限变更（PCI DSS 10.2.1.5），单独成类、CRITICAL；其余字段归 USER_UPDATE
  const auditBase = {
    tenantId, userId: actor.userId, userName: actor.name,
    resourceType: 'User', resourceId: id, resourceName: existing.name,
    ...auditRequestContext(c),
  }
  if (body.role !== undefined && body.role !== existing.role) {
    writeAuditLog({
      ...auditBase, type: 'USER_ROLE_CHANGE', severity: 'CRITICAL',
      action: `变更用户角色 ${existing.role} → ${body.role}`,
      before: { role: existing.role }, after: { role: body.role },
    })
  }
  const changed = (Object.keys(body) as (keyof typeof body)[]).filter(
    (k) => k !== 'role' && body[k] !== undefined && JSON.stringify(body[k]) !== JSON.stringify(existing[k as keyof typeof existing])
  )
  if (changed.length > 0) {
    const disabling = body.status === 'INACTIVE' || body.status === 'SUSPENDED'
    writeAuditLog({
      ...auditBase,
      type: disabling && body.status !== existing.status ? 'USER_DISABLE' : 'USER_UPDATE',
      severity: changed.includes('status') ? 'WARNING' : 'INFO',
      action: `更新用户（${changed.join(', ')}）`,
      before: Object.fromEntries(changed.map((k) => [k, existing[k as keyof typeof existing] ?? null])),
      after: Object.fromEntries(changed.map((k) => [k, body[k]])),
    })
  }

  return c.json({ success: true, data: user })
})

/**
 * DELETE /api/users/:id - 软删除用户
 */
// ========== 管理员重置他人密码 ==========

/**
 * POST /api/users/:id/password：管理角色给本租户用户设新密码。
 * 改自己走 /api/account/password（要验旧密码）。tokenVersion 自增作废被改者
 * 所有会话，与忘记密码链路一致；新密码必须过 passwordSchema 策略。
 */
userRoutes.post('/:id/password', requireRoles('SOC_MANAGER', 'OPS_ADMIN'), async (c) => {
  const user = c.get('user') as AuthUser
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')
  if (id === user.userId) {
    throw new HTTPException(400, { message: '修改自己的密码请到账户安全页' })
  }
  const { password } = z.object({ password: passwordSchema }).parse(await c.req.json())

  const existing = await prisma.user.findFirst({
    where: { id, tenantId, isDeleted: false },
    select: { id: true, role: true, name: true },
  })
  if (!existing) throw new HTTPException(404, { message: '用户不存在' })
  assertCanManageRole(user.role, existing.role)

  await prisma.user.update({
    where: { id },
    data: { password: await hash(password, 12), tokenVersion: { increment: 1 } },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'USER_PASSWORD_RESET', action: '重置用户密码',
    resourceType: 'User', resourceId: id, resourceName: existing.name,
    severity: 'WARNING',
  })

  return c.json({ success: true })
})

userRoutes.delete('/:id', requireRoles('SOC_MANAGER', 'OPS_ADMIN'), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  if (id === user.userId) {
    throw new HTTPException(400, { message: '不能删除自己' })
  }

  // 校验目标用户属于当前租户,防止跨租户删除
  const existing = await prisma.user.findFirst({
    where: { id, tenantId, isDeleted: false },
    select: { id: true, role: true, name: true },
  })

  if (!existing) {
    throw new HTTPException(404, { message: '用户不存在' })
  }

  assertCanManageRole(user.role, existing.role)

  // 删人不只是置删除标记：名下未结工单、关注、组成员、指派给他的待审批步骤
  // 都要一起摘掉，否则工单挂在一个已删账号上无人处置，审批永远 PENDING。
  // 选自动取消指派而不是 400 挡下：离职下线不该被一张单卡住，改派由看板上
  // 「未指派」的信号触发。全部放同一事务，删一半失败会留下更乱的状态。
  const openTickets = await prisma.ticket.findMany({
    where: { tenantId, assigneeId: id, isDeleted: false, status: { in: OPEN_TICKET_STATUSES as TicketStatus[] } },
    select: { id: true },
  })
  const openTicketIds = openTickets.map((t) => t.id)

  await prisma.$transaction([
    prisma.user.update({
      where: { id },
      data: { isDeleted: true, deletedAt: new Date(), isActive: false, assignmentGroups: [] },
    }),
    prisma.ticket.updateMany({
      where: { id: { in: openTicketIds } },
      data: { assigneeId: null },
    }),
    prisma.ticketTimeline.createMany({
      data: openTicketIds.map((ticketId) => ({
        ticketId,
        action: 'UNASSIGNED',
        description: tr(`负责人 ${existing.name} 的账号已删除，自动取消指派`, `Unassigned automatically: the account of ${existing.name} was deleted`),
        performedById: user.userId,
        performedByName: user.name,
        isAutomatic: true,
        metadata: {
          reason: 'USER_DELETED',
          deletedUserId: id,
          // 与其他转派路径同一口径；组不动，两边都记 null（不算组变更）
          ...ownershipMetadata({
            fromAssigneeId: id ?? null, fromAssigneeName: existing.name ?? null, toAssigneeId: null, toAssigneeName: null, fromGroup: null, toGroup: null,
          }),
        },
      })),
    }),
    prisma.ticketWatcher.deleteMany({ where: { tenantId, userId: id } }),
    // 指定到人的待审批步骤退化为按该人原角色审批（指定到人时角色已在建审批时校验过）；
    // 不能直接 SKIPPED：只有一步的审批会因此变成 APPROVED，等于删个人就绕过审批。
    prisma.approvalStep.updateMany({
      where: { approverId: id, status: 'PENDING', approval: { tenantId } },
      data: { approverId: null, approverName: null, approverRole: existing.role },
    }),
  ])

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'USER_DELETE', action: '删除用户',
    resourceType: 'User', resourceId: id, resourceName: existing.name,
    description: openTicketIds.length > 0 ? `自动取消指派 ${openTicketIds.length} 张未结工单` : undefined,
    severity: 'WARNING',
  })

  return c.json({ success: true, data: { unassignedTickets: openTicketIds.length } })
})
