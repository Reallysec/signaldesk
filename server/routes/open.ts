// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { tr } from '../lib/locale'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { logger } from '../lib/logger'
import { z } from 'zod'
import { API_KEY_SCOPES } from '../services/api-key'
import { prisma } from '../lib/prisma'
import { slaAttachQueue } from '../lib/queue'
import { triggerNotification } from '../services/notification'
import { apiKeyAuth, requireScope } from '../middleware/api-key'
import { getClientIp, rateLimiter } from '../middleware/rate-limit'
import { findOpenSurvey, submitSurvey, SURVEY_SCORE_MIN, SURVEY_SCORE_MAX } from '../services/survey'
import type { AppEnv } from '../types'
import { generateTicketNumber } from '../lib/ticket-number'
import { afterTicketCreated } from '../services/ticket-lifecycle'
import { stripReservedCustomFields } from '../services/portal'
import {
  decodeCursor,
  listTicketsSince,
  OPEN_TICKETS_DEFAULT_LIMIT,
  OPEN_TICKETS_MAX_LIMIT,
} from '../services/open-tickets'
import {
  createOpenComment,
  failFollowup,
  listFollowupsSince,
  FOLLOWUP_FAIL_REASON_MAX,
  IDEMPOTENCY_KEY_MAX,
  OPEN_COMMENT_AUTHOR_MAX,
  OPEN_COMMENT_BODY_MAX,
  OPEN_COMMENT_SOURCE_REF_MAX,
  OPEN_FOLLOWUPS_DEFAULT_LIMIT,
  OPEN_FOLLOWUPS_MAX_LIMIT,
  type OpenError,
} from '../services/open-comments'
import { changeOpenTicketStatus, OPEN_STATUS_OPERATOR_MAX, OPEN_STATUS_TARGETS } from '../services/open-status'
import { HUMAN_CLOSURE_CODES } from '../domain/enums'
import { CLOSURE_NOTE_MAX } from '../services/closure'

export const openRoutes = new Hono<AppEnv>()

/**
 * 无需 API Key 的公开端点前缀。**这是一张要 review 的白名单，不是配置项。**
 *
 * 目前只有满意度评价：被服务的人常常没有本系统账号（详见 services/survey.ts），
 * 要求先登录再评价，回收率会掉到个位数。它的凭据是 URL 里那个 randomBytes(32)
 * 令牌，不是 API Key。
 */
const PUBLIC_PREFIXES: readonly string[] = ['/survey']

/**
 * 本文件的认证姿态：**默认拒绝，显式豁免**。
 *
 * why 不写成 use('/tickets', apiKeyAuth()) 这种按路径挂：那样等于把姿态翻成
 * fail-open —— 以后谁加一条 openRoutes.post('/alerts', ...)，它就是静默无认证的，
 * 而且 review 时看不出任何异常（新增路由本身长得很正常）。这个文件名字就叫 open，
 * 放在公网上，翻错方向的代价是直接把一个写端点敞开。
 *
 * 现在反过来：新增路由默认要 API Key，要公开必须往上面那张表里加一行 ——
 * 那是 review 时一眼看得见的动作。与 middleware/reporter-guard.ts 同一套思路。
 */
openRoutes.use('*', (c, next) => {
  const path = c.req.path.replace(/^\/api\/open/, '')
  if (PUBLIC_PREFIXES.some((p) => path === p || path.startsWith(p + '/'))) return next()
  return apiKeyAuth()(c, next)
})

// ========== Schemas ==========

const createTicketSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().min(1),
  priority: z.enum(['P1', 'P2', 'P3', 'P4']).default('P3'),
  source: z.enum(['SIEM', 'API', 'MANUAL', 'CUSTOMER']).default('API'),
  category: z.string().optional(),
  subcategory: z.string().optional(),
  tags: z.array(z.string()).optional(),
  assignmentGroup: z.string().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
})

const listTicketsQuerySchema = z.object({
  updated_since: z.iso.datetime({ offset: true }).optional(),
  cursor: z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return undefined
      const c = decodeCursor(v)
      if (!c) ctx.addIssue({ code: 'custom', message: 'invalid cursor' })
      return c ?? undefined
    }),
  limit: z.coerce.number().int().min(1).max(OPEN_TICKETS_MAX_LIMIT).default(OPEN_TICKETS_DEFAULT_LIMIT),
  include: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : []))
    .pipe(z.array(z.enum(['notes']))),
})

// ========== Routes ==========

/**
 * POST /api/open/tickets - 通过 API Key 创建工单
 *
 * 认证方式: Authorization: Bearer <WebhookConfig.secret>
 *
 * 适用场景:
 * - 外部脚本/自动化工具创建工单
 * - Collector 推送告警后手动创建工单
 * - 第三方系统集成
 *
 * 示例:
 *   curl -X POST https://signaldesk.example.com/api/open/tickets \
 *     -H "Authorization: Bearer <your-api-key>" \
 *     -H "Content-Type: application/json" \
 *     -d '{"title":"紧急安全事件","description":"...","priority":"P1"}'
 */
openRoutes.post('/tickets', requireScope(API_KEY_SCOPES.TICKETS_WRITE), async (c) => {
  const tenantId = c.get('tenantId') as string
  const body = createTicketSchema.parse(await c.req.json())

  const ticketNumber = await generateTicketNumber(tenantId)

  const ticket = await prisma.ticket.create({
    data: {
      tenantId,
      ticketNumber,
      title: body.title,
      description: body.description,
      priority: body.priority,
      source: body.source,
      status: 'NEW',
      category: body.category,
      subcategory: body.subcategory,
      tags: body.tags || [],
      assignmentGroup: body.assignmentGroup,
      customFields: stripReservedCustomFields(body.customFields) as any,
      currentLevel: 'L1',
      timeline: {
        create: {
          action: 'CREATED',
          description: tr('工单通过 API 创建', 'Created through the API'),
        },
      },
    },
  })

  // 异步挂载 SLA
  await slaAttachQueue.add('attach', { ticketId: ticket.id, tenantId })

  // AI 分诊 + 自动分派：API 建的单和 UI 建的单在系统里必须是同一种东西
  await afterTicketCreated(ticket.id, tenantId)

  // 触发通知
  triggerNotification('TICKET_CREATED', {
    id: ticket.id,
    tenantId,
    ticketNumber: ticket.ticketNumber,
    title: ticket.title,
    priority: ticket.priority,
    status: ticket.status,
    description: ticket.description,
    assigneeId: null,
    assigneeName: null,
    createdById: null,
  })

  logger.info(`[OpenAPI] 创建工单 ${ticketNumber} (${body.priority})`)

  return c.json({
    success: true,
    data: {
      id: ticket.id,
      ticketNumber: ticket.ticketNumber,
      title: ticket.title,
      priority: ticket.priority,
      status: ticket.status,
    },
  }, 201)
})

/**
 * GET /api/open/tickets - 增量拉取有变化的工单（SIEM 回拉用，场景见 services/open-tickets.ts）
 *
 * 要 tickets:sync 作用域（不是 tickets:read，理由见 services/api-key.ts）。
 * 参数：updated_since（ISO 时间，含边界）、cursor（上一页的 nextCursor，优先于 updated_since）、
 * limit（默认 100，最大 200）、include=notes（带对外处理记录，绝不含内部备注）。
 * 按 (updatedAt, id) 升序翻页，hasMore=false 时 nextCursor 为 null。已删除的工单以 deleted:true 返回
 * （只带 id / ticketNumber / updatedAt），SIEM 凭工单号关掉对应 notable。
 *
 * 晚提交的事务可能写下比已拉过的游标更早的 updatedAt，服务端不兜这个：客户端下一轮用
 * updated_since = 上次见到的最大 updatedAt − 2 分钟的重叠窗口，并按工单 id 幂等处理（文档里写明）。
 *
 * 示例:
 *   curl "https://signaldesk.example.com/api/open/tickets?updated_since=2026-10-29T00:00:00Z&include=notes" \
 *     -H "Authorization: Bearer <your-api-key>"
 */
openRoutes.get('/tickets', requireScope(API_KEY_SCOPES.TICKETS_SYNC), async (c) => {
  const tenantId = c.get('tenantId') as string
  const q = listTicketsQuerySchema.parse(c.req.query())

  const data = await listTicketsSince(tenantId, {
    cursor: q.cursor,
    since: q.updated_since ? new Date(q.updated_since) : undefined,
    limit: q.limit,
    includeNotes: q.include.includes('notes'),
  })
  return c.json({ success: true, data })
})

/**
 * GET /api/open/tickets/:id - 通过 API Key 查询工单状态
 */
openRoutes.get('/tickets/:id', requireScope(API_KEY_SCOPES.TICKETS_READ), async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const ticket = await prisma.ticket.findFirst({
    where: { id, tenantId, isDeleted: false },
    select: {
      id: true,
      ticketNumber: true,
      title: true,
      priority: true,
      status: true,
      category: true,
      assignee: { select: { name: true } },
      slaStatus: true,
      closureCode: true,
      resolvedAt: true,
      createdAt: true,
      updatedAt: true,
    },
  })

  if (!ticket) {
    // 也支持按 ticketNumber 查询
    const byNumber = await prisma.ticket.findFirst({
      where: { ticketNumber: id, tenantId, isDeleted: false },
      select: {
        id: true,
        ticketNumber: true,
        title: true,
        priority: true,
        status: true,
        category: true,
        assignee: { select: { name: true } },
        slaStatus: true,
        closureCode: true,
        resolvedAt: true,
        createdAt: true,
        updatedAt: true,
      },
    })

    if (!byNumber) {
      return c.json({ success: false, message: '工单不存在' }, 404)
    }

    return c.json({ success: true, data: byNumber })
  }

  return c.json({ success: true, data: ticket })
})

// ========== 评论写回与 AI 追问（场景见 services/open-comments.ts） ==========

/** 只含空白的正文不收：推到群里是一条空消息，写进工单也没有意义 */
const nonBlank = (max: number) =>
  z.string().min(1).max(max).refine((s) => s.trim().length > 0, { message: 'blank' })

const createCommentSchema = z.object({
  body: nonBlank(OPEN_COMMENT_BODY_MAX),
  visibility: z.enum(['internal', 'public']).default('internal'),
  authorName: nonBlank(OPEN_COMMENT_AUTHOR_MAX).optional(),
  sourceRef: nonBlank(OPEN_COMMENT_SOURCE_REF_MAX).optional(),
  followupId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
})

/** Idempotency-Key 只收可见 ASCII：它要原样进唯一索引，控制字符、超长串没有正当用途 */
const idempotencyKeySchema = z.string().regex(new RegExp(`^[\\x21-\\x7e]{1,${IDEMPOTENCY_KEY_MAX}}$`)).optional()

const failFollowupSchema = z.object({ reason: nonBlank(FOLLOWUP_FAIL_REASON_MAX) })

const listFollowupsQuerySchema = z.object({
  updated_since: z.iso.datetime({ offset: true }).optional(),
  cursor: listTicketsQuerySchema.shape.cursor,
  limit: z.coerce.number().int().min(1).max(OPEN_FOLLOWUPS_MAX_LIMIT).default(OPEN_FOLLOWUPS_DEFAULT_LIMIT),
  status: z.enum(['PENDING', 'DONE', 'FAILED']).optional(),
})

/**
 * 业务错误带稳定的 code（TICKET_NOT_FOUND、FOLLOWUP_NOT_PENDING …），给对接方的程序判断用；
 * 形状与 errorHandler 的 { success:false, error:{ code, message } } 一致
 */
function openError(c: { json: (body: unknown, status: number) => Response }, e: OpenError) {
  return c.json({ success: false, error: { code: e.code, message: e.message } }, e.status)
}

/**
 * 写评论要知道是哪把 Key（幂等记录按 Key 维度、署名带 Key 名）。旧 WebhookConfig.secret 本来就没有
 * tickets:comment 作用域，走不到这里；这一层只防将来有人给旧路径加作用域时这里静默按 undefined 去重
 */
function requireApiKeyIdentity(c: { get: (k: 'apiKeyId' | 'apiKeyName') => string | undefined }) {
  const apiKeyId = c.get('apiKeyId')
  const apiKeyName = c.get('apiKeyName')
  if (!apiKeyId || !apiKeyName) throw new HTTPException(403, { message: '该接口需要在「API Key」页签发的 Key' })
  return { apiKeyId, apiKeyName }
}

/**
 * GET /api/open/followups - 增量拉取 Telegram 群里 /ask 发起的 AI 追问（tickets:sync）
 *
 * 参数与翻页同 GET /api/open/tickets：updated_since、cursor、limit（默认 100，最大 200），另加 status 过滤。
 * 同步程序一般拉 status=PENDING 的去调查，按 id 幂等处理。
 */
openRoutes.get('/followups', requireScope(API_KEY_SCOPES.TICKETS_SYNC), async (c) => {
  const tenantId = c.get('tenantId') as string
  const q = listFollowupsQuerySchema.parse(c.req.query())
  const data = await listFollowupsSince(tenantId, {
    cursor: q.cursor,
    since: q.updated_since ? new Date(q.updated_since) : undefined,
    limit: q.limit,
    status: q.status,
  })
  return c.json({ success: true, data })
})

/**
 * POST /api/open/tickets/:idOrNumber/comments - 往工单上写评论（tickets:comment）
 *
 * 请求体 { body, visibility: internal|public（默认 internal）, authorName?, sourceRef?, followupId? }，
 * 可带 Idempotency-Key 头。重复提交返回第一次的结果（duplicate: true）。
 * authorId 为空，署名「<authorName>（API：<Key 名>）」。评论推到工单的 Telegram 话题，
 * 带 followupId 的回复到发起 /ask 的那条消息下，并在同一事务里把追问标为 DONE。
 * 工单不存在 / 已删除 404；已关闭的工单可以写。
 */
openRoutes.post('/tickets/:idOrNumber/comments', requireScope(API_KEY_SCOPES.TICKETS_COMMENT), async (c) => {
  const tenantId = c.get('tenantId') as string
  const { apiKeyId, apiKeyName } = requireApiKeyIdentity(c)
  const body = createCommentSchema.parse(await c.req.json())
  const idempotencyKey = idempotencyKeySchema.parse(c.req.header('idempotency-key') || undefined)

  const r = await createOpenComment({
    tenantId,
    apiKeyId,
    apiKeyName,
    idOrNumber: c.req.param('idOrNumber') ?? '',
    body: body.body,
    visibility: body.visibility,
    authorName: body.authorName,
    sourceRef: body.sourceRef,
    followupId: body.followupId,
    idempotencyKey,
  })
  if (!r.ok) return openError(c, r)
  return c.json(
    {
      success: true,
      data: { commentId: r.commentId, ...(r.followupId ? { followupId: r.followupId } : {}), duplicate: r.duplicate },
    },
    201
  )
})

/**
 * POST /api/open/followups/:id/fail - AI 追问查不了，标为 FAILED 并在群里回一句（tickets:comment）
 *
 * 请求体 { reason }（≤500）。已经 FAILED 的返回 duplicate: true、不重复发群消息；已 DONE 的 409。
 */
openRoutes.post('/followups/:id/fail', requireScope(API_KEY_SCOPES.TICKETS_COMMENT), async (c) => {
  const tenantId = c.get('tenantId') as string
  requireApiKeyIdentity(c)
  const { reason } = failFollowupSchema.parse(await c.req.json())
  const r = await failFollowup(tenantId, c.req.param('id') ?? '', reason)
  if (!r.ok) return openError(c, r)
  return c.json({ success: true, data: { followupId: r.followupId, status: 'FAILED', duplicate: r.duplicate } })
})

// ========== 改工单状态（场景见 services/open-status.ts） ==========

/**
 * 目标状态只收 IN_PROGRESS / RESOLVED，其余（CLOSED、REOPENED …）一律 400。
 * 结案码只收人工码：AUTO_* 是平台自己流转时记的，外部程序用它就把自己的判定藏进了「系统结案」里
 */
const changeStatusSchema = z
  .object({
    status: z.enum(OPEN_STATUS_TARGETS),
    closureCode: z.enum(HUMAN_CLOSURE_CODES).optional(),
    closureNote: nonBlank(CLOSURE_NOTE_MAX).optional(),
    operatorName: nonBlank(OPEN_STATUS_OPERATOR_MAX).optional(),
    sourceRef: nonBlank(OPEN_COMMENT_SOURCE_REF_MAX).optional(),
    /** 是否推 Telegram 群，默认 true；false = 静默流转（批量结案不刷屏） */
    notify: z.boolean().default(true),
  })
  .superRefine((b, ctx) => {
    if (b.status === 'RESOLVED') {
      if (!b.closureCode) ctx.addIssue({ code: 'custom', path: ['closureCode'], message: 'required for RESOLVED' })
      if (!b.closureNote) ctx.addIssue({ code: 'custom', path: ['closureNote'], message: 'required for RESOLVED' })
    } else {
      // 转处理中带结案信息多半是调用方把两步拼错了，静默丢掉会让它以为说明已经写进去了
      if (b.closureCode !== undefined) ctx.addIssue({ code: 'custom', path: ['closureCode'], message: 'only for RESOLVED' })
      if (b.closureNote !== undefined) ctx.addIssue({ code: 'custom', path: ['closureNote'], message: 'only for RESOLVED' })
    }
  })

/**
 * POST /api/open/tickets/:idOrNumber/status - 改工单状态（tickets:update）
 *
 * 请求体 { status: IN_PROGRESS|RESOLVED, closureCode?, closureNote?, operatorName?, sourceRef?, notify? }，可带 Idempotency-Key 头。
 * notify=false 时静默流转：不推任何 Telegram 群，时间线与审计注明「静默结案，未推送」。
 * 转 RESOLVED 时 closureCode（人工码）与 closureNote（1–2000）必填；转 IN_PROGRESS 时不能带这两项。
 * 状态机不允许 409 INVALID_TRANSITION、并发被别人先改 409 CONFLICT、已是目标状态 409 ALREADY_IN_STATUS；
 * 重放返回第一次的结果（duplicate: true），currentStatus 是工单此刻的状态。每把 Key 每分钟 60 次。时间线、审计与群通报的操作人记「<operatorName>（API：<Key 名>）」
 */
/**
 * 改状态按 Key 限流，每分钟 60 次，超出 429。
 * why：一把 tickets:update 的 Key 出 bug 或泄露时，能在几秒内把全租户的单结案；限流把损害压在一分钟 60 张以内，
 * 值班的人来得及发现、吊销。分诊程序正常是一条 notable 一两次调用，60 次绰绰有余。
 * 挂在 requireScope 之后：没有作用域的请求不占这把 Key 的配额
 */
const OPEN_STATUS_RATE_MAX = 60
const openStatusLimiter = rateLimiter({
  name: 'open-status',
  windowMs: 60_000,
  max: OPEN_STATUS_RATE_MAX,
  keyGenerator: (c) => `open-status:${(c.get('apiKeyId') as string | undefined) ?? getClientIp(c)}`,
  message: '改状态请求过于频繁（每把 Key 每分钟 60 次），请稍后再试',
})

openRoutes.post('/tickets/:idOrNumber/status', requireScope(API_KEY_SCOPES.TICKETS_UPDATE), openStatusLimiter, async (c) => {
  const tenantId = c.get('tenantId') as string
  const { apiKeyId, apiKeyName } = requireApiKeyIdentity(c)
  const body = changeStatusSchema.parse(await c.req.json())
  const idempotencyKey = idempotencyKeySchema.parse(c.req.header('idempotency-key') || undefined)

  const r = await changeOpenTicketStatus({
    tenantId,
    apiKeyId,
    apiKeyName,
    idOrNumber: c.req.param('idOrNumber') ?? '',
    status: body.status,
    closureCode: body.closureCode,
    closureNote: body.closureNote,
    operatorName: body.operatorName,
    sourceRef: body.sourceRef,
    idempotencyKey,
    notify: body.notify,
  })
  if (!r.ok) return openError(c, r)
  return c.json({
    success: true,
    data: {
      ticketId: r.ticketId,
      ticketNumber: r.ticketNumber,
      status: r.status,
      closureCode: r.closureCode,
      currentStatus: r.currentStatus,
      duplicate: r.duplicate,
    },
  })
})

// ========== 满意度评价（无认证，凭 token） ==========

/**
 * 限流。
 *
 * why 必须有：这两条是全站仅有的**无认证且会碰数据库**的端点。token 是 32 字节
 * 随机数，猜不出来，但「猜不出来」不等于「可以随便猜」—— 不限流的话，一台机器
 * 就能把它当成免费的数据库压测入口，顺带把「哪些 token 存在」的时序信息刷出来。
 *
 * 按 IP 而不是按 token 计数：按 token 计的话换个 token 就是新配额，等于没限。
 * 30/min 对真人绰绰有余（打开页面 1 次 + 提交 1 次），对爆破毫无意义。
 */
const surveyLimiter = rateLimiter({
  name: 'open-survey',
  windowMs: 60_000,
  max: 30,
})

const submitSurveySchema = z.object({
  score: z.number().int().min(SURVEY_SCORE_MIN).max(SURVEY_SCORE_MAX),
  comment: z.string().max(2000).optional(),
})

/**
 * GET /api/open/survey/:token - 取评价页上下文
 *
 * 只回工单号与标题。过期 / 已提交 / 不存在统一回 404，不区分 ——
 * 区分等于告诉爆破方「这个 token 命中了，只是已经用过」。
 */
openRoutes.get('/survey/:token', surveyLimiter, async (c) => {
  const ctx = await findOpenSurvey(c.req.param('token') ?? '')
  if (!ctx) {
    throw new HTTPException(404, { message: '评价链接无效或已过期' })
  }
  return c.json({ success: true, data: ctx })
})

/**
 * POST /api/open/survey/:token - 提交评分
 */
openRoutes.post('/survey/:token', surveyLimiter, async (c) => {
  const body = submitSurveySchema.parse(await c.req.json())
  const result = await submitSurvey(c.req.param('token') ?? '', body.score, body.comment)
  if (result !== 'OK') {
    throw new HTTPException(404, { message: '评价链接无效或已过期' })
  }
  return c.json({ success: true })
})
