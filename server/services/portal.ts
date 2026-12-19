// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 客户门户与服务目录（5-5）。
 *
 * 这里最重要的不是目录，是**记录级隔离**。
 *
 * 本次之前，CUSTOMER_USER 登录后 `GET /api/tickets` 与 `GET /api/tickets/:id`
 * 都没有任何按人过滤 —— 他能读到本租户**全部**工单：别的客户报的单、内部安全事件、
 * 处置过程、附件、评论。角色只在「不能改告警状态」「不能当负责人」这类**写**路径上
 * 拦过，读侧一直是敞开的。客户门户一上线，这就是直接的数据泄露。
 *
 * 所以门户不是「加个好看的界面」，它的前提是先把客户能看见的记录范围钉死。
 */

import type { AuthUser } from '../middleware/auth'

/** 报单方角色 —— 只能看自己提的单子，看不到任何内部处置信息 */
export const REPORTER_ROLE = 'CUSTOMER_USER'

export function isReporter(user: { role?: string | null }): boolean {
  return user.role === REPORTER_ROLE
}

/*
 * 报单人的可见范围（原 reporterTicketScope）已并入 services/access-scope.ts ——
 * 那里把「仅本人 / 本组 / 本租户」三档收在一处，报单人只是恒为 OWN 的那一档。
 * 留两套等价实现的话，改了一处忘了另一处就会出现「列表看得到、详情 404」这类
 * 说不清的行为。
 */

/**
 * 客户提单时被强制覆盖的字段。
 *
 * why 不是「校验后拒绝」而是「直接覆盖」：这些字段对报单人没有任何合法用途，
 * 报错只会让门户表单变得难用；而放行就意味着客户能把工单直接指派给某个分析师、
 * 或者伪造成 SIEM 来源混进自动化规则的触发条件里。
 */
export function reporterTicketOverrides(): Record<string, unknown> {
  return {
    source: 'CUSTOMER',
    // 分派交给派工引擎/人工，客户说了不算
    assigneeId: undefined,
    assignmentGroup: undefined,
    // 门户表单不发这两项。放行则报单人能预置 aiTriage / 剧本进度伪造分诊记录，
    // 或猜内部资产 id 把资产挂上来
    customFields: {},
    assetIds: [],
  }
}

/**
 * customFields 里由系统写入、不许调用方预置的键：
 * aiTriage 是 AI 分诊结果（前端据此渲染「采纳建议」卡），playbookRun 是剧本 checklist 进度，
 * aiInvestigation 是调查结论。外部调用方预置这些键就能伪造一张建议卡或一份调查。
 */
const RESERVED_CUSTOM_FIELD_KEYS = ['aiTriage', 'playbookRun', 'aiInvestigation'] as const

export function stripReservedCustomFields(
  customFields: Record<string, unknown> | undefined
): Record<string, unknown> {
  if (!customFields) return {}
  const cleaned = { ...customFields }
  for (const key of RESERVED_CUSTOM_FIELD_KEYS) delete cleaned[key]
  return cleaned
}

/**
 * 用调用方提交的自定义字段替换**用户键**，系统键始终留在库里的那份。
 *
 * PATCH 的语义仍是整包替换用户字段（少传一个键就是删掉它）。
 * 但 aiTriage / playbookRun / aiInvestigation 不在这包里：编辑表单把整列提交上来时，
 * 旧快照会盖掉分诊刚写完的建议，调用方也能顺手伪造这些键。
 */
export function applyCustomFieldsPatch(
  existing: unknown,
  incoming: Record<string, unknown> | undefined
): Record<string, unknown> {
  const base =
    existing && typeof existing === 'object' && !Array.isArray(existing)
      ? (existing as Record<string, unknown>)
      : {}
  const preserved: Record<string, unknown> = {}
  for (const key of RESERVED_CUSTOM_FIELD_KEYS) {
    if (Object.prototype.hasOwnProperty.call(base, key)) preserved[key] = base[key]
  }
  return { ...stripReservedCustomFields(incoming), ...preserved }
}

/** 门户里客户能提交的优先级 —— 不给 P1：定级是分诊的职责，不是报单人的 */
export const REPORTER_PRIORITIES = ['P2', 'P3', 'P4'] as const

/**
 * 客户能看到的工单字段。
 *
 * 白名单而不是「删掉几个敏感字段」：黑名单的问题是每加一个新字段就默认对客户可见，
 * 而新字段是不断加的（本轮就加了 assetIds / resolvedAt）。
 * 这里刻意不含：assignmentExplanation（派工评分）、aiSummary（内部研判）、
 * rawPayload（SIEM 原文）、assetIds（内部资产台账）、relatedAlertIds、slaStatus。
 */
export const REPORTER_TICKET_SELECT = {
  id: true,
  ticketNumber: true,
  title: true,
  description: true,
  status: true,
  priority: true,
  category: true,
  subcategory: true,
  source: true,
  createdAt: true,
  updatedAt: true,
  resolvedAt: true,
} as const

/**
 * 报单人看得到的评论：只有对外评论（isInternal=false），按时间正序（对话的读法）。
 *
 * why 详情里要带评论：报单人能发评论，却看不到 SOC 的公开回复，门户就成了单向的（联调 D8）。
 * 署名统一成「服务台」：客户看到的是服务台在回复，不是哪位分析员 ——
 * 不暴露 SOC 的人员名单，人员轮换时对话也不断档。所以连 authorName 都不查：
 * authorId 只用来分出「我 / 服务台 / 系统」，不回给客户。
 * 评论没有单独的附件与 @提及元数据（提及只用来发通知、不落库），正文就是客户能看到的全部。
 */
export const REPORTER_COMMENT_SELECT = {
  where: { isInternal: false },
  orderBy: { createdAt: 'asc' },
  select: { id: true, content: true, authorId: true, createdAt: true },
} as const

/** me：报单人自己；service_desk：服务台任一成员；system：没有作者的（自动化、系统写入） */
export type ReporterCommentAuthor = 'me' | 'service_desk' | 'system'

export interface ReporterComment {
  id: string
  content: string
  author: ReporterCommentAuthor
  createdAt: Date
}

/**
 * 一条对外评论在报单人眼里是谁写的。门户与开放接口（services/open-tickets.ts）共用这一条规则，
 * 客户侧看到的署名不能两处各算一套。
 */
export function reporterCommentAuthor(authorId: string | null, reporterId: string | null): ReporterCommentAuthor {
  return authorId === null ? 'system' : authorId === reporterId ? 'me' : 'service_desk'
}

export function toReporterComments(
  rows: Array<{ id: string; content: string; authorId: string | null; createdAt: Date }>,
  userId: string
): ReporterComment[] {
  return rows.map((r) => ({
    id: r.id,
    content: r.content,
    author: reporterCommentAuthor(r.authorId, userId),
    createdAt: r.createdAt,
  }))
}
