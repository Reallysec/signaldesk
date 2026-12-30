// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { z } from 'zod'
import { HTTPException } from 'hono/http-exception'
import { bodyLimit } from 'hono/body-limit'
import { prisma } from '../lib/prisma'
import type { Prisma } from '@prisma/client'
import { pageQuery, limitQuery } from '../lib/pagination'
import { generateTicketNumber } from '../lib/ticket-number'
import { HUMAN_CLOSURE_CODES, RELATION_TYPES } from '../domain/enums'
import { CLOSURE_NOTE_MAX } from '../services/closure'
import { COMMENT_BODY_MAX } from '../domain/text-limits'
import { slaAttachQueue, aiTriageQueue } from '../lib/queue'
import { triggerNotification } from '../services/notification'
import { writeAuditLog } from '../services/audit'
import { auditBeforeExport, auditRequestContext } from '../services/audit-view'
import { AiEmptyAnswerError, getActiveAiConfig, callAi, createEgressMasker, requireAnswer } from '../services/ai'
import {
  AiQuotaExceededError,
  parseGuardFeatures,
  sanitizeAiOutput,
} from '../services/ai-guardrail'
import { afterTicketCreated, changeTicketStatus, type StatusTicket } from '../services/ticket-lifecycle'
import { postTicketComment } from '../services/ticket-comment-post'
import { rematchSlaOnPriorityChange } from '../services/sla'
import { enqueueAutomation, buildTicketFacts } from '../services/automation-events'
import { describeOwnershipChange, groupChanged, loadUserNames, ownershipMetadata, type OwnershipChange } from '../services/ownership-change'
import { getTicketSurvey } from '../services/survey'
import { resolveLang, tr } from '../lib/locale'
import { AI_PROMPTS, DATE_LOCALE, FIELD_LABELS } from '../services/ai-prompts'
import { saveObject, readObject, deleteObject } from '../lib/storage'
import { safeDownloadContentType } from '../lib/upload-guard'
import { logger } from '../lib/logger'
import { auth, requireRoles, type AuthUser } from '../middleware/auth'
import { eventBus } from '../lib/event-bus'
import type { AppEnv } from '../types'

export const ticketRoutes = new Hono<AppEnv>()

// 所有路由需要认证
ticketRoutes.use('*', auth())

// ========== Schemas ==========

// 描述上限 64KB：标题早有 max(200)，描述却完全不限长，实测 2MB 正文照单全收
// 直接进库。工单描述是给人读的，64KB 足够；再大的证据应该走附件。
const DESCRIPTION_MAX = 64 * 1024

const createTicketSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().min(1).max(DESCRIPTION_MAX),
  priority: z.enum(['P1', 'P2', 'P3', 'P4']),
  source: z.enum(['SIEM', 'API', 'MANUAL', 'CUSTOMER']),
  category: z.string().optional(),
  subcategory: z.string().optional(),
  tags: z.array(z.string()).optional(),
  assignmentGroup: z.string().optional(),
  assigneeId: z.string().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
  templateId: z.string().optional(),
  // 受影响资产（CMDB 关联）。上限 50：一张工单挂几十个资产已属异常，
  // 无上限的话一次请求就能把 GIN 索引撑爆
  assetIds: z.array(z.string()).max(50).optional(),
})

const updateTicketSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(DESCRIPTION_MAX).optional(),
  priority: z.enum(['P1', 'P2', 'P3', 'P4']).optional(),
  // 分类 / 分派组接受 null 表示清空，否则前端只能传空串
  category: z.string().nullable().optional(),
  subcategory: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
  assignmentGroup: z.string().nullable().optional(),
  assigneeId: z.string().nullable().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
  assetIds: z.array(z.string()).max(50).optional(),
})

// 与前端 app/features/tickets/components/ticket-columns.tsx 的 TICKET_SORTABLE_COLUMNS 同源
const TICKET_SORTABLE_COLUMNS = [
  'ticketNumber', 'title', 'status', 'priority', 'category', 'createdAt', 'updatedAt',
] as const

const listQuerySchema = z.object({
  page: pageQuery,
  limit: limitQuery(25),
  status: z.string().optional(),
  priority: z.string().optional(),
  assigneeId: z.string().optional(),
  unassigned: z.string().optional(),   // 'true' → 仅未分配
  favorited: z.string().optional(),    // 'true' → 仅当前用户收藏的
  slaBreached: z.string().optional(),  // 'true' → 仅 SLA 已违约的
  assetId: z.string().optional(),      // 仅关联了该资产的工单
  createdById: z.string().optional(),  // 仅该用户创建的（服务门户「我提交的工单」）
  source: z.string().optional(),
  category: z.string().optional(),
  search: z.string().optional(),
  // 白名单：sortBy 直接进 Prisma orderBy，自由串（关系字段、不存在的列）会打出 500。
  // 非法值回落默认而不是 400：排序是显示偏好，客户端传歪了该给个合理页面
  sortBy: z.enum(TICKET_SORTABLE_COLUMNS).catch('createdAt'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
})


// ========== 状态机 ==========
// 纯函数实现，独立于路由；便于测试。
import { TICKET_STATUSES, TERMINAL_STATUSES } from '../services/ticket-state-machine'
import { assertAssetsInTenant } from '../services/tenant-guard'
import {
  isReporter,
  reporterTicketOverrides,
  applyCustomFieldsPatch,
  stripReservedCustomFields,
  REPORTER_TICKET_SELECT,
  REPORTER_COMMENT_SELECT,
  toReporterComments,
} from '../services/portal'
import { ticketScopeWhereFor, filterUsersWhoCanSeeTicket, resolveTicketScopeFor, ticketMatchesScope } from '../services/access-scope'
import { peerRefsOf, redactRelationEntry } from '../services/relation-timeline'
import { csvRow } from '../lib/csv'
import { resolveMentionRecipients } from '../services/mentions'
import {
  WORKLOG_MAX_MINUTES,
  listTicketWorklogs,
  createWorklog,
  findWorklog,
  updateWorklog,
  deleteWorklog,
} from '../services/worklog'
import { listWatchers, addWatcher, removeWatcher } from '../services/watcher'
import { mailReplyHint } from '../services/mail-reply'
import { blankToNull } from '../lib/blank-to-null'

/**
 * 校验 assigneeId 属于当前租户。
 *
 * why：assigneeId 是请求体里的自由字符串，此前直接写进 Ticket.assigneeId，
 * 没有任何归属校验 —— 攻击者填一个**别的租户**的 userId，工单就被挂到外人名下。
 * 后果不只是数据脏：triggerNotification 会按 assigneeId 建通知，把本租户工单的
 * 标题推送给另一个租户的用户，是实打实的跨租户信息泄露。
 * 建单 / 改单 / 批量指派三条路径共用这一个校验。
 */
async function assertAssigneeInTenant(assigneeId: string | null | undefined, tenantId: string) {
  if (!assigneeId) return null
  const ok = await prisma.user.findFirst({
    where: { id: assigneeId, tenantId, isDeleted: false, isActive: true },
    select: { id: true, name: true, role: true },
  })
  if (!ok) throw new HTTPException(400, { message: '指派对象不存在或不属于当前租户' })
  // why：CUSTOMER_USER 是报单方，告警侧 ALERT_TRIAGE_ROLES 已把他们排除在分诊之外。
  // 把工单挂到客户名下会让工单永远无人处置，还会把内部处置通知推给客户。
  if (ok.role === 'CUSTOMER_USER') {
    throw new HTTPException(400, { message: '客户联系人无处置权限，不能作为工单负责人' })
  }
  return ok
}

/**
 * 终态（RESOLVED / CLOSED）工单只允许改标签和自定义字段。
 *
 * why：结案后仍能改标题、优先级、负责人、登记工时，等于结案记录随时可被改写，
 * 审计链和绩效口径都失真。要改别的先 REOPENED，那才是留痕的正规路径。
 * 标签 / 自定义字段放行：归档打标是结案后的常规动作，不影响处置事实。
 */
const TERMINAL_EDITABLE_FIELDS = new Set(['tags', 'customFields'])

function isTerminal(ticket: { status: string }) {
  return (TERMINAL_STATUSES as readonly string[]).includes(ticket.status)
}

function assertTicketOpen(ticket: { status: string }) {
  if (isTerminal(ticket)) throw new HTTPException(409, { message: '工单已结案，请先重开工单再修改' })
}

/** 字段更新（指派 / 优先级等）落库之后的收尾：自动化规则 + SSE。单条 PATCH 与批量共用。 */
function afterTicketUpdated(
  tenantId: string,
  ticket: Record<string, any>,
  createdById: string | null
) {
  enqueueAutomation({
    tenantId,
    trigger: 'TICKET_UPDATED',
    entityType: 'TICKET',
    entityId: ticket.id,
    facts: { ...buildTicketFacts(ticket), createdById },
    depth: 0,
  })
  eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId: ticket.id, ticketNumber: ticket.ticketNumber, title: ticket.title, priority: ticket.priority, status: ticket.status } })
}

/**
 * 按可见范围取一张单，取不到一律 404。
 *
 * why 收口成一个函数：记录级可见范围（GROUP 模式）此前只挂在列表 / 详情 / 评论上，
 * PATCH、改状态、删除、附件、工时、关注人、关联、剧本、AI 分析都只查 tenantId ——
 * 看不到的单子照样能改能删。所有 /:id* 路由统一从这里取单，新增路由也走这里。
 * 404 而不是 403：不让调用方靠状态码探测范围外的工单是否存在（与详情口径一致）。
 */
async function ticketInScopeWhere(user: AuthUser, tenantId: string, id: string) {
  return { id, tenantId, isDeleted: false, ...(await ticketScopeWhereFor(user, tenantId)) }
}

async function loadTicketInScope<A extends Omit<Prisma.TicketFindFirstArgs, 'where'>>(
  user: AuthUser,
  tenantId: string,
  id: string,
  args?: A
): Promise<NonNullable<Prisma.Result<typeof prisma.ticket, A, 'findFirst'>>> {
  const ticket = await prisma.ticket.findFirst({
    ...(args as object),
    where: await ticketInScopeWhere(user, tenantId, id),
  })
  if (!ticket) throw new HTTPException(404, { message: '工单不存在' })
  return ticket as unknown as NonNullable<Prisma.Result<typeof prisma.ticket, A, 'findFirst'>>
}

// ========== Routes ==========

/**
 * 由列表查询参数构造 Prisma where。
 *
 * why 抽成函数：列表和导出必须看到同一批工单，否则「导出当前筛选结果」名不副实。
 * 此前两处各写一份，导出漏掉了 slaBreached —— 在 SLA 视图下点导出会拿到全部工单。
 */
async function buildTicketWhere(
  query: z.infer<typeof listQuerySchema>,
  tenantId: string,
  user: AuthUser
) {
  const userId = user.userId
  // 记录级可见范围收口在这里：列表与导出共用这一个函数，各写一遍必然漏掉一条，
  // 而漏掉的那条就是绕过口（范围口径见 services/access-scope.ts）
  // 可见范围放进 AND，不能摊开到顶层：下面的 assigneeId / createdById 筛选由请求方给，
  // 同名键会把范围整个盖掉（门户客户曾能用 ?createdById=<别人> 读到别人的单）
  const where: any = {
    tenantId,
    isDeleted: false,
    AND: [await ticketScopeWhereFor(user, tenantId)],
  }

  if (query.status) {
    where.status = { in: query.status.split(',') }
  }
  if (query.priority) {
    where.priority = { in: query.priority.split(',') }
  }
  if (query.unassigned === 'true') {
    where.assigneeId = null
  } else if (query.assigneeId) {
    where.assigneeId = query.assigneeId
  }
  if (query.createdById) {
    where.createdById = query.createdById
  }
  // 仅显示当前用户收藏的工单
  if (query.favorited === 'true') {
    const favs = await prisma.favorite.findMany({
      where: { userId, tenantId, type: 'TICKET' },
      select: { targetId: true },
    })
    where.id = { in: favs.map((f) => f.targetId) }
  }
  // 仅显示 SLA 已违约的工单（仪表盘「SLA 违约」卡片的下钻目标）
  // ponytail: 先取违约工单 id 再 IN 过滤。SlaBreach 没有到 Ticket 的关系字段，
  // 走不了 relation filter；违约单在正常运营下是小集合。真的涨到万级时，
  // 给 Ticket 加一个 slaBreached 布尔列并在写入违约时同步维护。
  if (query.slaBreached === 'true') {
    const breached = await prisma.slaBreach.groupBy({
      by: ['ticketId'],
      where: { tenantId },
    })
    const ids = breached.map((b) => b.ticketId)
    where.id = where.id
      ? { in: (where.id.in as string[]).filter((x) => ids.includes(x)) }
      : { in: ids }
  }
  if (query.assetId) {
    where.assetIds = { has: query.assetId }
  }
  if (query.source) {
    where.source = query.source
  }
  if (query.category) {
    where.category = query.category
  }
  if (query.search) {
    where.AND.push({
      OR: [
        { title: { contains: query.search, mode: 'insensitive' } },
        { ticketNumber: { contains: query.search, mode: 'insensitive' } },
        { description: { contains: query.search, mode: 'insensitive' } },
      ],
    })
  }

  return where
}

/**
 * GET /api/tickets - 工单列表
 */
ticketRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const query = listQuerySchema.parse(c.req.query())

  const where = await buildTicketWhere(query, tenantId, user)
  const page = {
    where,
    orderBy: { [query.sortBy]: query.sortOrder },
    skip: (query.page - 1) * query.limit,
    take: query.limit,
  }

  const [items, total] = await Promise.all([
    // 报单人与详情接口用同一份字段白名单：整行返回会把研判摘要、处理组、关联告警带给客户
    isReporter(user)
      ? prisma.ticket.findMany({ ...page, select: REPORTER_TICKET_SELECT })
      : prisma.ticket.findMany({
          ...page,
          include: { assignee: { select: { id: true, name: true, avatar: true } } },
        }),
    prisma.ticket.count({ where }),
  ])

  return c.json({
    success: true,
    data: {
      items,
      total,
      page: query.page,
      limit: query.limit,
      totalPages: Math.ceil(total / query.limit),
    },
  })
})

/**
 * GET /api/tickets/export - 导出当前筛选结果为 CSV
 *
 * 复用列表的全部筛选条件，但不分页（上限 5000 行），导出整个匹配集。
 * 注意：必须定义在 GET /:id 之前，否则 "export" 会被当作 :id。
 */
/**
 * GET /api/tickets/facets - 当前用户可见工单里出现过的分类与处理组
 *
 * 喂给顶栏的全局作用域切换器和列表页的筛选下拉。
 *
 * why 不复用 /api/user-groups：那条是 SOC_MANAGER|OPS_ADMIN 加企业版门禁，
 * 而这个列表 L1 分析师也得能拉到。
 * why 从工单反查而不是从配置表读：切换器是用来过滤工单的，列出一个筛完一张
 * 工单都没有的值，等于给用户一个必定空手而归的选项。
 * why 两个维度一起给：处理组由自动指派规则写入，未配规则的部署里全是 null，
 * 而分类一直有值。前端按哪个维度过滤取决于哪个有数据，两个都拿才判断得了。
 *
 * 作用域跟列表完全一致：租户加记录级可见范围，看不到的工单不会泄露它的分类名。
 * 必须定义在 GET /:id 之前，否则 "facets" 会被当成 :id。
 */
ticketRoutes.get('/facets', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser

  const scope = {
    tenantId,
    isDeleted: false,
    ...(await ticketScopeWhereFor(user, tenantId)),
  }

  const [categories, alertCategories, groups] = await Promise.all([
    prisma.ticket.groupBy({
      by: ['category'],
      where: { ...scope, category: { not: null } },
      _count: { _all: true },
      orderBy: { category: 'asc' },
    }),
    // 告警的分类是另一套词汇（工单是「漏洞管理」「恶意通信」，告警是「威胁检测」
    // 「运维监控」）。全站作用域切换器要同时管这两个页面，只列工单那套的话，
    // 选中任何一个值告警页都会空，用户看到的是「告警没了」而不是「这个分类下没有告警」
    prisma.alert.groupBy({
      by: ['category'],
      where: { tenantId, category: { not: null } },
      _count: { _all: true },
      orderBy: { category: 'asc' },
    }),
    prisma.ticket.groupBy({
      by: ['assignmentGroup'],
      where: { ...scope, assignmentGroup: { not: null } },
      _count: { _all: true },
      orderBy: { assignmentGroup: 'asc' },
    }),
  ])

  // 两边并集，各带各的计数，前端一眼看得出选这个值在哪个页面有东西
  const merged = new Map<string, { name: string; ticketCount: number; alertCount: number }>()
  for (const row of categories) {
    const name = row.category as string
    merged.set(name, { name, ticketCount: row._count._all, alertCount: 0 })
  }
  for (const row of alertCategories) {
    const name = row.category as string
    const existing = merged.get(name)
    if (existing) existing.alertCount = row._count._all
    else merged.set(name, { name, ticketCount: 0, alertCount: row._count._all })
  }

  return c.json({
    success: true,
    data: {
      categories: [...merged.values()].sort((a, b) => a.name.localeCompare(b.name)),
      groups: groups.map((r) => ({
        name: r.assignmentGroup as string,
        ticketCount: r._count._all,
      })),
    },
  })
})

ticketRoutes.get('/export', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const query = listQuerySchema.parse(c.req.query())

  const where = await buildTicketWhere(query, tenantId, user)

  const items = await prisma.ticket.findMany({
    where,
    include: { assignee: { select: { name: true } } },
    orderBy: { [query.sortBy]: query.sortOrder },
    take: 5000,
  })

  // CSV 转义统一走 lib/csv.ts：标题多半来自告警（外部可控），除了结构转义还要
  // 中和 =HYPERLINK(...) 这类公式注入，否则分析师用 Excel 打开导出文件就会执行
  const headers = ['工单编号', '标题', '状态', '优先级', '来源', '分类', '负责人', '创建时间', '更新时间']
  const rows = items.map((it) =>
    csvRow([
      it.ticketNumber, it.title, it.status, it.priority, it.source,
      it.category || '', it.assignee?.name || '',
      it.createdAt.toISOString(), it.updatedAt.toISOString(),
    ])
  )
  // BOM 让 Excel 正确识别 UTF-8
  const csv = '﻿' + [headers.join(','), ...rows].join('\n')

  // 先落审计再给文件；metadata 只放校验过的查询参数，不放原始 query（可能夹带任意字节）
  await auditBeforeExport({
    tenantId, userId: user.userId, userName: user.name,
    type: 'DATA_EXPORT', action: `导出工单 CSV（${items.length} 条）`, severity: 'WARNING',
    resourceType: 'Ticket',
    metadata: { rows: items.length, filter: query },
    ...auditRequestContext(c),
  })

  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="tickets-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  })
})

/**
 * GET /api/tickets/:id - 工单详情
 */
ticketRoutes.get('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  /*
   * 报单人走一条**收窄的**详情：范围限制到自己创建的单子，返回字段走白名单。
   * why 单独一条而不是在下面那个 include 里删几个字段：那个 include 会带出
   * 时间线、内部评论、附件、派工解释、AI 研判 —— 是内部处置全过程。
   * 用黑名单删字段的话，以后每加一个字段都默认对客户可见（本轮就加了
   * assetIds / resolvedAt 两个）。
   */
  const scopeWhere = await ticketScopeWhereFor(user, tenantId)

  if (isReporter(user)) {
    const own = await prisma.ticket.findFirst({
      where: { id, tenantId, isDeleted: false, ...scopeWhere },
      select: { ...REPORTER_TICKET_SELECT, comments: REPORTER_COMMENT_SELECT },
    })
    if (!own) throw new HTTPException(404, { message: '工单不存在' })
    const { comments, ...fields } = own
    return c.json({ success: true, data: { ...fields, comments: toReporterComments(comments, user.userId) } })
  }

  const ticket = await prisma.ticket.findFirst({
    where: { id, tenantId, isDeleted: false, ...scopeWhere },
    include: {
      assignee: { select: { id: true, name: true, avatar: true, email: true } },
      // role：前端据此判断报单人是不是客户（评论默认内部时提示客户看不到）
      createdBy: { select: { id: true, name: true, role: true } },
      closedBy: { select: { id: true, name: true } },
      timeline: { orderBy: { createdAt: 'desc' } },
      escalations: { orderBy: { createdAt: 'desc' } },
      attachments: true,
      comments: { orderBy: { createdAt: 'desc' } },
      // 对端已软删的关联不返回：点进去只会 404。反向那条挂在被删工单名下，
      // 随它一起不可见，不必再清。
      // 对端也按查看人的可见范围过滤：攻击链自动关联、别人手工建的关联都可能指向别组的单，
      // 不过滤就能从关联区块读到范围外工单的标题与状态（GROUP 模式的绕过口）
      relations: {
        where: { targetTicket: { isDeleted: false, tenantId, ...scopeWhere } },
        include: { targetTicket: { select: { id: true, ticketNumber: true, title: true, status: true } } },
      },
    },
  })

  if (!ticket) {
    throw new HTTPException(404, { message: '工单不存在' })
  }

  // 范围外的关联只给个数（前端显示「另有 N 张你无权查看的关联工单」）；时间线里关联类记录的对端单号同样收掉
  const scoped = Object.keys(scopeWhere).length > 0
  // 用「总数 − 可见数」而不是 NOT(scopeWhere)：范围条件里的列可为空（assigneeId / assignmentGroup），
  // SQL 三值逻辑下 NOT(NULL OR …) 是 NULL，范围外的单反而一张都数不到
  const hiddenRelationCount = scoped
    ? (await prisma.ticketRelation.count({
        where: { sourceTicketId: ticket.id, targetTicket: { isDeleted: false, tenantId } },
      })) - ticket.relations.length
    : 0
  if (scoped) ticket.timeline = await redactRelationTimeline(user, tenantId, ticket.id, ticket.timeline)

  // 查询关联告警的原始日志
  let relatedAlerts: any[] = []
  if (ticket.relatedAlertIds.length > 0) {
    relatedAlerts = await prisma.alert.findMany({
      where: { id: { in: ticket.relatedAlertIds }, tenantId },
      select: {
        id: true,
        alertId: true,
        sourcePlatform: true,
        title: true,
        severity: true,
        rawPayload: true,
        alertTime: true,
        // SIEM 回写状态（soc/connectors/siem-sync.ts 按告警逐条写），详情页「SIEM 同步」展示
        closedInSiem: true,
        closedInSiemAt: true,
        siemCloseError: true,
      },
      orderBy: { alertTime: 'desc' },
    })
  }

  // 满意度评价：只对内部视图返回，且只在客户已提交后才有内容。
  // 报单人走的是上面那条收窄的白名单分支，看不到这里 —— 客户不该在详情页
  // 回看自己打的分（一次性提交，见 services/survey.ts）。
  const survey = await getTicketSurvey(tenantId, ticket.id)

  // 外部发件人邮件建单的单子：评论框切到对外时提示「将通过邮件发送给 <地址>」。
  // 只在内部视图返回（报单人分支走白名单，不经过这里）
  const mailReply = await mailReplyHint(tenantId, ticket)

  return c.json({ success: true, data: { ...ticket, relatedAlerts, survey, hiddenRelationCount, mailReply } })
})

/**
 * 关联类时间线（手工关联、复发关联、攻击链）里查看人看不到的对端：单号摘掉、描述改计数
 * （services/relation-timeline）。对端按 metadata 的 id 与 description 里的单号一次查齐，
 * 用内存版范围判定（ticketMatchesScope）逐张判，不按条数查库。
 * 已解除的关联也要收：关联区块里没有了，时间线里的单号还在。
 */
async function redactRelationTimeline<E extends { action: string; description: string; metadata: unknown }>(
  user: AuthUser,
  tenantId: string,
  selfId: string,
  timeline: E[]
): Promise<E[]> {
  const ids = new Set<string>()
  const numbers = new Set<string>()
  for (const e of timeline) {
    const refs = peerRefsOf(e)
    refs.ids.forEach((v) => ids.add(v))
    refs.numbers.forEach((v) => numbers.add(v))
  }
  if (ids.size === 0 && numbers.size === 0) return timeline
  const [scope, peers] = await Promise.all([
    resolveTicketScopeFor(user, tenantId),
    prisma.ticket.findMany({
      where: { tenantId, id: { not: selfId }, OR: [{ id: { in: [...ids] } }, { ticketNumber: { in: [...numbers] } }] },
      select: { id: true, ticketNumber: true, createdById: true, assigneeId: true, assignmentGroup: true },
    }),
  ])
  const hiddenPeers = peers.filter((p) => !ticketMatchesScope(scope, user, p))
  if (hiddenPeers.length === 0) return timeline
  const hidden = { ids: new Set(hiddenPeers.map((p) => p.id)), numbers: new Set(hiddenPeers.map((p) => p.ticketNumber)) }
  return timeline.map((e) => redactRelationEntry(e, hidden))
}

/**
 * POST /api/tickets - 创建工单
 */
ticketRoutes.post('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = createTicketSchema.parse(await c.req.json())

  await assertAssigneeInTenant(body.assigneeId, tenantId)
  if (body.assetIds?.length) {
    await assertAssetsInTenant(body.assetIds, tenantId).catch(() => {
      throw new HTTPException(400, { message: '存在不属于当前租户的资产' })
    })
  }

  const ticketNumber = await generateTicketNumber(tenantId)

  /*
   * 报单人提交的这几个字段一律覆盖，而不是校验后报错：它们对报单人没有任何
   * 合法用途，报错只会让门户表单难用；放行则意味着客户能把工单直接指派给
   * 某个分析师，或把 source 伪造成 SIEM 混进自动化规则的触发条件。
   * P1 也不给：定级是分诊的职责，不是报单人的（人人都会勾最高级）。
   */
  const reporter = isReporter(user)
  const overrides = reporter ? reporterTicketOverrides() : {}
  const priority = reporter && body.priority === 'P1' ? 'P2' : body.priority

  const ticket = await prisma.ticket.create({
    data: {
      tenantId,
      ticketNumber,
      title: body.title,
      description: body.description,
      priority,
      source: body.source,
      status: 'NEW',
      category: body.category !== undefined ? blankToNull(body.category) : undefined,
      subcategory: body.subcategory !== undefined ? blankToNull(body.subcategory) : undefined,
      tags: body.tags || [],
      assignmentGroup: body.assignmentGroup,
      assigneeId: body.assigneeId,
      customFields: stripReservedCustomFields(body.customFields) as any,
      templateId: body.templateId,
      assetIds: body.assetIds ? [...new Set(body.assetIds)] : [],
      createdById: user.userId,
      currentLevel: 'L1',
      ...overrides,
      timeline: {
        create: {
          action: 'CREATED',
          description: tr(`工单由 ${user.name} 创建`, `Created by ${user.name}`),
          performedById: user.userId,
          performedByName: user.name,
        },
      },
    },
    include: {
      assignee: { select: { id: true, name: true, avatar: true } },
    },
  })

  // 异步挂载 SLA 规则
  await slaAttachQueue.add('attach', { ticketId: ticket.id, tenantId })

  // AI 自动分诊（异步，失败重试 2 次，不阻塞建单）。
  // 商业特征：收费的是**入库自动触发**这一下；详情页手动点的「重新分诊」和按需
  // AI 分诊 + 自动分派。读 ticket.assigneeId 而不是 body.assigneeId：报单人提交的
  // assigneeId 已被 overrides 抹掉，看 body 会误判成「已手动指派」，客户报的单从此永远无人分派。
  await afterTicketCreated(ticket.id, tenantId, { autoAssign: !ticket.assigneeId })

  // 触发通知: 工单创建
  triggerNotification('TICKET_CREATED', {
    id: ticket.id,
    tenantId,
    ticketNumber: ticket.ticketNumber,
    title: ticket.title,
    priority: ticket.priority,
    status: ticket.status,
    description: ticket.description,
    assigneeId: ticket.assigneeId,
    assigneeName: ticket.assignee?.name,
    createdById: user.userId,
    actorId: user.userId,
  })

  // 自动化规则：建单触发（depth=0，业务侧发起的触发一律从 0 起算）
  enqueueAutomation({
    tenantId,
    trigger: 'TICKET_CREATED',
    entityType: 'TICKET',
    entityId: ticket.id,
    facts: { ...buildTicketFacts(ticket), createdById: user.userId },
    depth: 0,
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'TICKET_CREATE', action: '创建工单',
    description: `创建工单 ${ticket.ticketNumber}: ${ticket.title}`,
    resourceType: 'Ticket', resourceId: ticket.id, resourceName: ticket.ticketNumber,
  })

  const data = reporter
    ? Object.fromEntries(Object.keys(REPORTER_TICKET_SELECT).map((k) => [k, ticket[k as keyof typeof ticket]]))
    : ticket
  return c.json({ success: true, data }, 201)
})

/**
 * PATCH /api/tickets/:id - 更新工单
 */
ticketRoutes.patch('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = updateTicketSchema.parse(await c.req.json())

  const existing = await loadTicketInScope(user, tenantId, id)

  if (isTerminal(existing) && Object.keys(body).some((k) => !TERMINAL_EDITABLE_FIELDS.has(k))) {
    throw new HTTPException(409, { message: '工单已结案，只能修改标签和自定义字段，其他修改请先重开工单' })
  }

  const newAssignee = await assertAssigneeInTenant(body.assigneeId, tenantId)
  // 跨租户防线：assetIds 是客户端直接给的裸 id 数组，不校验就能把别的租户的资产
  // 挂上来，随后「按资产查工单」会把两个租户的工单串到一起
  if (body.assetIds !== undefined) {
    await assertAssetsInTenant(body.assetIds, tenantId).catch(() => {
      throw new HTTPException(400, { message: '存在不属于当前租户的资产' })
    })
  }

  // 构建时间线描述
  const changes: string[] = []
  if (body.priority && body.priority !== existing.priority) changes.push(`${tr('优先级', 'Priority')}: ${existing.priority} → ${body.priority}`)
  const assigneeChanged = body.assigneeId !== undefined && body.assigneeId !== existing.assigneeId
  // 负责人 / 负责组变更单独记一条 ASSIGNED（清空负责人记 UNASSIGNED，只改组记 GROUP_CHANGED），写明从谁
  // 转给谁；与批量、分派规则、升级同一口径（services/ownership-change），升级策略的「最近一次改派」也认得出来
  const next: OwnershipChange = {
    fromAssigneeId: existing.assigneeId,
    fromAssigneeName: null,
    toAssigneeId: assigneeChanged ? body.assigneeId ?? null : existing.assigneeId,
    toAssigneeName: null,
    fromGroup: existing.assignmentGroup,
    toGroup: body.assignmentGroup !== undefined ? body.assignmentGroup : existing.assignmentGroup,
  }
  let ownership: OwnershipChange | null = null
  if (assigneeChanged || groupChanged(next)) {
    const names = await loadUserNames(tenantId, [next.fromAssigneeId])
    next.fromAssigneeName = next.fromAssigneeId ? names.get(next.fromAssigneeId) ?? null : null
    next.toAssigneeName = assigneeChanged ? newAssignee?.name ?? null : next.fromAssigneeName
    ownership = next
  }
  const unassigned = assigneeChanged && body.assigneeId === null
  if (body.tags) changes.push(tr('标签已更新', 'Tags updated'))
  if (body.assetIds !== undefined) changes.push(tr(`受影响资产已更新（${body.assetIds.length} 个）`, `Affected assets updated (${body.assetIds.length})`))

  // 构建更新数据，避免直接 spread nullable 字段
  const updateData: Record<string, unknown> = {}
  if (body.title !== undefined) updateData.title = body.title
  if (body.description !== undefined) updateData.description = body.description
  if (body.priority !== undefined) updateData.priority = body.priority
  if (body.category !== undefined) updateData.category = blankToNull(body.category)
  if (body.subcategory !== undefined) updateData.subcategory = blankToNull(body.subcategory)
  if (body.tags !== undefined) updateData.tags = body.tags
  if (body.assignmentGroup !== undefined) updateData.assignmentGroup = body.assignmentGroup
  if (body.assigneeId !== undefined) updateData.assigneeId = body.assigneeId
  if (body.customFields !== undefined) {
    updateData.customFields = applyCustomFieldsPatch(existing.customFields, body.customFields)
  }
  if (body.assetIds !== undefined) updateData.assetIds = [...new Set(body.assetIds)]

  const ticket = await prisma.ticket.update({
    where: { id },
    data: {
      ...updateData,
      // 转派单独记 ASSIGNED / UNASSIGNED（与批量 assign、删用户口径一致），其余合并进一条 UPDATED
      timeline: ownership || changes.length > 0
        ? {
            create: [
              ...(ownership
                ? [{
                    // 只改组（负责人没动）记 GROUP_CHANGED：不进升级策略的 OWNERSHIP_ACTIONS，
                    // 否则反复改组就能一直重置「未认领」计时、把升级拖住
                    action: unassigned ? 'UNASSIGNED' : assigneeChanged ? 'ASSIGNED' : 'GROUP_CHANGED',
                    description: describeOwnershipChange(ownership),
                    performedById: user.userId,
                    performedByName: user.name,
                    metadata: ownershipMetadata(ownership),
                  }]
                : []),
              ...(changes.length > 0
                ? [{ action: 'UPDATED', description: changes.join('; '), performedById: user.userId, performedByName: user.name }]
                : []),
            ],
          }
        : undefined,
    } as any,
    include: {
      assignee: { select: { id: true, name: true, avatar: true } },
    },
  })

  // 触发通知: 工单分配
  if (body.assigneeId && body.assigneeId !== existing.assigneeId) {
    triggerNotification('TICKET_ASSIGNED', {
      id: ticket.id,
      tenantId,
      ticketNumber: ticket.ticketNumber,
      title: ticket.title,
      priority: ticket.priority,
      status: ticket.status,
      assigneeId: ticket.assigneeId,
      assigneeName: ticket.assignee?.name,
      createdById: existing.createdById,
      actorId: user.userId,
    })
  }

  // SLA 规则按优先级挑选，改了优先级要重新匹配（见 sla.ts rematchSlaOnPriorityChange）
  if (body.priority && body.priority !== existing.priority) {
    await rematchSlaOnPriorityChange(tenantId, id, { performedById: user.userId, performedByName: user.name })
  }

  afterTicketUpdated(tenantId, ticket, existing.createdById)

  return c.json({ success: true, data: ticket })
})

/**
 * PATCH /api/tickets/:id/status - 变更工单状态
 */
ticketRoutes.patch('/:id/status', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const { status, reason, closureCode, closureNote } = z
    .object({
      status: z.enum(TICKET_STATUSES),
      reason: z.string().optional(),
      // 人工入口只收人工结案码；AUTO_* 是系统路径专用，在这里就拒掉
      closureCode: z.enum(HUMAN_CLOSURE_CODES).optional(),
      closureNote: z.string().max(CLOSURE_NOTE_MAX).optional(),
    })
    .parse(await c.req.json())

  const ticket = await loadTicketInScope(user, tenantId, id)

  // 整条流转链路在 services/ticket-lifecycle 的 changeTicketStatus：状态机 → 结案码 → 关单审批
  // → SLA 里程碑 → 乐观锁 → 时间线 / 绩效 → 评价 → 通知 → 审计 / 自动化 / SSE。
  // 这里只把结果翻成 HTTP 状态码：状态机不允许 / 缺结案码 400，审批没过 / 抢不到锁 409。
  const result = await changeTicketStatus(tenantId, user, ticket as StatusTicket, status, {
    reason,
    closure: { code: closureCode, note: closureNote },
  })
  if (!result.ok) {
    const code = result.code === 'INVALID_TRANSITION' || result.code === 'CLOSURE_REQUIRED' ? 400 : 409
    throw new HTTPException(code, { message: result.reason })
  }
  const updated = await prisma.ticket.findUnique({ where: { id } })

  return c.json({ success: true, data: updated })
})

/**
 * POST /api/tickets/bulk  return c.json({ success: true, data: updated })
})

/**
 * POST /api/tickets/bulk - 批量操作工单
 *
 * 支持批量改状态 / 批量指派(含取消指派) / 批量改优先级。
 * 逐单处理：状态变更会按状态机校验，不合法的工单被跳过并在
 * skipped 中返回原因，不影响其余工单。
 */
const bulkActionSchema = z
  .object({
    ids: z.array(z.string()).min(1).max(200),
    action: z.enum(['status', 'assign', 'priority']),
    status: z.enum(TICKET_STATUSES).optional(),
    assigneeId: z.string().nullable().optional(),
    priority: z.enum(['P1', 'P2', 'P3', 'P4']).optional(),
    reason: z.string().optional(),
    // 批量关单同样必填结案码：没给的话，没有旧码的单子会逐张进 skipped（原因写明缺结案码）
    closureCode: z.enum(HUMAN_CLOSURE_CODES).optional(),
    closureNote: z.string().max(CLOSURE_NOTE_MAX).optional(),
  })
  .refine((d) => d.action !== 'status' || !!d.status, { message: 'status 操作需要 status 字段' })
  .refine((d) => d.action !== 'priority' || !!d.priority, { message: 'priority 操作需要 priority 字段' })

ticketRoutes.post('/bulk', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = bulkActionSchema.parse(await c.req.json())

  // 范围外的 id 静默跳过（与不存在的 id 同一口径），不让批量接口成为绕过口
  const tickets = await prisma.ticket.findMany({
    where: { id: { in: body.ids }, tenantId, isDeleted: false, ...(await ticketScopeWhereFor(user, tenantId)) },
  })

  // 指派目标校验与单条指派同一条规则（在职、本租户、非客户联系人），一次性查，避免循环里 N 次查询
  const assigneeName = body.action === 'assign'
    ? (await assertAssigneeInTenant(body.assigneeId, tenantId))?.name ?? null
    : null
  // 原负责人的名字一次查齐（时间线写「从 A 转给 B」），不在循环里逐张查
  const previousNames = body.action === 'assign'
    ? await loadUserNames(tenantId, tickets.map((t) => t.assigneeId))
    : new Map<string, string>()

  const updatedIds: string[] = []
  const skipped: Array<{ id: string; reason: string }> = []

  for (const ticket of tickets) {
    try {
      if (body.action === 'status') {
        // 与单条入口同一条链路（changeTicketStatus）：被状态机 / 审批闸门 / 乐观锁拦下的
        // 单子进 skipped，不让一张单子把整批操作打断
        const result = await changeTicketStatus(tenantId, user, ticket as StatusTicket, body.status!, {
          reason: body.reason,
          bulk: true,
          closure: { code: body.closureCode, note: body.closureNote },
        })
        if (!result.ok) {
          skipped.push({ id: ticket.id, reason: result.reason })
          continue
        }
      } else if (body.action === 'assign') {
        const newAssignee = body.assigneeId ?? null
        if (ticket.assigneeId === newAssignee) {
          skipped.push({ id: ticket.id, reason: '指派未变化' })
          continue
        }
        // 终态工单不能再改负责人 / 优先级，与单条 PATCH 同口径；进 skipped 而不是整批失败
        assertTicketOpen(ticket)
        const change: OwnershipChange = {
          fromAssigneeId: ticket.assigneeId,
          fromAssigneeName: ticket.assigneeId ? previousNames.get(ticket.assigneeId) ?? null : null,
          toAssigneeId: newAssignee,
          toAssigneeName: assigneeName,
          fromGroup: ticket.assignmentGroup,
          toGroup: ticket.assignmentGroup,
        }
        const updated = await prisma.ticket.update({
          where: { id: ticket.id },
          data: {
            assigneeId: newAssignee,
            timeline: {
              create: {
                action: newAssignee ? 'ASSIGNED' : 'UNASSIGNED',
                description: `${newAssignee ? tr('批量指派：', 'Bulk assignment: ') : tr('批量取消指派：', 'Bulk unassignment: ')}${describeOwnershipChange(change)}`,
                performedById: user.userId,
                performedByName: user.name,
                metadata: ownershipMetadata(change),
              },
            },
          },
        })
        if (newAssignee) {
          triggerNotification('TICKET_ASSIGNED', {
            id: ticket.id, tenantId, ticketNumber: ticket.ticketNumber, title: ticket.title,
            priority: ticket.priority, status: ticket.status, assigneeId: newAssignee,
            assigneeName, createdById: ticket.createdById, actorId: user.userId,
          })
        }
        afterTicketUpdated(tenantId, updated, ticket.createdById)
      } else if (body.action === 'priority') {
        const priority = body.priority!
        if (ticket.priority === priority) {
          skipped.push({ id: ticket.id, reason: '优先级未变化' })
          continue
        }
        assertTicketOpen(ticket)
        const updated = await prisma.ticket.update({
          where: { id: ticket.id },
          data: {
            priority,
            timeline: {
              create: {
                action: 'UPDATED',
                description: `${tr('批量优先级变更', 'Bulk priority change')}: ${ticket.priority} → ${priority}`,
                performedById: user.userId,
                performedByName: user.name,
              },
            },
          },
        })
        await rematchSlaOnPriorityChange(tenantId, ticket.id, { performedById: user.userId, performedByName: user.name })
        afterTicketUpdated(tenantId, updated, ticket.createdById)
      }
      updatedIds.push(ticket.id)
    } catch (err: any) {
      skipped.push({ id: ticket.id, reason: err.message || '更新失败' })
    }
  }

  // 不存在/越权的 id 也归入 skipped
  const foundIds = new Set(tickets.map((t: { id: string }) => t.id))
  for (const id of body.ids) {
    if (!foundIds.has(id)) skipped.push({ id, reason: '工单不存在' })
  }

  if (updatedIds.length > 0) {
    eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { bulk: true, count: updatedIds.length } })
    writeAuditLog({
      tenantId, userId: user.userId, userName: user.name,
      type: 'TICKET_BULK', action: `批量${body.action}`,
      description: `批量操作 ${updatedIds.length} 个工单（action=${body.action}），跳过 ${skipped.length} 个`,
      resourceType: 'Ticket', resourceId: 'bulk', resourceName: `${updatedIds.length} tickets`,
    })
  }

  return c.json({ success: true, data: { updated: updatedIds.length, skipped } })
})

/**
 * POST /api/tickets/:id/comments - 添加评论
 */
ticketRoutes.post('/:id/comments', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const { content, isInternal, mentions, mentionUserIds } = z
    .object({
      content: z.string().min(1).max(COMMENT_BODY_MAX),
      // 不传时按角色定默认值（见 services/ticket-comment-post.ts）：不能在 schema 里写死 default，报单人和内部人员的默认相反
      isInternal: z.boolean().optional(),
      // 手打的名字（兜底）；编辑器下拉选中的人走 mentionUserIds，按 id 精确匹配
      mentions: z.array(z.string()).max(50).optional(),
      mentionUserIds: z.array(z.string().min(1)).max(50).optional(),
    })
    .parse(await c.req.json())

  // 留言也走同一个可见范围：看不到的单子就不该能往上写东西
  const ticket = await loadTicketInScope(user, tenantId, id)

  // 写评论与全部副作用（首响、时间线、通知、邮件回信、@提及、SSE）在 services/ticket-comment-post.ts，
  // Telegram 群里回复卡片走的是同一个函数
  const comment = await postTicketComment(tenantId, user, ticket, { content, isInternal, mentions, mentionUserIds })

  return c.json({ success: true, data: comment }, 201)
})

/**
 * POST /api/tickets/:id/playbook - 套用处置剧本
 *
 * 把剧本步骤复制成工单内可勾选 checklist,存进 ticket.customFields.playbookRun。
 * why 快照复制而非引用:套用后剧本再改版不影响已在处置的工单,处置留痕稳定。
 */
ticketRoutes.post('/:id/playbook', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const { playbookId } = z.object({ playbookId: z.string().min(1) }).parse(await c.req.json())

  const ticket = await loadTicketInScope(user, tenantId, id)

  const playbook = await prisma.playbook.findFirst({ where: { id: playbookId, tenantId } })
  if (!playbook) throw new HTTPException(404, { message: '剧本不存在' })

  const steps = ((playbook.steps as any[] | null) || [])
    .slice()
    .sort((a, b) => (a?.order ?? 0) - (b?.order ?? 0))
    .map((s) => ({ title: String(s?.title ?? ''), description: String(s?.description ?? ''), done: false }))

  const playbookRun = {
    playbookId: playbook.id,
    title: playbook.title,
    appliedAt: new Date().toISOString(),
    appliedByName: user.name,
    steps,
  }
  const customFields = { ...((ticket.customFields as Record<string, unknown>) || {}), playbookRun }

  const updated = await prisma.ticket.update({
    where: { id },
    data: {
      customFields: customFields as any,
      timeline: { create: { action: 'PLAYBOOK_APPLIED', description: tr(`套用处置剧本: ${playbook.title}`, `Playbook applied: ${playbook.title}`), performedById: user.userId, performedByName: user.name } },
    },
  })

  // 剧本用量 +1(fire-and-forget,失败不影响套用)
  prisma.playbook.update({ where: { id: playbook.id }, data: { usageCount: { increment: 1 }, lastUsedAt: new Date() } }).catch(() => {})

  eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId: id } })
  return c.json({ success: true, data: updated })
})

/**
 * PATCH /api/tickets/:id/playbook/step - 勾选/取消某处置步骤
 */
ticketRoutes.patch('/:id/playbook/step', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const { index, done } = z.object({ index: z.number().int().min(0), done: z.boolean() }).parse(await c.req.json())

  const ticket = await loadTicketInScope(user, tenantId, id)

  const cf = { ...((ticket.customFields as Record<string, any>) || {}) }
  const run = cf.playbookRun
  if (!run || !Array.isArray(run.steps) || index >= run.steps.length) {
    throw new HTTPException(400, { message: '该工单未套用剧本或步骤不存在' })
  }
  run.steps[index] = { ...run.steps[index], done }

  const updated = await prisma.ticket.update({ where: { id }, data: { customFields: cf as any } })
  eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId: id } })
  return c.json({ success: true, data: updated })
})

/**
 * DELETE /api/tickets/:id/playbook - 移除已套用的剧本 checklist
 */
ticketRoutes.delete('/:id/playbook', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  const ticket = await loadTicketInScope(user, tenantId, id)

  const cf = { ...((ticket.customFields as Record<string, unknown>) || {}) }
  delete cf.playbookRun

  const updated = await prisma.ticket.update({ where: { id }, data: { customFields: cf as any } })
  eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId: id } })
  return c.json({ success: true, data: updated })
})

/**
 * DELETE /api/tickets/:id - 软删除工单
 */
// 软删收到管理角色：与告警删除（alerts.ts）同口径，L1 不能删本租户任意工单
ticketRoutes.delete('/:id', requireRoles('SOC_MANAGER', 'OPS_ADMIN'), async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id') as string
  const user = c.get('user') as AuthUser

  const ticket = await loadTicketInScope(user, tenantId, id)

  // 软删与解除告警指向放进同一个事务：
  //
  // why：Alert.ticketId 是普通字段、没有外键级联，工单软删后告警仍指向它。
  // 告警工作台上那条「查看工单」链接会把人送进 404 —— 悬空引用。
  // ticketNumber 保留作历史痕迹（看得出它曾经关联过哪张单），只解除可点的 id。
  // 两步必须原子：只删了工单没解引用，就留下一批指向坟墓的告警。
  //
  // 软删必须走 ticket.update（@updatedAt 会刷新）：开放接口 GET /api/open/tickets 按 updatedAt 增量拉取，
  // 靠它把「已删除」（deleted: true + 工单号）推给 SIEM 去关 notable（见 services/open-tickets.ts）。
  // 改成 updateMany 不带 updatedAt、或裸 SQL，删除就会从增量里漏掉。
  await prisma.$transaction([
    prisma.ticket.update({
      where: { id },
      data: { isDeleted: true, deletedAt: new Date() },
    }),
    prisma.alert.updateMany({
      where: { tenantId, ticketId: id },
      data: { ticketId: null },
    }),
  ])

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'TICKET_DELETE', action: '删除工单',
    description: `删除工单 ${ticket.ticketNumber}: ${ticket.title}`,
    severity: 'WARNING',
    resourceType: 'Ticket', resourceId: ticket.id, resourceName: ticket.ticketNumber,
  })

  return c.json({ success: true })
})

/**
 * POST /api/tickets/:id/re-triage - 重新触发 AI 结构化分诊
 *
 * 分诊默认仅在建单时跑一次。工单后续有新评论/新告警，或分析师此前
 * 忽略了建议时，用此端点重跑分诊——会覆盖 customFields.aiTriage（新对象
 * 不带 accepted/dismissed 标记），采纳卡片随之重现。异步执行，不阻塞请求。
 */
ticketRoutes.post('/:id/re-triage', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  const ticket = await loadTicketInScope(user, tenantId, id, { select: { id: true } })

  // 未配置 AI 则明确报错，避免按钮点了「静默无事发生」
  const aiConfig = await getActiveAiConfig(tenantId)
  if (!aiConfig) {
    throw new HTTPException(400, { message: '未配置 AI 模型，请先在"运营 > AI 模型"中配置' })
  }

  await aiTriageQueue.add(
    'triage',
    { ticketId: id, tenantId },
    { attempts: 2, backoff: { type: 'exponential', delay: 3000 }, removeOnComplete: 100, removeOnFail: 50 }
  )

  return c.json({ success: true, message: '已触发重新分诊，完成后自动刷新' }, 202)
})

/**
 * POST /api/tickets/:id/ai-analyze - AI 分析工单
 *
 * 调用配置的 AI 大模型分析工单内容，生成摘要和处置建议。
 * 分析结果写入 ticket.aiSummary 并记录到 AIAudit。
 */
ticketRoutes.post('/:id/ai-analyze', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  const ticket = await loadTicketInScope(user, tenantId, id, {
    include: {
      comments: { orderBy: { createdAt: 'desc' }, take: 10 },
      timeline: { orderBy: { createdAt: 'desc' }, take: 10 },
    },
  })

  const aiConfig = await getActiveAiConfig(tenantId)
  if (!aiConfig) {
    throw new HTTPException(400, { message: '未配置 AI 模型，请先在"运营 > AI 模型"中配置' })
  }

  // AI 的回答语言跟着请求走 —— 提示词此前写死中文且显式命令模型「请使用中文回答」。
  const lang = resolveLang(c)
  const L = FIELD_LABELS[lang]
  const systemPrompt = AI_PROMPTS.analysis(lang)

  // 构建工单上下文
  const contextParts = [
    `${L.ticketNumber}: ${ticket.ticketNumber}`,
    `${L.title}: ${ticket.title}`,
    `${L.priority}: ${ticket.priority}`,
    `${L.status}: ${ticket.status}`,
    `${L.source}: ${ticket.source}`,
    ticket.category ? `${L.category}: ${ticket.category}` : '',
    `\n${L.description}:\n${ticket.description}`,
  ]

  if (ticket.comments.length > 0) {
    contextParts.push(`\n${L.recentComments}:`)
    for (const c of ticket.comments.slice(0, 5)) {
      contextParts.push(`- [${c.authorName}] ${c.content.slice(0, 200)}`)
    }
  }

  const userPrompt = contextParts.filter(Boolean).join('\n')
  // 出站脱敏在 callAi 里统一做；共用同一个脱敏器是为了让 AIAudit 存实际发出去的那份，不存工单原文
  const masker = await createEgressMasker(tenantId)
  const sentUserPrompt = masker.maskText(userPrompt)
  const sentSystemPrompt = masker.maskText(systemPrompt)

  try {
    const result = requireAnswer(await callAi(aiConfig, systemPrompt, userPrompt, { operation: 'ticket_analysis', masker }))

    // 输出护栏：敏感词打码 + 长度上限，落库与回给前端的都是清洗后的文本
    const analyzed = sanitizeAiOutput(result.content, parseGuardFeatures(aiConfig.features)).text

    // 保存 AI 摘要到工单
    await prisma.ticket.update({
      where: { id },
      data: {
        aiSummary: analyzed,
        aiSummaryGeneratedAt: new Date(),
      },
    })

    // 写入 AI 审计
    await prisma.aIAudit.create({
      data: {
        tenantId,
        userId: user.userId,
        ticketId: id,
        operationType: 'ticket_analysis',
        provider: aiConfig.provider,
        model: aiConfig.modelParams.model,
        prompt: sentUserPrompt.slice(0, 5000),
        systemPrompt: sentSystemPrompt.slice(0, 2000),
        response: analyzed.slice(0, 10000),
        tokensUsed: result.tokensUsed,
        durationMs: result.durationMs,
        success: true,
      },
    })

    // 写入时间线
    await prisma.ticketTimeline.create({
      data: {
        ticketId: id,
        action: 'AI_ANALYZED',
        description: `${tr(`${user.name} 触发了 AI 分析`, `${user.name} ran an AI analysis`)} (${aiConfig.modelParams.model}, ${result.tokensUsed} tokens, ${result.durationMs}ms)`,
        performedById: user.userId,
        performedByName: user.name,
      },
    })

    return c.json({
      success: true,
      data: {
        content: analyzed,
        model: aiConfig.modelParams.model,
        provider: aiConfig.provider,
        tokensUsed: result.tokensUsed,
        durationMs: result.durationMs,
      },
    })
  } catch (err: any) {
    // 配额超限不是「分析失败」，是被主动拦下 —— 用 429 让前端能提示「配额用尽」，
    // 也不再写一条失败审计（AIAudit 是 RPM 的计数源，拦下的调用不该把窗口撑满）
    if (err instanceof AiQuotaExceededError) {
      throw new HTTPException(429, { message: err.message })
    }
    logger.error({ err: err?.message, ticketNumber: ticket.ticketNumber }, '[AI] 工单分析失败')

    // 记录失败的 AI 审计。空正文也花了 token，配额按审计里的 tokensUsed 累计，要带上
    const empty = err instanceof AiEmptyAnswerError ? err : null
    await prisma.aIAudit.create({
      data: {
        tenantId,
        userId: user.userId,
        ticketId: id,
        operationType: 'ticket_analysis',
        provider: aiConfig.provider,
        model: aiConfig.modelParams.model,
        prompt: sentUserPrompt.slice(0, 5000),
        systemPrompt: sentSystemPrompt.slice(0, 2000),
        response: '',
        tokensUsed: empty?.tokensUsed,
        durationMs: empty?.durationMs ?? 0,
        success: false,
        error: err.message?.slice(0, 1000),
      },
    }).catch(() => {})

    if (empty) throw new HTTPException(502, { message: empty.message })
    return c.json({ success: false, message: `AI 分析失败: ${err.message}` }, 500)
  }
})

// ========== 附件 ==========

/**
 * POST /api/tickets/:id/attachments - 上传附件
 */
const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024

// bodyLimit 在**解析前**按流字节数掐断。c.req.formData() 会把整个 body 读进内存,
// 只在解析完再看 file.size,等于先让攻击者用一个 2GB 上传把进程堆撑爆。
ticketRoutes.post('/:id/attachments', bodyLimit({ maxSize: ATTACHMENT_MAX_BYTES + 64 * 1024 }), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  const ticket = await loadTicketInScope(user, tenantId, id)

  const formData = await c.req.formData()
  const file = formData.get('file') as File | null
  if (!file) throw new HTTPException(400, { message: '未选择文件' })

  // 兜底:bodyLimit 已在流层面挡过一次，这里防 multipart 头部与实体不一致的边缘情况
  if (file.size > ATTACHMENT_MAX_BYTES) {
    throw new HTTPException(400, { message: '文件不能超过 20MB' })
  }

  // 存储到对象存储（local / s3），path 列存的是存储键，与后端解耦
  const safeFilename = `${Date.now()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`
  const storageKey = `${tenantId}/${id}/${safeFilename}`

  const buffer = Buffer.from(await file.arrayBuffer())
  await saveObject(storageKey, buffer, file.type || 'application/octet-stream')

  const attachment = await prisma.attachment.create({
    data: {
      ticketId: id,
      filename: file.name,
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
      path: storageKey,
      uploadedById: user.userId,
      uploadedByName: user.name,
    },
  })

  await prisma.ticketTimeline.create({
    data: {
      ticketId: id,
      action: 'ATTACHMENT_ADDED',
      description: tr(`${user.name} 上传了附件: ${file.name}`, `${user.name} uploaded an attachment: ${file.name}`),
      performedById: user.userId,
      performedByName: user.name,
    },
  })

  return c.json({ success: true, data: attachment }, 201)
})

/**
 * GET /api/tickets/:id/attachments/:attachmentId/download - 下载附件
 */
ticketRoutes.get('/:id/attachments/:attachmentId/download', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const attachmentId = c.req.param('attachmentId')

  // 带上 ticketId:URL 里的 :id 此前被忽略，同租户下可用任意工单号取任意附件。
  // ticket 条件走可见范围：范围外的单子连附件也拿不到
  const attachment = await prisma.attachment.findFirst({
    where: { id: attachmentId, ticketId: id, ticket: await ticketInScopeWhere(user, tenantId, id) },
  })
  if (!attachment) throw new HTTPException(404, { message: '附件不存在' })

  let fileBuffer: Buffer
  try {
    fileBuffer = await readObject(attachment.path)
  } catch {
    throw new HTTPException(404, { message: '文件不存在' })
  }

  // 附件常是取证材料（抓包、日志、截图），每次下载都记，不去重
  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'DATA_VIEW', action: `下载附件 ${attachment.filename}`,
    resourceType: 'Attachment', resourceId: attachment.id, resourceName: attachment.filename,
    metadata: { ticketId: id, size: fileBuffer.byteLength },
    ...auditRequestContext(c),
  })

  // Content-Type 绝不回显客户端上传时声明的 mimeType(白名单外降级为八位字节流),
  // Content-Length 用实际读到的字节数而非入库时记录的 size(对象被改写会导致截断)。
  return new Response(new Uint8Array(fileBuffer), {
    headers: {
      'Content-Type': safeDownloadContentType(attachment.mimeType),
      'Content-Disposition': `attachment; filename="${encodeURIComponent(attachment.filename)}"`,
      'Content-Length': String(fileBuffer.byteLength),
      'X-Content-Type-Options': 'nosniff',
    },
  })
})

/**
 * DELETE /api/tickets/:id/attachments/:attachmentId - 删除附件
 */
ticketRoutes.delete('/:id/attachments/:attachmentId', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const attachmentId = c.req.param('attachmentId')

  const attachment = await prisma.attachment.findFirst({
    where: { id: attachmentId, ticketId: id, ticket: await ticketInScopeWhere(user, tenantId, id) },
  })
  if (!attachment) throw new HTTPException(404, { message: '附件不存在' })

  // 附件是 SOC 的证据链:只允许上传者本人或管理角色删除,不能让租户内任何人
  // 随手抹掉别人提交的截图/抓包。
  const canDelete =
    attachment.uploadedById === user.userId ||
    user.role === 'SOC_MANAGER' ||
    user.role === 'OPS_ADMIN'
  if (!canDelete) {
    throw new HTTPException(403, { message: '只能删除自己上传的附件' })
  }

  // 先删 DB 行再删对象:反过来的话对象删成功、DB 删失败,会留下指向不存在文件的
  // 记录(点开就 404)。现在最坏情况只是留个孤儿对象,由 retention 清理。
  await prisma.attachment.delete({ where: { id: attachmentId } })
  await deleteObject(attachment.path)

  await prisma.ticketTimeline.create({
    data: {
      ticketId: attachment.ticketId,
      action: 'ATTACHMENT_REMOVED',
      description: tr(`${user.name} 删除了附件: ${attachment.filename}`, `${user.name} deleted an attachment: ${attachment.filename}`),
      performedById: user.userId,
      performedByName: user.name,
    },
  })

  return c.json({ success: true })
})

// ========== 工时 ==========

/*
 * 工时是内部成本数据，报单人（CUSTOMER_USER）一条都不能看到。
 * 这里没有显式的角色判断 —— reporter-guard 的工单细则是 fail-closed 白名单，
 * `/api/tickets/:id/worklogs` 不在那四条里，中间件层已经 403 掉了。
 * 在这儿再判一次只会多一处将来会和白名单失配的规则。
 */

const worklogSchema = z.object({
  minutes: z.number().int().positive().max(WORKLOG_MAX_MINUTES),
  note: z.string().max(1000).optional(),
  // 允许补录，所以时间由客户端给；不传就是「现在」。只能补过去的，
  // 留 5 分钟给客户端时钟偏差，再往后就是预填未来工时
  workedAt: z.coerce
    .date()
    .refine((d) => d.getTime() <= Date.now() + 5 * 60_000, { message: '工时时间不能晚于当前时间' })
    .optional(),
})

/** 工时的写操作：本人，或管理角色（口径与附件删除一致） */
function assertCanEditWorklog(user: AuthUser, ownerId: string) {
  if (
    ownerId === user.userId ||
    user.role === 'SOC_MANAGER' ||
    user.role === 'OPS_ADMIN'
  ) {
    return
  }
  throw new HTTPException(403, { message: '只能修改自己登记的工时' })
}

/** 工单必须在本租户且在操作者可见范围内 —— 否则工时会挂到别人的单子上 */
async function assertTicketInScope(user: AuthUser, tenantId: string, ticketId: string) {
  return loadTicketInScope(user, tenantId, ticketId, { select: { id: true, status: true } })
}

/** 工时只能记在未结案的单上：结案后补记会改写已经出过的成本报表 */
async function assertTicketOpenForWorklog(user: AuthUser, tenantId: string, ticketId: string) {
  if (isTerminal(await assertTicketInScope(user, tenantId, ticketId))) {
    throw new HTTPException(409, { message: '工单已结案，不能再登记或修改工时' })
  }
}

/**
 * GET /api/tickets/:id/worklogs - 工时明细 + 合计
 */
ticketRoutes.get('/:id/worklogs', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  await assertTicketInScope(user, tenantId, id)
  return c.json({ success: true, data: await listTicketWorklogs(tenantId, id) })
})

/**
 * POST /api/tickets/:id/worklogs - 登记一条工时
 */
ticketRoutes.post('/:id/worklogs', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  await assertTicketOpenForWorklog(user, tenantId, id)

  const body = worklogSchema.parse(await c.req.json())
  const worklog = await createWorklog({
    tenantId,
    ticketId: id,
    author: { userId: user.userId, userName: user.name },
    minutes: body.minutes,
    note: body.note,
    workedAt: body.workedAt ?? new Date(),
  })

  return c.json({ success: true, data: worklog }, 201)
})

/**
 * PATCH /api/tickets/:id/worklogs/:worklogId - 修改自己登记的工时
 */
ticketRoutes.patch('/:id/worklogs/:worklogId', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const worklogId = c.req.param('worklogId')
  await assertTicketOpenForWorklog(user, tenantId, id)

  const existing = await findWorklog(tenantId, id, worklogId)
  if (!existing) throw new HTTPException(404, { message: '工时记录不存在' })
  assertCanEditWorklog(user, existing.userId)

  const body = worklogSchema.partial().parse(await c.req.json())
  return c.json({ success: true, data: await updateWorklog(tenantId, worklogId, body) })
})

/**
 * DELETE /api/tickets/:id/worklogs/:worklogId - 删除自己登记的工时
 */
ticketRoutes.delete('/:id/worklogs/:worklogId', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const worklogId = c.req.param('worklogId')
  await assertTicketOpenForWorklog(user, tenantId, id)

  const existing = await findWorklog(tenantId, id, worklogId)
  if (!existing) throw new HTTPException(404, { message: '工时记录不存在' })
  assertCanEditWorklog(user, existing.userId)

  await deleteWorklog(tenantId, worklogId)
  return c.json({ success: true })
})

// ========== 关注人 ==========

/*
 * 报单人（CUSTOMER_USER）碰不到这三条路由 —— reporter-guard 的工单细则是
 * fail-closed 白名单，/watchers 不在那四条里，中间件层已经 403（与工时同理）。
 * 这里只需挡住「把报单人加成关注人」这一侧：关注人会收到内部处置内容的通知。
 */

const addWatcherSchema = z.object({ userId: z.string().min(1) })

/** 关注人必须是本租户的在职非报单人。逻辑同 assertAssigneeInTenant，理由不同：
 *  那边是「不能让外人当负责人」，这边是「不能把内部通知推给外人」。 */
async function assertWatcherAllowed(userId: string, tenantId: string, ticketId: string) {
  const target = await prisma.user.findFirst({
    where: { id: userId, tenantId, isDeleted: false, isActive: true },
    select: { id: true, role: true, assignmentGroups: true },
  })
  if (!target) throw new HTTPException(400, { message: '关注人不存在或不属于当前租户' })
  if (target.role === 'CUSTOMER_USER') {
    throw new HTTPException(400, { message: '客户联系人不能作为工单关注人' })
  }
  // 同租户还不够：GROUP 模式下别组的人本来看不到这张单，加成关注人后状态变更、
  // 评论内容的通知照样推给他，等于绕过记录范围。口径与他自己打开详情页一致
  const visible = await filterUsersWhoCanSeeTicket(tenantId, ticketId, [target])
  if (visible.length === 0) {
    throw new HTTPException(400, { message: '该用户无权查看此工单，不能作为关注人' })
  }
}

/**
 * GET /api/tickets/:id/watchers - 关注人名单
 */
ticketRoutes.get('/:id/watchers', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  await assertTicketInScope(user, tenantId, id)
  return c.json({ success: true, data: await listWatchers(tenantId, id) })
})

/**
 * POST /api/tickets/:id/watchers - 添加关注人（加自己和加别人是同一条路由）
 */
ticketRoutes.post('/:id/watchers', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  await assertTicketInScope(user, tenantId, id)

  const body = addWatcherSchema.parse(await c.req.json())
  await assertWatcherAllowed(body.userId, tenantId, id)

  const watcher = await addWatcher({
    tenantId,
    ticketId: id,
    userId: body.userId,
    addedById: user.userId,
  })
  return c.json({ success: true, data: watcher }, 201)
})

/**
 * DELETE /api/tickets/:id/watchers/:userId - 移除关注人 / 取消关注
 */
ticketRoutes.delete('/:id/watchers/:userId', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  await assertTicketInScope(user, tenantId, id)

  const removed = await removeWatcher(tenantId, id, c.req.param('userId'))
  if (!removed) throw new HTTPException(404, { message: '该用户未关注此工单' })
  return c.json({ success: true })
})

// ========== 工单关联 ==========

// 关系的反向类型：建立 A→B 时同时建立 B→A，两边工单都能看到关联
const INVERSE_RELATION: Record<string, (typeof RELATION_TYPES)[number]> = {
  BLOCKS: 'BLOCKED_BY',
  BLOCKED_BY: 'BLOCKS',
  RELATES_TO: 'RELATES_TO',
  DUPLICATES: 'DUPLICATED_BY',
  DUPLICATED_BY: 'DUPLICATES',
  PARENT_OF: 'CHILD_OF',
  CHILD_OF: 'PARENT_OF',
}

const createRelationSchema = z.object({
  targetTicketId: z.string().min(1),
  relationType: z.enum(RELATION_TYPES),
})

/**
 * POST /api/tickets/:id/relations - 创建工单关联（双向）
 */
ticketRoutes.post('/:id/relations', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = createRelationSchema.parse(await c.req.json())

  if (body.targetTicketId === id) {
    throw new HTTPException(400, { message: '不能关联工单自身' })
  }

  const source = await loadTicketInScope(user, tenantId, id)
  const target = await prisma.ticket.findFirst({ where: await ticketInScopeWhere(user, tenantId, body.targetTicketId) })
  if (!target) throw new HTTPException(400, { message: '目标工单不存在' })

  const inverse = INVERSE_RELATION[body.relationType]

  // 双向创建（幂等：唯一键冲突时不报错）
  await prisma.$transaction([
    prisma.ticketRelation.upsert({
      where: {
        sourceTicketId_targetTicketId_relationType: {
          sourceTicketId: id, targetTicketId: body.targetTicketId, relationType: body.relationType,
        },
      },
      update: {},
      create: { sourceTicketId: id, targetTicketId: body.targetTicketId, relationType: body.relationType, createdById: user.userId },
    }),
    prisma.ticketRelation.upsert({
      where: {
        sourceTicketId_targetTicketId_relationType: {
          sourceTicketId: body.targetTicketId, targetTicketId: id, relationType: inverse,
        },
      },
      update: {},
      create: { sourceTicketId: body.targetTicketId, targetTicketId: id, relationType: inverse, createdById: user.userId },
    }),
  ])

  // 双方时间线
  await prisma.ticketTimeline.createMany({
    data: [
      {
        ticketId: id, action: 'RELATION_ADDED',
        description: tr(`${user.name} 关联了工单 ${target.ticketNumber}（${body.relationType}）`, `${user.name} linked ticket ${target.ticketNumber} (${body.relationType})`),
        performedById: user.userId, performedByName: user.name, isAutomatic: false,
        // 对端 id：详情接口据此判断查看人看不看得到对端（看不到就收成计数）
        metadata: { targetTicketId: body.targetTicketId, relationType: body.relationType },
      },
      {
        ticketId: body.targetTicketId, action: 'RELATION_ADDED',
        description: tr(`${user.name} 关联了工单 ${source.ticketNumber}（${inverse}）`, `${user.name} linked ticket ${source.ticketNumber} (${inverse})`),
        performedById: user.userId, performedByName: user.name, isAutomatic: false,
        metadata: { targetTicketId: id, relationType: inverse },
      },
    ],
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'TICKET_RELATION', action: '创建关联',
    description: `${source.ticketNumber} ${body.relationType} ${target.ticketNumber}`,
    resourceType: 'Ticket', resourceId: id, resourceName: source.ticketNumber,
  })

  eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId: id } })
  eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId: body.targetTicketId } })

  return c.json({ success: true }, 201)
})

/**
 * DELETE /api/tickets/:id/relations/:relationId - 删除关联（连同反向）
 */
ticketRoutes.delete('/:id/relations/:relationId', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const relationId = c.req.param('relationId')

  // 校验该关联属于当前租户的此工单
  const rel = await prisma.ticketRelation.findFirst({
    where: { id: relationId, sourceTicketId: id, sourceTicket: await ticketInScopeWhere(user, tenantId, id) },
  })
  if (!rel) throw new HTTPException(404, { message: '关联不存在' })

  const inverse = INVERSE_RELATION[rel.relationType]

  // 删除正向 + 反向
  await prisma.ticketRelation.deleteMany({
    where: {
      OR: [
        { id: rel.id },
        { sourceTicketId: rel.targetTicketId, targetTicketId: rel.sourceTicketId, relationType: inverse },
      ],
    },
  })

  await prisma.ticketTimeline.create({
    data: {
      ticketId: id, action: 'RELATION_REMOVED',
      description: tr(`${user.name} 移除了一个工单关联`, `${user.name} removed a ticket link`),
      performedById: user.userId, performedByName: user.name,
      metadata: { targetTicketId: rel.targetTicketId, relationType: rel.relationType },
    },
  })

  eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId: id } })
  eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId: rel.targetTicketId } })

  return c.json({ success: true })
})

// ========== AI 事件收尾报告 ==========

/**
 * POST /api/tickets/:id/closing-report - AI 生成事件收尾报告
 *
 * 读取工单全程（描述/评论/时间线/AI 研判），生成结构化的事件收尾
 * 报告草稿。仅返回内容、不落库——由分析师在前端编辑后另存为评论。
 */
ticketRoutes.post('/:id/closing-report', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  const ticket = await loadTicketInScope(user, tenantId, id, {
    include: {
      comments: { orderBy: { createdAt: 'asc' }, take: 30 },
      timeline: { orderBy: { createdAt: 'asc' }, take: 40 },
      assignee: { select: { name: true } },
    },
  })

  const aiConfig = await getActiveAiConfig(tenantId)
  if (!aiConfig) {
    throw new HTTPException(400, { message: '未配置 AI 模型，请先在"运营 > AI 模型"中配置' })
  }

  const lang = resolveLang(c)
  const L = FIELD_LABELS[lang]
  const systemPrompt = AI_PROMPTS.closingReport(lang)

  const parts: string[] = [
    `${L.ticketNumber}: ${ticket.ticketNumber}`,
    `${L.title}: ${ticket.title}`,
    `${L.priority}: ${ticket.priority} | ${L.status}: ${ticket.status} | ${L.source}: ${ticket.source}`,
    ticket.category ? `${L.category}: ${ticket.category}` : '',
    ticket.assignee?.name ? `${L.assignee}: ${ticket.assignee.name}` : '',
    `\n## ${L.incidentDescription}\n${ticket.description}`,
  ]

  if (ticket.aiSummary) {
    parts.push(`\n## ${L.existingAiVerdict}\n${ticket.aiSummary.slice(0, 2000)}`)
  }

  if (ticket.timeline.length > 0) {
    parts.push(`\n## ${L.timeline}`)
    for (const ev of ticket.timeline) {
      const at = new Date(ev.createdAt).toLocaleString(DATE_LOCALE[lang])
      parts.push(`- [${at}] ${ev.description}${ev.performedByName ? ` (by ${ev.performedByName})` : ''}`)
    }
  }

  if (ticket.comments.length > 0) {
    parts.push(`\n## ${L.comments}`)
    for (const cm of ticket.comments) {
      parts.push(`- [${cm.authorName || L.system}] ${cm.content.slice(0, 300)}`)
    }
  }

  const userPrompt = parts.filter(Boolean).join('\n')
  // 同 ai-analyze：脱敏在 callAi 出口做，这里共用脱敏器只为让审计存实际发出的内容
  const masker = await createEgressMasker(tenantId)

  try {
    const result = requireAnswer(await callAi(aiConfig, systemPrompt, userPrompt, { operation: 'closing_report', masker }))
    const report = sanitizeAiOutput(result.content, parseGuardFeatures(aiConfig.features)).text

    await prisma.aIAudit.create({
      data: {
        tenantId, userId: user.userId, ticketId: id,
        operationType: 'closing_report',
        provider: aiConfig.provider, model: aiConfig.modelParams.model,
        prompt: masker.maskText(userPrompt).slice(0, 5000), systemPrompt: masker.maskText(systemPrompt).slice(0, 2000),
        response: report.slice(0, 10000),
        tokensUsed: result.tokensUsed, durationMs: result.durationMs, success: true,
      },
    }).catch(() => {})

    return c.json({
      success: true,
      data: {
        content: report,
        model: aiConfig.modelParams.model,
        tokensUsed: result.tokensUsed,
        durationMs: result.durationMs,
      },
    })
  } catch (err: any) {
    if (err instanceof AiQuotaExceededError) {
      throw new HTTPException(429, { message: err.message })
    }
    logger.error({ err: err?.message, ticketNumber: ticket.ticketNumber }, '[AI] 收尾报告生成失败')
    if (err instanceof AiEmptyAnswerError) {
      // 空正文也花了 token，不写审计配额就漏计
      await prisma.aIAudit.create({
        data: {
          tenantId, userId: user.userId, ticketId: id,
          operationType: 'closing_report',
          provider: aiConfig.provider, model: aiConfig.modelParams.model,
          prompt: masker.maskText(userPrompt).slice(0, 5000), systemPrompt: masker.maskText(systemPrompt).slice(0, 2000),
          response: '', tokensUsed: err.tokensUsed, durationMs: err.durationMs, success: false, error: err.message,
        },
      }).catch(() => {})
      throw new HTTPException(502, { message: err.message })
    }
    throw new HTTPException(500, { message: `收尾报告生成失败: ${err.message}` })
  }
})

/**
 * 关单审批闸门（5-2）。
 *
 * 租户开关 requireCloseApproval 默认 false —— 关掉时行为与本次改动前**逐字相同**，
 * 只有「这张单子上已经有人发起了关单审批」才会拦（那说明团队正在走流程，
 * 这时候直接点关闭等于绕过正在进行的评审）。
 */
