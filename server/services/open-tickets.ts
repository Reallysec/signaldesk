// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 开放接口：工单增量拉取（GET /api/open/tickets）。
 *
 * 场景：客户的 SIEM 在内网，平台连不进去（例如部署在云上内网的 Splunk ES），只能由 SIEM 每几分钟
 * 主动来拉「上次之后有变化的工单」：工单解决 / 关闭就关掉对应的 notable、按结案码写处置，对外处理记录
 * 同步成 notable 备注。所以每张单要带上挂着的告警与它们的 Splunk 引用（sid、notable event_id）。
 *
 * 「有变化」以工单 updatedAt 为准。只改了别的表的两条路径会在写入处顺带刷新它：
 * 对外评论（services/ticket-comment.ts）与新 notable 记到已有告警上（routes/alerts.ts appendSiemRef）。
 * 告警新归并进工单（关联归并、复发拉回、建单）本来就会 update 工单行，不用另外处理。
 *
 * 已删除的工单也返回（deleted: true，只带 id / ticketNumber / updatedAt）：软删走 ticket.update，
 * updatedAt 随之刷新，删除本身就是一次「变化」。不返回的话 SIEM 永远不知道单子没了，对应的 notable
 * 一直开着；而软删同时把告警的 ticketId 置空，此时已经查不出它挂过哪些告警，SIEM 只能凭本地
 * 「工单号 → event_id」的映射去关，所以工单号必须给。
 *
 * 结案说明（closureNote）不对外：结案弹窗告诉分析员它「会写进工单时间线」，写的人当它是内部说明。
 * 对外只给结案码与结案时间。
 */
import { prisma } from '../lib/prisma'
import { legacySiemRefs, sidOf, type SiemRef } from './alert-normalize'
import { emailServiceDeskName, loadEmailBrand, withEmailBrand } from './email'
import { isReporter, reporterCommentAuthor } from './portal'

export const OPEN_TICKETS_DEFAULT_LIMIT = 100
export const OPEN_TICKETS_MAX_LIMIT = 200
/** 每张单最多带多少条告警：关联归并能把几千条告警挂到一张单上，不设上限一页就能拖垮接口 */
export const OPEN_TICKET_ALERTS_MAX = 200
/** include=notes 时每张单最多带最近多少条对外评论 */
export const OPEN_TICKET_NOTES_MAX = 50
/** 单条对外评论最多给多少字符（邮件回信能把整封带引用的长信塞进一条评论） */
export const OPEN_NOTE_CONTENT_MAX = 4000
/** 每条告警的 sids / eventIds 各最多带最近多少个（siemRefs 本身最多 200 条） */
export const OPEN_ALERT_REFS_MAX = 50
/**
 * 单页累计条目（告警条数，include=notes 时再加对外评论条数）的预算。
 * why：limit 200 张 × 每单 200 条告警 × 每条 50 个引用，再加每单 50 条评论，最坏一页是几十 MB 的响应，
 * SIEM 的 HTTP 客户端（Splunk 模块输入多半有响应大小 / 超时上限）会直接失败，然后每轮都重试同一页、
 * 永远翻不过去。按条目数提前收页，响应体就有上界；至少放进一张单，单张巨单也能翻过去。
 */
export const OPEN_TICKETS_PAGE_ALERT_BUDGET = 2000

// ========== 游标 ==========

export interface TicketCursor {
  /** 上一页最后一张单的 updatedAt */
  t: Date
  /** 同一毫秒内的并列靠 id 排开 */
  id: string
}

/** cuid 的字符集；游标里的 id 要原样进查询条件，只收这些 */
const CURSOR_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

/**
 * 不透明游标：base64url(`${updatedAt 毫秒}.${id}`)。
 * why 毫秒：updatedAt 列是 timestamp(3)，毫秒正好是库里的精度，往返不丢、不进位。
 */
export function encodeCursor(c: TicketCursor): string {
  return Buffer.from(`${c.t.getTime()}.${c.id}`, 'utf8').toString('base64url')
}

/** 解不开就是 null（客户端改过、截断过），由调用方回 400 */
export function decodeCursor(raw: string): TicketCursor | null {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(raw)) return null
  const m = /^(\d{1,15})\.(.+)$/.exec(Buffer.from(raw, 'base64url').toString('utf8'))
  if (!m || !CURSOR_ID_RE.test(m[2])) return null
  const t = new Date(Number(m[1]))
  return isNaN(t.getTime()) ? null : { t, id: m[2] }
}

// ========== 告警的 Splunk 引用 ==========

export interface AlertSiemSource {
  sourcePlatform: string
  externalAlertId: string
  siemRefs: unknown
  /** 只在需要按旧数据还原时才查（见 listTicketsSince），其余为 null */
  rawPayload: unknown
  alertTime: Date
}

export interface AlertSiemIds {
  sid: string | null
  sids: string[]
  eventIds: string[]
  /** sids 或 eventIds 超过 OPEN_ALERT_REFS_MAX，只给了最近的 */
  refsTruncated: boolean
}

/**
 * 告警对应的 sid 与 notable event_id。规则与 ES 回写（soc/connectors/siem-sync.ts refsOf）一致：
 * siemRefs 有内容就用它（每次触发追加一条）；加列之前建的老告警 siemRefs 是空数组，
 * 用 legacySiemRefs 从 externalAlertId（第一次触发的 sid）与 rawPayload（最近一次的报文）还原。
 * 不直接调 refsOf：那个模块带着 BullMQ worker 与 ES 连接器，开放接口不该为两行规则把它们拉进来。
 *
 * 只有 Splunk 告警有这些：别的来源的 externalAlertId 碰巧长成 `xxx-12 位十六进制` 也不能当 sid。
 * sid 取第一次触发的（sidOf），认不出时取引用里的第一个 sid；sids 是引用里去重后的 sid ——
 * 没有 event_id 的 notable（关联搜索结果行）只能按 sid + 实体去 ES 里找，每次触发各有一个 sid。
 * sids / eventIds 各只给最近 OPEN_ALERT_REFS_MAX 个（siemRefs 按触发先后追加，越靠后越新）：
 * 增量拉取的客户端在前几轮已经拿到过早的那些，最近的才是它还没见过的。
 */
export function alertSiemIds(alert: AlertSiemSource): AlertSiemIds {
  if (alert.sourcePlatform !== 'SPLUNK') return { sid: null, sids: [], eventIds: [], refsTruncated: false }
  const stored = Array.isArray(alert.siemRefs) ? (alert.siemRefs as SiemRef[]) : []
  const refs = (stored.length ? stored : legacySiemRefs(alert)).filter((r) => r && typeof r === 'object')
  const sids = latestDistinct(refs.map((r) => r.sid), OPEN_ALERT_REFS_MAX)
  const eventIds = latestDistinct(refs.map((r) => r.eventId), OPEN_ALERT_REFS_MAX)
  const firstSid = refs.find((r) => typeof r.sid === 'string' && r.sid.length > 0)?.sid ?? null
  return {
    sid: sidOf(alert.externalAlertId) ?? firstSid,
    sids: sids.values,
    eventIds: eventIds.values,
    refsTruncated: sids.truncated || eventIds.truncated,
  }
}

/** 去重后最近的 max 个（保持先后顺序），以及是否还有更早的没给 */
function latestDistinct(xs: unknown[], max: number): { values: string[]; truncated: boolean } {
  const seen = new Set<string>()
  const picked: string[] = []
  let truncated = false
  for (let i = xs.length - 1; i >= 0; i--) {
    const x = xs[i]
    if (typeof x !== 'string' || x.length === 0 || seen.has(x)) continue
    seen.add(x)
    if (picked.length < max) picked.push(x)
    else {
      truncated = true
      break
    }
  }
  return { values: picked.reverse(), truncated }
}

// ========== 对外评论的署名 ==========

/**
 * 与门户同一口径（规则见 services/portal.ts reporterCommentAuthor）。
 * SIEM 是客户方的系统，那边看到的备注不该暴露 SOC 的人员名单：服务台成员一律署「服务台」，
 * 文字按租户的门户语言取，与发给报单人的邮件署名同一个来源（email.ts emailServiceDeskName）；
 * 报单人自己写的保留原名（门户里显示「我」）；没有作者的（自动化、非系统用户的邮件回信）
 * 门户里显示「系统」，这里给 null。
 *
 * reporterId 必须是报单人角色的建单人，调用方负责判（见 reporterOf）。
 */
export function noteAuthorName(
  note: { authorId: string | null; authorName: string | null },
  reporterId: string | null,
  serviceDeskName: string
): string | null {
  switch (reporterCommentAuthor(note.authorId, reporterId)) {
    case 'me':
      return note.authorName
    case 'service_desk':
      return serviceDeskName
    default:
      return null
  }
}

/**
 * 工单的报单人 id：建单人是报单人角色（isReporter）才算。
 * why 不能直接用 createdById：分析员在界面上建单时 createdById 就是分析员自己，直接拿来当报单人，
 * 他的对外回复会被判成「报单人本人」，真名就漏出去了。门户里这个问题不存在 —— 门户的「我」是当前
 * 登录的报单人，天然是报单人角色。
 */
export function reporterOf(ticket: { createdById: string | null; createdBy: { role: string } | null }): string | null {
  return ticket.createdBy && isReporter(ticket.createdBy) ? ticket.createdById : null
}

/** 租户门户语言下的「服务台」：与通知里发给报单人的那份同一套取值（设置 → 通用 → 门户语言） */
async function serviceDeskNameOf(tenantId: string): Promise<string> {
  const brand = await loadEmailBrand(tenantId)
  return withEmailBrand(brand, emailServiceDeskName)
}

// ========== 查询 ==========

export interface ListTicketsOptions {
  /** 不传 = 从头 */
  since?: Date
  /** 与 since 同时给时以游标为准 */
  cursor?: TicketCursor
  limit: number
  includeNotes: boolean
  /** 单页条目预算，默认 OPEN_TICKETS_PAGE_ALERT_BUDGET（测试用来压小） */
  alertBudget?: number
}

type AlertRow = {
  id: string
  ticketId: string
  sourcePlatform: string
  externalAlertId: string
  siemRefs: unknown
  rawPayload: unknown
  alertTime: Date
}

type NoteRow = {
  id: string
  ticketId: string
  createdAt: Date
  authorId: string | null
  authorName: string | null
  /** 已截到 OPEN_NOTE_CONTENT_MAX 个字符 */
  content: string
  contentTruncated: boolean
}

/**
 * 按 (updatedAt ASC, id ASC) 取一页本租户的工单（含已删除的，见文件头），连同告警与（可选的）对外评论。
 */
export async function listTicketsSince(tenantId: string, opts: ListTicketsOptions) {
  const { cursor, since, limit } = opts

  /*
   * 游标条件 updatedAt > t OR (updatedAt = t AND id > id)。
   * why 先写一个 updatedAt >= t 再套 OR：Postgres 不会从 OR 里推出范围下界，只有 OR 时
   * (tenantId, updatedAt, id) 索引只能从租户的最早一条扫起、逐行过滤；
   * 有了 >= t 就是一段索引范围扫描，OR 只用来剔掉同一毫秒里已经给过的那几张。
   */
  const where = {
    tenantId,
    ...(cursor
      ? {
          updatedAt: { gte: cursor.t },
          OR: [{ updatedAt: { gt: cursor.t } }, { id: { gt: cursor.id } }],
        }
      : since
        ? { updatedAt: { gte: since } }
        : {}),
  }

  const rows = await prisma.ticket.findMany({
    where,
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    // 多取一张判断还有没有下一页
    take: limit + 1,
    select: {
      id: true,
      ticketNumber: true,
      title: true,
      status: true,
      priority: true,
      closureCode: true,
      resolvedAt: true,
      createdAt: true,
      updatedAt: true,
      createdById: true,
      createdBy: { select: { role: true } },
      isDeleted: true,
    },
  })
  const candidates = rows.slice(0, limit)

  // 先数每张单的告警数（与对外评论数），按页级预算收页（见 OPEN_TICKETS_PAGE_ALERT_BUDGET），再只给收进来的单查明细
  const liveIds = candidates.filter((t) => !t.isDeleted).map((t) => t.id)
  const [counts, noteCounts] = await Promise.all([
    alertCountsOf(tenantId, liveIds),
    opts.includeNotes ? publicNoteCountsOf(liveIds) : Promise.resolve(new Map<string, number>()),
  ])
  const budget = opts.alertBudget ?? OPEN_TICKETS_PAGE_ALERT_BUDGET
  const page: typeof candidates = []
  let used = 0
  for (const t of candidates) {
    const shown =
      Math.min(counts.get(t.id) ?? 0, OPEN_TICKET_ALERTS_MAX) + Math.min(noteCounts.get(t.id) ?? 0, OPEN_TICKET_NOTES_MAX)
    if (page.length > 0 && used + shown > budget) break
    page.push(t)
    used += shown
  }
  const hasMore = rows.length > limit || page.length < candidates.length

  // 已删除的单不查告警（ticketId 已被置空，查也是空）也不查评论（单子没了，内容不再往外发）
  const ids = page.filter((t) => !t.isDeleted).map((t) => t.id)
  const [alerts, notes, serviceDeskName] = await Promise.all([
    ids.length ? alertsOf(tenantId, ids) : Promise.resolve([] as AlertRow[]),
    ids.length && opts.includeNotes ? publicNotesOf(ids) : Promise.resolve([] as NoteRow[]),
    ids.length && opts.includeNotes ? serviceDeskNameOf(tenantId) : Promise.resolve(''),
  ])

  const alertsByTicket = groupByTicket(alerts)
  const notesByTicket = groupByTicket(notes)

  const tickets = page.map((t) => {
    if (t.isDeleted) {
      return {
        id: t.id,
        ticketNumber: t.ticketNumber,
        updatedAt: t.updatedAt,
        deleted: true,
        title: null,
        status: null,
        priority: null,
        closureCode: null,
        resolvedAt: null,
        createdAt: null,
        alerts: [],
        alertCount: 0,
        alertsTruncated: false,
        ...(opts.includeNotes ? { notes: [], notesTruncated: false } : {}),
      }
    }
    const list = alertsByTicket.get(t.id) ?? []
    const alertCount = counts.get(t.id) ?? 0
    const noteList = notesByTicket.get(t.id) ?? []
    const reporterId = reporterOf(t)
    return {
      id: t.id,
      ticketNumber: t.ticketNumber,
      updatedAt: t.updatedAt,
      deleted: false,
      title: t.title,
      status: t.status,
      priority: t.priority,
      closureCode: t.closureCode,
      resolvedAt: t.resolvedAt,
      createdAt: t.createdAt,
      alerts: list.map((a) => ({
        id: a.id,
        sourcePlatform: a.sourcePlatform,
        externalAlertId: a.externalAlertId,
        ...alertSiemIds(a),
      })),
      alertCount,
      alertsTruncated: alertCount > list.length,
      ...(opts.includeNotes
        ? {
            notes: noteList.map((n) => ({
              id: n.id,
              createdAt: n.createdAt,
              authorName: noteAuthorName(n, reporterId, serviceDeskName),
              content: n.content,
              contentTruncated: n.contentTruncated,
            })),
            notesTruncated: (noteCounts.get(t.id) ?? 0) > noteList.length,
          }
        : {}),
    }
  })

  const last = page[page.length - 1]
  return {
    tickets,
    hasMore,
    nextCursor: hasMore && last ? encodeCursor({ t: last.updatedAt, id: last.id }) : null,
  }
}

/** 每张单挂着的告警总数（走 Alert(tenantId, ticketId) 索引） */
async function alertCountsOf(tenantId: string, ticketIds: string[]): Promise<Map<string, number>> {
  if (!ticketIds.length) return new Map()
  const rows = await prisma.alert.groupBy({
    by: ['ticketId'],
    where: { tenantId, ticketId: { in: ticketIds } },
    _count: { _all: true },
  })
  return new Map(rows.map((r) => [r.ticketId as string, r._count._all]))
}

/** 每张单的对外评论总数（走 TicketComment(ticketId, createdAt) 索引） */
async function publicNoteCountsOf(ticketIds: string[]): Promise<Map<string, number>> {
  if (!ticketIds.length) return new Map()
  const rows = await prisma.ticketComment.groupBy({
    by: ['ticketId'],
    where: { ticketId: { in: ticketIds }, isInternal: false },
    _count: { _all: true },
  })
  return new Map(rows.map((r) => [r.ticketId, r._count._all]))
}

/**
 * 每张单最近有活动的 OPEN_TICKET_ALERTS_MAX 条告警，给出去按时间正序。
 * 排序键是 COALESCE(lastOccurrence, createdAt)：lastOccurrence 只在去重计数时写（routes/alerts.ts mergeOccurrence），
 * 建告警时不写 —— 只触发过一次的告警它是 NULL。不能写成 lastOccurrence DESC NULLS LAST：那样刚建、
 * 只触发一次的新告警会排在所有触发过两次以上的老告警后面，反倒先被截掉。
 * why 按最近活动而不是按建立时间：风暴单里最早建的那条告警，后来每次触发都去重进它自己、追加新的 notable
 * 引用 —— 按 createdAt 取最新的会把它截掉，它身上的新 event_id 就拿不到了。
 * 只按 createdAt 正序取最早的也不行：后来才并进来的告警会被截掉。
 * why LATERAL 而不是 findMany({ ticketId: { in } })：后者没法按单限量，一张挂了几千条告警的单
 * 就把整页拖垮；按单各查一次又是一页 200 次往返。
 * rawPayload 只在 siemRefs 为空的 Splunk 老告警上取（还原引用要用，见 alertSiemIds），
 * 其余不取 —— 报文可能很大，一页几万条告警全带上就是几十 MB。
 * `"siemRefs" -> 0 IS NULL` 同时覆盖空数组与非数组，不用 jsonb_array_length（遇非数组会报错）。
 */
function alertsOf(tenantId: string, ticketIds: string[]): Promise<AlertRow[]> {
  return prisma.$queryRaw<AlertRow[]>`
    SELECT a.* FROM unnest(${ticketIds}::text[]) AS t(id)
    CROSS JOIN LATERAL (
      SELECT x.id, x."ticketId", x."sourcePlatform"::text AS "sourcePlatform", x."externalAlertId",
             x."siemRefs", x."alertTime", x."createdAt",
             CASE WHEN x."sourcePlatform" = 'SPLUNK' AND x."siemRefs" -> 0 IS NULL THEN x."rawPayload" END AS "rawPayload"
      FROM "Alert" x
      WHERE x."tenantId" = ${tenantId} AND x."ticketId" = t.id
      ORDER BY COALESCE(x."lastOccurrence", x."createdAt") DESC, x.id DESC
      LIMIT ${OPEN_TICKET_ALERTS_MAX}
    ) a
    ORDER BY a."ticketId", a."createdAt", a.id`
}

/**
 * 每张单最近 OPEN_TICKET_NOTES_MAX 条对外评论：里层按时间倒序取最近的，外层翻回正序（对话的读法）。
 * 正文在库里就截到 OPEN_NOTE_CONTENT_MAX 个字符（PG 按字符计，不按字节），超长的不整条搬出来。
 * 只取 isInternal = false：内部备注绝不能出现在开放接口里。
 * TicketComment 没有 tenantId 列：传进来的工单 id 已经按租户过滤过，租户隔离由它保证。
 */
function publicNotesOf(ticketIds: string[]): Promise<NoteRow[]> {
  return prisma.$queryRaw<NoteRow[]>`
    SELECT c.* FROM unnest(${ticketIds}::text[]) AS t(id)
    CROSS JOIN LATERAL (
      SELECT y.id, y."ticketId", y."createdAt", y."authorId", y."authorName",
             left(y.content, ${OPEN_NOTE_CONTENT_MAX}::int) AS content,
             char_length(y.content) > ${OPEN_NOTE_CONTENT_MAX}::int AS "contentTruncated"
      FROM "TicketComment" y
      WHERE y."ticketId" = t.id AND y."isInternal" = false
      ORDER BY y."createdAt" DESC, y.id DESC
      LIMIT ${OPEN_TICKET_NOTES_MAX}
    ) c
    ORDER BY c."ticketId", c."createdAt", c.id`
}

function groupByTicket<T extends { ticketId: string }>(rows: T[]): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const r of rows) {
    const list = m.get(r.ticketId)
    if (list) list.push(r)
    else m.set(r.ticketId, [r])
  }
  return m
}
