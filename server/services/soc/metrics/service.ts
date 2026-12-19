// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * SOC 运营指标：结案码、AI 与人工判定对比、处置误封、MTTA / MTTR、告警量与建单率。
 *
 * 用途：判断 AI 处置能否从影子模式转正要有数可看；SOC 周报 / 月报要 MTTA、MTTR、误报率。
 *
 * 口径：
 * - 工单类（MTTA、MTTR、结案码、AI 对比、处置）一律套查看者的记录可见范围（access-scope），
 *   与 report-metrics.ts 同一做法；告警计数不在记录范围模型里，保持全租户（同 dashboard）。
 * - 聚合只在 SQL 里做到「分组计数」，判定逻辑（码归类、一致与否）走纯函数，便于单测。
 */
import { Prisma } from '@prisma/client'
import { prisma } from '../../../lib/prisma'
import { csvCell } from '../../../lib/csv'
import { ticketScopeSql, type TicketScope } from '../../access-scope'
import { compareVerdict } from '../../closure'

export interface SocMetrics {
  period: { start: string; end: string }
  tickets: {
    created: number
    /** 本期创建、带告警来源的工单（relatedAlertIds 非空） */
    createdFromAlerts: number
    /** 本期结案（进入 RESOLVED / CLOSED）的工单 */
    closed: number
    /** 平均 / 中位首次响应用时（分钟），本期创建且已有首次响应的工单 */
    mttaMinutes: number | null
    mttaMedianMinutes: number | null
    mttaSamples: number
    /** 平均 / 中位解决用时（分钟），本期结案的工单 */
    mttrMinutes: number | null
    mttrMedianMinutes: number | null
    /** 本期结案工单按结案码分布；没有结案码的旧数据记 UNSET */
    byClosureCode: Record<string, number>
    /** FALSE_POSITIVE / 有结案码的结案数（%）；分母为 0 时 null */
    falsePositiveRate: number | null
  }
  alerts: {
    total: number
    /** 去重前的触发次数（occurrenceCount 之和） */
    occurrences: number
    withTicket: number
    /** 建单率：挂上工单的告警 / 告警总数（%） */
    ticketRate: number | null
    bySource: AlertGroup[]
    byRule: AlertGroup[]
  }
  ai: AiAgreementSummary & { reviews: ReviewSummary }
  actions: ActionSummary
}

export interface AlertGroup {
  key: string
  total: number
  withTicket: number
  /** 挂的工单（可见范围内）已结案且结案码为 FALSE_POSITIVE 的告警数 */
  falsePositive: number
}

export interface AiAgreementSummary {
  /** 本期带人工判定的调查数 */
  judged: number
  agree: number
  disagree: number
  undetermined: number
  /** 人工码不表达真假（重复、运维恢复等），不参与对比 */
  notComparable: number
  /** agree / (agree + disagree + undetermined)（%） */
  agreementRate: number | null
  /** AI 结论 × 人工码 的计数矩阵：matrix[aiVerdict][closureCode] */
  matrix: Record<string, Record<string, number>>
}

export interface ReviewSummary {
  total: number
  correct: number
  partial: number
  wrong: number
  /** CORRECT / total（%）。部分正确不计入正确：准出线要的是「结论正确」 */
  correctRate: number | null
}

export interface ActionSummary {
  total: number
  byStatus: Record<string, number>
  shadow: number
  rejected: number
  expired: number
  /** 真正改过客户环境的动作（executedAt 非空；同一次云端改动只计一次） */
  executed: number
  /** 其中带到期回滚时间的（B 级 TTL 动作）—— 误封率的分母 */
  executedWithTtl: number
  rolledBack: number
  /** 有 TTL、却在到期前被人撤掉 —— 误封指标（不含熔断兜底、只释放本工单） */
  rolledBackEarly: number
  /** 没有 TTL 的 A / C 级被人撤销，单列，不进误封率 */
  manualRevoked: number
  /** rolledBackEarly / executedWithTtl（%） */
  misblockRate: number | null
}

/** 百分比，保留一位小数；分母为 0 返回 null（「没数据」不是 0%） */
export function pct(num: number, den: number): number | null {
  if (den <= 0) return null
  return Math.round((num / den) * 1000) / 10
}

function roundOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : null
}

/** 由 (AI 结论, 人工码, 数量) 分组汇总一致率 */
export function summarizeAiAgreement(
  rows: Array<{ verdict: string | null; humanVerdict: string | null; n: number }>
): AiAgreementSummary {
  const out: AiAgreementSummary = {
    judged: 0, agree: 0, disagree: 0, undetermined: 0, notComparable: 0, agreementRate: null, matrix: {},
  }
  for (const r of rows) {
    const n = Number(r.n)
    if (!r.humanVerdict) continue
    out.judged += n
    const ai = r.verdict ?? 'NONE'
    out.matrix[ai] ??= {}
    out.matrix[ai][r.humanVerdict] = (out.matrix[ai][r.humanVerdict] ?? 0) + n
    const cmp = compareVerdict(r.verdict, r.humanVerdict)
    if (cmp === 'agree') out.agree += n
    else if (cmp === 'disagree') out.disagree += n
    else if (cmp === 'undetermined') out.undetermined += n
    else out.notComparable += n
  }
  out.agreementRate = pct(out.agree, out.agree + out.disagree + out.undetermined)
  return out
}

export function summarizeReviews(rows: Array<{ reviewResult: string; n: number }>): ReviewSummary {
  const get = (k: string) => Number(rows.find((r) => r.reviewResult === k)?.n ?? 0)
  const correct = get('CORRECT')
  const partial = get('PARTIAL')
  const wrong = get('WRONG')
  const total = correct + partial + wrong
  return { total, correct, partial, wrong, correctRate: pct(correct, total) }
}

export function summarizeActions(
  rows: Array<{ status: string; n: number }>,
  extra: { executed: number; executedWithTtl: number; rolledBackEarly: number; manualRevoked: number }
): ActionSummary {
  const byStatus: Record<string, number> = {}
  let total = 0
  for (const r of rows) {
    byStatus[r.status] = Number(r.n)
    total += Number(r.n)
  }
  return {
    total,
    byStatus,
    shadow: byStatus.SHADOW ?? 0,
    rejected: byStatus.REJECTED ?? 0,
    expired: byStatus.EXPIRED ?? 0,
    executed: extra.executed,
    executedWithTtl: extra.executedWithTtl,
    rolledBack: byStatus.ROLLED_BACK ?? 0,
    rolledBackEarly: extra.rolledBackEarly,
    manualRevoked: extra.manualRevoked,
    // 封顶 100%：分子按动作的 createdAt 落窗，继承行的执行记在原持有行上，窗口边界上可能出现
    // 「本期撤销的继承行、其执行在上一期」—— 分子比分母多一点，比率不该超过 100%
    misblockRate: (() => {
      const v = pct(extra.rolledBackEarly, extra.executedWithTtl)
      return v === null ? null : Math.min(v, 100)
    })(),
  }
}

const RULE_GROUP_LIMIT = 20

export async function computeSocMetrics(
  tenantId: string,
  start: Date,
  end: Date,
  scope?: TicketScope
): Promise<SocMetrics> {
  const scopeSql = ticketScopeSql(scope, 't')
  /** 「只释放本工单」时接过持有权的继承行（shared.ts handOver），见下方处置统计 */
  const inherited = Prisma.sql`(COALESCE(r."result", '{}'::jsonb) ? 'inheritedFrom')`

  // 告警分组：按来源平台 / 规则名。误报列只数可见范围内的工单 ——
  // 告警本身全租户可见，但工单的结案判定是工单数据，GROUP 模式下不该看到别组单子的判定
  const alertGroups = (column: 'sourcePlatform' | 'ruleName', limit?: number) => {
    const col = Prisma.raw(`a."${column}"`)
    return prisma.$queryRaw<Array<{ key: string | null; total: number; with_ticket: number; fp: number }>>`
      SELECT ${col}::text AS key,
             COUNT(*)::int AS total,
             COUNT(a."ticketId")::int AS with_ticket,
             COUNT(*) FILTER (WHERE t."closureCode" = 'FALSE_POSITIVE')::int AS fp
      FROM "Alert" a
      LEFT JOIN "Ticket" t
        ON t."id" = a."ticketId" AND t."tenantId" = a."tenantId" AND t."isDeleted" = false AND ${scopeSql}
      WHERE a."tenantId" = ${tenantId}
        AND a."alertTime" >= ${start} AND a."alertTime" <= ${end}
      GROUP BY 1
      ORDER BY 2 DESC
      ${limit ? Prisma.sql`LIMIT ${limit}` : Prisma.empty}
    `
  }

  const [
    created,
    createdFromAlerts,
    mtta,
    mttr,
    closureRows,
    alertTotals,
    bySource,
    byRule,
    aiRows,
    reviewRows,
    actionRows,
    actionExtra,
  ] = await Promise.all([
    prisma.$queryRaw<[{ n: number }]>`
      SELECT COUNT(*)::int AS n FROM "Ticket" t
      WHERE t."tenantId" = ${tenantId} AND t."isDeleted" = false
        AND t."createdAt" >= ${start} AND t."createdAt" <= ${end} AND ${scopeSql}
    `,
    prisma.$queryRaw<[{ n: number }]>`
      SELECT COUNT(*)::int AS n FROM "Ticket" t
      WHERE t."tenantId" = ${tenantId} AND t."isDeleted" = false
        AND t."createdAt" >= ${start} AND t."createdAt" <= ${end} AND ${scopeSql}
        AND cardinality(t."relatedAlertIds") > 0
    `,
    // MTTA：首次响应优先取 SLA 里程碑 firstResponseAt（离开 NEW 的时刻，SLA 引擎写的）；
    // 没挂 SLA 规则的单没有这个字段，退回到「第一次由人做的状态变更」。
    // slaStatus 里是 ISO 字符串（带 Z），转成 UTC 的无时区时间戳再和 createdAt（Prisma 存 UTC）相减，
    // 不经会话时区，避免服务器时区不是 UTC 时差出几个小时
    prisma.$queryRaw<[{ avg: number | null; median: number | null; n: number }]>`
      SELECT AVG(m) AS avg, percentile_cont(0.5) WITHIN GROUP (ORDER BY m) AS median, COUNT(m)::int AS n
      FROM (
        SELECT EXTRACT(EPOCH FROM (COALESCE(
                 ((t."slaStatus"->>'firstResponseAt')::timestamptz AT TIME ZONE 'UTC'),
                 (SELECT MIN(tl."createdAt") FROM "TicketTimeline" tl
                   WHERE tl."ticketId" = t."id" AND tl."action" = 'STATUS_CHANGED' AND tl."performedById" IS NOT NULL)
               ) - t."createdAt")) / 60 AS m
        FROM "Ticket" t
        WHERE t."tenantId" = ${tenantId} AND t."isDeleted" = false
          AND t."createdAt" >= ${start} AND t."createdAt" <= ${end} AND ${scopeSql}
      ) x
      WHERE m IS NOT NULL AND m >= 0
    `,
    prisma.$queryRaw<[{ avg: number | null; median: number | null; n: number }]>`
      SELECT AVG(m) AS avg, percentile_cont(0.5) WITHIN GROUP (ORDER BY m) AS median, COUNT(*)::int AS n
      FROM (
        SELECT EXTRACT(EPOCH FROM (t."resolvedAt" - t."createdAt")) / 60 AS m
        FROM "Ticket" t
        WHERE t."tenantId" = ${tenantId} AND t."isDeleted" = false
          AND t."status" IN ('RESOLVED', 'CLOSED')
          AND t."resolvedAt" >= ${start} AND t."resolvedAt" <= ${end} AND ${scopeSql}
      ) x
    `,
    prisma.$queryRaw<Array<{ code: string | null; n: number }>>`
      SELECT t."closureCode"::text AS code, COUNT(*)::int AS n
      FROM "Ticket" t
      WHERE t."tenantId" = ${tenantId} AND t."isDeleted" = false
        AND t."status" IN ('RESOLVED', 'CLOSED')
        AND t."resolvedAt" >= ${start} AND t."resolvedAt" <= ${end} AND ${scopeSql}
      GROUP BY 1
    `,
    prisma.$queryRaw<[{ total: number; occurrences: number | null; with_ticket: number }]>`
      SELECT COUNT(*)::int AS total, SUM(a."occurrenceCount")::int AS occurrences, COUNT(a."ticketId")::int AS with_ticket
      FROM "Alert" a
      WHERE a."tenantId" = ${tenantId} AND a."alertTime" >= ${start} AND a."alertTime" <= ${end}
    `,
    alertGroups('sourcePlatform'),
    alertGroups('ruleName', RULE_GROUP_LIMIT),
    // AI 对比按「人工判定落下的时刻」落窗：要回答的是「这段时间结的案里 AI 说对了多少」
    prisma.$queryRaw<Array<{ verdict: string | null; humanVerdict: string | null; n: number }>>`
      SELECT i."verdict"::text AS verdict, i."humanVerdict"::text AS "humanVerdict", COUNT(*)::int AS n
      FROM "AiInvestigation" i
      JOIN "Ticket" t ON t."id" = i."ticketId" AND t."tenantId" = i."tenantId" AND t."isDeleted" = false
      WHERE i."tenantId" = ${tenantId} AND i."humanVerdict" IS NOT NULL
        AND i."humanVerdictAt" >= ${start} AND i."humanVerdictAt" <= ${end} AND ${scopeSql}
      GROUP BY 1, 2
    `,
    prisma.$queryRaw<Array<{ reviewResult: string; n: number }>>`
      SELECT i."reviewResult"::text AS "reviewResult", COUNT(*)::int AS n
      FROM "AiInvestigation" i
      JOIN "Ticket" t ON t."id" = i."ticketId" AND t."tenantId" = i."tenantId" AND t."isDeleted" = false
      WHERE i."tenantId" = ${tenantId} AND i."reviewResult" IS NOT NULL
        AND i."reviewedAt" >= ${start} AND i."reviewedAt" <= ${end} AND ${scopeSql}
      GROUP BY 1
    `,
    prisma.$queryRaw<Array<{ status: string; n: number }>>`
      SELECT r."status"::text AS status, COUNT(*)::int AS n
      FROM "ResponseAction" r
      JOIN "Ticket" t ON t."id" = r."ticketId" AND t."tenantId" = r."tenantId" AND t."isDeleted" = false
      WHERE r."tenantId" = ${tenantId} AND r."createdAt" >= ${start} AND r."createdAt" <= ${end} AND ${scopeSql}
      GROUP BY 1
    `,
    // 一条云端改动只数一次：
    //  - 共用目标的挂靠行（sharedWithId 非空）不单独改云端；
    //  - 持有行「只释放本工单」时把持有权交给继承行（result.inheritedFrom），继承行带着原 executedAt，
    //    执行数不排除它就把同一次封禁算两次；但继承行之后被人提前撤掉仍算误封（那正是这次封禁被撤），
    //    它的执行已经由交出持有权的那条计过，分子分母仍是同一批云端改动；
    //  - 交出持有权的那条被置 ROLLED_BACK + result.releasedOnly，云端没撤，不是回滚。
    // 误封只数「有到期时间、却在到期前被人撤掉」的（B 级 TTL 动作）：
    //  - 到期回滚（rolledBackAt ≥ rollbackAt）是正常收尾；
    //  - 只数 rollbackKind='manual'（人撤的）：forced（熔断、到期 / 延期登记失败的兜底）是护栏动作，
    //    expiry 是到期任务 —— 共用封禁被延期过时 rollbackAt 已改成更晚的时刻，到期任务撤的那一刻可能早于它，
    //    按时间比较会误判成提前撤销；
    //  - 没有 TTL 的 A / C 级被人撤销单列为「人工撤销」，不进误封率 —— C 级本来就是人批的，
    //    撤销可能只是处置结束，混进来会把误封率抬高。
    // 旧数据没有 rollbackKind：按人工处理（COALESCE 成 manual），宁可多报不漏报
    prisma.$queryRaw<[{ executed: number; executed_ttl: number; early: number; manual_revoked: number }]>`
      SELECT COUNT(*) FILTER (WHERE r."executedAt" IS NOT NULL AND NOT ${inherited})::int AS executed,
             COUNT(*) FILTER (
               WHERE r."executedAt" IS NOT NULL AND r."rollbackAt" IS NOT NULL AND NOT ${inherited}
             )::int AS executed_ttl,
             COUNT(*) FILTER (
               WHERE r."status" = 'ROLLED_BACK' AND r."rolledBackAt" IS NOT NULL
                 AND r."rollbackAt" IS NOT NULL AND r."rolledBackAt" < r."rollbackAt"
                 AND COALESCE(r."result"->>'releasedOnly', '') <> 'true'
                 AND COALESCE(r."result"->>'rollbackKind', 'manual') = 'manual'
             )::int AS early,
             COUNT(*) FILTER (
               WHERE r."status" = 'ROLLED_BACK' AND r."rolledBackAt" IS NOT NULL
                 AND r."rollbackAt" IS NULL
                 AND COALESCE(r."result"->>'releasedOnly', '') <> 'true'
                 AND COALESCE(r."result"->>'rollbackKind', 'manual') = 'manual'
             )::int AS manual_revoked
      FROM "ResponseAction" r
      JOIN "Ticket" t ON t."id" = r."ticketId" AND t."tenantId" = r."tenantId" AND t."isDeleted" = false
      WHERE r."tenantId" = ${tenantId} AND r."sharedWithId" IS NULL
        AND r."createdAt" >= ${start} AND r."createdAt" <= ${end} AND ${scopeSql}
    `,
  ])

  const byClosureCode: Record<string, number> = {}
  let closed = 0
  let coded = 0
  for (const r of closureRows) {
    const n = Number(r.n)
    byClosureCode[r.code ?? 'UNSET'] = n
    closed += n
    if (r.code) coded += n
  }

  const toGroup = (r: { key: string | null; total: number; with_ticket: number; fp: number }): AlertGroup => ({
    key: r.key ?? '',
    total: Number(r.total),
    withTicket: Number(r.with_ticket),
    falsePositive: Number(r.fp),
  })

  const alertTotal = Number(alertTotals[0]?.total ?? 0)
  const withTicket = Number(alertTotals[0]?.with_ticket ?? 0)

  return {
    period: { start: start.toISOString(), end: end.toISOString() },
    tickets: {
      created: Number(created[0]?.n ?? 0),
      createdFromAlerts: Number(createdFromAlerts[0]?.n ?? 0),
      closed,
      mttaMinutes: roundOrNull(mtta[0]?.avg),
      mttaMedianMinutes: roundOrNull(mtta[0]?.median),
      mttaSamples: Number(mtta[0]?.n ?? 0),
      mttrMinutes: roundOrNull(mttr[0]?.avg),
      mttrMedianMinutes: roundOrNull(mttr[0]?.median),
      byClosureCode,
      // 分母只算有结案码的：旧数据没有码，算进去会把误报率稀释成假的低值
      falsePositiveRate: pct(byClosureCode.FALSE_POSITIVE ?? 0, coded),
    },
    alerts: {
      total: alertTotal,
      occurrences: Number(alertTotals[0]?.occurrences ?? 0),
      withTicket,
      ticketRate: pct(withTicket, alertTotal),
      bySource: bySource.map(toGroup),
      byRule: byRule.map(toGroup),
    },
    ai: { ...summarizeAiAgreement(aiRows), reviews: summarizeReviews(reviewRows) },
    actions: summarizeActions(actionRows, {
      executed: Number(actionExtra[0]?.executed ?? 0),
      executedWithTtl: Number(actionExtra[0]?.executed_ttl ?? 0),
      rolledBackEarly: Number(actionExtra[0]?.early ?? 0),
      manualRevoked: Number(actionExtra[0]?.manual_revoked ?? 0),
    }),
  }
}

/** CSV：Section,Metric,Value 三列，与 report-metrics 的月报 CSV 同一形状。文本格一律过 csvCell */
export function socMetricsToCsv(m: SocMetrics, generatedAt: string): string {
  const rows: Array<[string, string, unknown]> = [
    ['Report', 'Period Start', m.period.start],
    ['Report', 'Period End', m.period.end],
    ['Report', 'Generated At', generatedAt],
    ['Tickets', 'Created', m.tickets.created],
    ['Tickets', 'Created From Alerts', m.tickets.createdFromAlerts],
    ['Tickets', 'Closed', m.tickets.closed],
    ['Tickets', 'MTTA Avg (min)', m.tickets.mttaMinutes],
    ['Tickets', 'MTTA Median (min)', m.tickets.mttaMedianMinutes],
    ['Tickets', 'MTTR Avg (min)', m.tickets.mttrMinutes],
    ['Tickets', 'MTTR Median (min)', m.tickets.mttrMedianMinutes],
    ['Tickets', 'False Positive Rate (%)', m.tickets.falsePositiveRate],
    ...Object.entries(m.tickets.byClosureCode).map(([k, v]) => ['Closure Code', k, v] as [string, string, unknown]),
    ['Alerts', 'Total', m.alerts.total],
    ['Alerts', 'Occurrences', m.alerts.occurrences],
    ['Alerts', 'With Ticket', m.alerts.withTicket],
    ['Alerts', 'Ticket Rate (%)', m.alerts.ticketRate],
    ...m.alerts.bySource.flatMap((g) => groupRows('Alerts By Source', g)),
    ...m.alerts.byRule.flatMap((g) => groupRows('Alerts By Rule', g)),
    ['AI', 'Judged Investigations', m.ai.judged],
    ['AI', 'Agree', m.ai.agree],
    ['AI', 'Disagree', m.ai.disagree],
    ['AI', 'Undetermined', m.ai.undetermined],
    ['AI', 'Not Comparable', m.ai.notComparable],
    ['AI', 'Agreement Rate (%)', m.ai.agreementRate],
    ['AI Review', 'Total', m.ai.reviews.total],
    ['AI Review', 'Correct', m.ai.reviews.correct],
    ['AI Review', 'Partial', m.ai.reviews.partial],
    ['AI Review', 'Wrong', m.ai.reviews.wrong],
    ['AI Review', 'Correct Rate (%)', m.ai.reviews.correctRate],
    ['Actions', 'Total', m.actions.total],
    ['Actions', 'Shadow', m.actions.shadow],
    ['Actions', 'Rejected', m.actions.rejected],
    ['Actions', 'Expired', m.actions.expired],
    ['Actions', 'Executed', m.actions.executed],
    ['Actions', 'Rolled Back', m.actions.rolledBack],
    ['Actions', 'Executed With TTL', m.actions.executedWithTtl],
    ['Actions', 'Rolled Back Early', m.actions.rolledBackEarly],
    ['Actions', 'Manually Revoked (no TTL)', m.actions.manualRevoked],
    ['Actions', 'Misblock Rate (%)', m.actions.misblockRate],
  ]
  return ['Section,Metric,Value', ...rows.map((r) => r.map(csvCell).join(','))].join('\n')
}

function groupRows(section: string, g: AlertGroup): Array<[string, string, unknown]> {
  // 规则名来自 SIEM（外部可控），作为 Metric 列原样输出前必须过 csvCell —— 上面统一处理了
  return [
    [section, `${g.key} / total`, g.total],
    [section, `${g.key} / with ticket`, g.withTicket],
    [section, `${g.key} / false positive`, g.falsePositive],
  ]
}
