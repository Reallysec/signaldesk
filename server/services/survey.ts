// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { randomBytes } from 'node:crypto'
import { prisma } from '../lib/prisma'
import { logger } from '../lib/logger'

/**
 * 结案满意度评价（CSAT）。
 *
 * 整套逻辑围绕一个约束：**被服务的人往往没有本系统账号**。所以评价页靠一次性
 * token 而不是登录态，本文件里的取值/提交都以 token 为凭据。
 */

/**
 * 链接有效期。
 *
 * why 30 天：短于一个自然月的话，客户请个长假回来链接就废了；长于一个月的话，
 * 收回来的分数已经不是对这次服务的评价，而是对「我还记得当时挺烦的」的评价，
 * 拿去算月度 CSAT 只会污染当期口径。
 */
export const SURVEY_EXPIRY_DAYS = 30

/** 1-5 分制。上下界在这里定义一次，路由与前端都引它。 */
export const SURVEY_SCORE_MIN = 1
export const SURVEY_SCORE_MAX = 5

/**
 * 评价链接。
 *
 * 放在 service 而不是 email.ts：结案邮件、站内信、将来的短信都要用同一个地址，
 * 拼在各自的模板里迟早会分叉。域名口径跟随重置密码链接（auth.ts）用
 * WEBSITE_DOMAIN，不新引一个环境变量。
 */
export function surveyUrl(token: string): string {
  const base = process.env.WEBSITE_DOMAIN || 'http://localhost:5173'
  return `${base}/survey?token=${token}`
}

/**
 * 该工单该不该发评价。
 *
 * 口径：**存在一个「被服务的人」**。三种算数：挂了客户档案（customerId）、
 * 手填了客户名（customerName）、或建单人本身是门户报单人（CUSTOMER_USER）。
 *
 * why 要卡这一条：SOC 自己巡检发现问题、自己建单自己处置的单子占了相当比例，
 * 这类单没有评价对象，发出去也没人评。但它们照样进 CSAT 的分母，回收率会被
 * 稀释到失真 —— 指标不是「客户满不满意」而是「有多少单是内部单」，
 * 那这套指标就白做了。
 */
export async function shouldSurvey(
  tenantId: string,
  ticket: { customerId: string | null; customerName: string | null; createdById: string | null }
): Promise<boolean> {
  if (ticket.customerId || ticket.customerName) return true
  if (!ticket.createdById) return false
  const creator = await prisma.user.findFirst({
    where: { id: ticket.createdById, tenantId },
    select: { role: true },
  })
  return creator?.role === 'CUSTOMER_USER'
}

/**
 * 工单结案时发出评价。不符合口径、或已经发过就返回 null。
 *
 * why 已发过不重发：工单 REOPENED 之后再次结案会第二次走到这里。重发意味着
 * 覆盖掉客户上次给的分（一单一评是表结构层面的约束），等于让「重开一次」
 * 成为刷分手段。以第一次结案发出的那份为准。
 */
export async function issueSurvey(
  tenantId: string,
  ticket: { id: string; customerId: string | null; customerName: string | null; createdById: string | null }
): Promise<{ token: string; url: string } | null> {
  if (!(await shouldSurvey(tenantId, ticket))) return null

  const existing = await prisma.ticketSurvey.findFirst({
    where: { tenantId, ticketId: ticket.id },
    select: { token: true },
  })
  if (existing) return { token: existing.token, url: surveyUrl(existing.token) }

  // randomBytes 而不是 cuid/Math.random：token 是这条链路上唯一的凭据，
  // cuid 含时间戳与计数器，可预测；Math.random 不是密码学随机数。
  const token = randomBytes(32).toString('hex')
  const expiresAt = new Date(Date.now() + SURVEY_EXPIRY_DAYS * 24 * 60 * 60 * 1000)

  try {
    await prisma.ticketSurvey.create({
      data: { tenantId, ticketId: ticket.id, token, expiresAt },
    })
  } catch (err) {
    // ticketId 唯一：并发结案时后一个会撞唯一约束。这不是错误，重查一次即可。
    const race = await prisma.ticketSurvey.findFirst({
      where: { tenantId, ticketId: ticket.id },
      select: { token: true },
    })
    if (race) return { token: race.token, url: surveyUrl(race.token) }
    logger.error({ err: (err as Error).message, ticketId: ticket.id }, '[Survey] 创建评价失败')
    return null
  }

  return { token, url: surveyUrl(token) }
}

/** 公开页面能看到的字段。**刻意只有工单号与标题** —— 见 findOpenSurvey。 */
export interface SurveyContext {
  ticketNumber: string
  title: string
  expiresAt: Date
}

/**
 * 取某工单已发出的评价链接，没有则 undefined。
 *
 * why 只读不发：结案邮件是**通知链路**上的一环，不该顺手写库。评价记录已经在
 * 结案那一刻由 issueSurvey 幂等地建好（routes/tickets.ts），这里取现成的就行。
 * 取不到只有一个含义 —— 这单没有评价对象（shouldSurvey 判否），邮件不附入口。
 *
 * 返回 undefined 而不是 null：调用方直接喂给 renderTicketResolved 的可选参数。
 */
export async function existingSurveyUrl(
  tenantId: string,
  ticketId: string
): Promise<string | undefined> {
  const row = await prisma.ticketSurvey.findFirst({
    where: { tenantId, ticketId },
    select: { token: true },
  })
  return row ? surveyUrl(row.token) : undefined
}

/**
 * 按 token 取一份仍可填写的评价。过期、已提交、不存在一律返回 null
 * （对外不区分，避免把「这个 token 存在过」这件事泄露出去）。
 *
 * **这是全仓唯一一处不带 tenantId 的查询**：token 是全局唯一的随机凭据，
 * 调用方在此之前没有任何租户上下文（评价页不需要登录）。租户是**查出来的**，
 * 不是传进来的 —— 后续任何写入都用这一行自己的 tenantId。
 *
 * 返回体只含工单号与标题。why 用白名单 select 而不是返回整个 ticket：
 * 这是一个无认证端点，一旦带出 description / comments / timeline / aiAnalysis，
 * 拿到链接的人（邮件抄送人、转发链上的任何人）就能读到内部研判与处置全过程。
 */
export async function findOpenSurvey(token: string): Promise<SurveyContext | null> {
  const survey = await prisma.ticketSurvey.findUnique({
    where: { token },
    select: {
      expiresAt: true,
      respondedAt: true,
      ticket: { select: { ticketNumber: true, title: true } },
    },
  })
  if (!survey) return null
  if (survey.respondedAt) return null
  if (survey.expiresAt.getTime() <= Date.now()) return null

  return {
    ticketNumber: survey.ticket.ticketNumber,
    title: survey.ticket.title,
    expiresAt: survey.expiresAt,
  }
}

export type SubmitResult = 'OK' | 'INVALID'

/**
 * 提交评分。成功后 token 立即失效。
 *
 * why 只许提交一次、不许改：允许改就必须允许「读回已提交的分数」，那么任何拿到
 * 转发邮件的人都能看到客户打了几分、写了什么评语 —— 评语里经常是对具体处理人的
 * 抱怨。一次性提交把这个泄露面直接去掉。客户填错了走人工改，不走这个端点。
 *
 * 失效靠 where 里的 `respondedAt: null` 完成，并且它同时是并发下的乐观锁：
 * 两个请求同时提交只有一个能拿到 1 行，另一个得到 INVALID。
 */
export async function submitSurvey(
  token: string,
  score: number,
  comment?: string | null
): Promise<SubmitResult> {
  const done = await prisma.ticketSurvey.updateMany({
    where: { token, respondedAt: null, expiresAt: { gt: new Date() } },
    data: { score, comment: comment?.trim() || null, respondedAt: new Date() },
  })
  return done.count === 1 ? 'OK' : 'INVALID'
}

/** 工单详情页展示用。已提交才有意义，未提交返回 null。 */
export async function getTicketSurvey(tenantId: string, ticketId: string) {
  return prisma.ticketSurvey.findFirst({
    where: { tenantId, ticketId, respondedAt: { not: null } },
    select: { score: true, comment: true, respondedAt: true },
  })
}

export interface CsatSummary {
  /** 窗口内发出的评价数 —— 回收率的分母 */
  sent: number
  /** 其中已回收的份数 */
  responded: number
  /** 回收率（百分比，两位小数） */
  responseRate: number
  /** 已回收部分的平均分；无回收时为 0 */
  avgScore: number
  /** 1-5 各档的份数，没人打的档也补 0，前端不用自己兜 */
  distribution: Record<string, number>
}

/**
 * 某时间窗内的 CSAT 聚合。
 *
 * **回收率的分母是「窗口内发出的评价数」（按 sentAt 落窗），不是窗口内结案的
 * 工单数，也不是窗口内收到的回复数。** why：
 *   - 用结案单数当分母，会把「不该发评价的内部单」算进来，回收率永远上不去；
 *   - 分子分母各按自己的时间落窗（发出按 sentAt、回复按 respondedAt）会算出
 *     跨期错配的比率，极端情况能超过 100%。
 * 现在的口径是一个干净的同批次（cohort）比率：这批发出去的，回来了多少。
 * 代价是刚过去的窗口回收率会偏低（链接有 30 天有效期，人还没来得及填），
 * 这是正确的偏低，不是错误。
 */
export async function summarizeCsat(
  tenantId: string,
  start: Date,
  end: Date,
  // 查看者的工单可见范围（access-scope 的 where 片段）；缺省/空对象 = 全租户
  ticketScopeWhere?: Record<string, unknown>
): Promise<CsatSummary> {
  const sentIn = { gte: start, lte: end }
  const scoped =
    ticketScopeWhere && Object.keys(ticketScopeWhere).length > 0 ? { ticket: ticketScopeWhere } : {}

  const [sent, byScore] = await Promise.all([
    prisma.ticketSurvey.count({ where: { tenantId, sentAt: sentIn, ...scoped } }),
    prisma.ticketSurvey.groupBy({
      by: ['score'],
      where: { tenantId, sentAt: sentIn, score: { not: null }, ...scoped },
      _count: { _all: true },
    }),
  ])

  const distribution: Record<string, number> = {}
  for (let s = SURVEY_SCORE_MIN; s <= SURVEY_SCORE_MAX; s++) distribution[String(s)] = 0

  let responded = 0
  let total = 0
  for (const row of byScore) {
    const n = row._count._all
    responded += n
    total += (row.score ?? 0) * n
    if (row.score != null) distribution[String(row.score)] = n
  }

  return {
    sent,
    responded,
    responseRate: sent > 0 ? Math.round((responded / sent) * 10000) / 100 : 0,
    avgScore: responded > 0 ? Math.round((total / responded) * 100) / 100 : 0,
    distribution,
  }
}
