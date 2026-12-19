// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { PageHeader } from "@/features/shared/page-header"
import { DataFreshness } from "@/features/shared/data-freshness"
import { MetricTrendChart } from "@/features/dashboard/components/metric-trend-chart"
import { QueueLoadCard } from "@/features/dashboard/components/queue-load-card"
import { TicketTable } from "@/features/tickets/components/ticket-table"
import { TicketMetricCards } from "@/features/dashboard/components/ticket-metric-cards"
import {
  DASHBOARD_RANGES,
  DEFAULT_DASHBOARD_RANGE,
  RANGE_DAYS,
  fetchDashboardStats,
  fetchDashboardTrends,
  parseDashboardRange,
  type DashboardRange,
} from "@/features/dashboard/api"
import { rangeLabel } from "@/features/dashboard/metrics"
import { HelpTip } from "@/features/shared/help-tip"
import { ViewToggle } from "@/features/shared/view-toggle"
import {
  ESCALATION_QUEUE_PARAMS,
  fetchTicketList,
} from "@/features/tickets/api"
import { fetchOnCallNow } from "@/features/oncall/api"
import { OnCallNowPanel } from "@/features/oncall/components/oncall-now-panel"

export const Route = createFileRoute("/_app/")({
  /**
   * 时间范围进 URL（?range=today|7d|90d），默认 30 天对应「没有这个参数」，
   * 跟报表页 ?view= 同一套规矩：可分享、可刷新、可后退。
   */
  validateSearch: (
    search: Record<string, unknown>
  ): { range?: Exclude<DashboardRange, typeof DEFAULT_DASHBOARD_RANGE> } => {
    const range = parseDashboardRange(search.range)
    return range === DEFAULT_DASHBOARD_RANGE ? {} : { range }
  },
  /**
   * 两个请求并发取，SSR 那一趟就把首屏数据带出去。仪表盘是登录后的落地页，
   * 让它先渲染一屏零和空图再跳成真实数字，是全站第一印象里最差的那个。
   *
   * 整页明确不接顶栏作用域（?scope=）：/dashboard/stats 与 /trends 都不收分类参数，
   * 所以 loaderDeps 只放时间范围、不放 scope，升级队列那张表也传 followScope={false}，
   * 免得带 ?scope= 打开时数字是全量、表格是单个分类，还因为作用域不一致丢掉预取。
   * 范围要进 loaderDeps：不然切范围时 loader 不重跑，SSR 预取的永远是 30 天那份。
   */
  loaderDeps: ({ search }) => ({ range: parseDashboardRange(search.range) }),
  loader: async ({ deps }) => {
    const [stats, trends, escalations, oncall] = await Promise.all([
      fetchDashboardStats(),
      fetchDashboardTrends(RANGE_DAYS[deps.range]),
      fetchTicketList(ESCALATION_QUEUE_PARAMS),
      // 当前值班是附加信息：取不到（没配值班表、无权限）不该拖垮仪表盘首屏
      fetchOnCallNow().catch(() => undefined),
    ])
    return { stats, trends, escalations, oncall }
  },
  component: DashboardPage,
})

/**
 * The Dashboard, which is `/`.
 *
 * The wrapper carries `@container`, which is what the ported blocks' `@4xl:`
 * and `@5xl:` variants resolve against. Without it every grid stays at one
 * column however wide the viewport is, because a container query with no
 * container never matches. Both blocks ship this wrapper on their own page, so
 * it is restored here rather than invented.
 */
function DashboardPage() {
  const { t } = useLanguage()
  const { stats, trends, escalations, oncall } = Route.useLoaderData()
  // validateSearch 收窄过，但 URL 里原样留着的值仍会透传下来，这里再判一次
  const range = parseDashboardRange(Route.useSearch().range)
  const days = RANGE_DAYS[range]
  // 没配任何值班表的租户不出这张卡：空卡只会占掉首屏一行
  const hasOnCall = (oncall?.schedules ?? []).some((s) => s.isActive)

  return (
    <div className="@container mx-auto flex w-full max-w-[71rem] flex-col gap-5">
      {/* No page crumb: this route IS Home. */}
      <PageHeader
        action={
          // 范围切换与「更新于」同一行，窄屏放不下时折行，不挤压
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex items-center gap-1">
              <ViewToggle
                param="range"
                ariaLabel={t("dashboard.range")}
                value={range}
                items={DASHBOARD_RANGES.map((id) => ({
                  id,
                  label: rangeLabel(RANGE_DAYS[id], t),
                  search: id === DEFAULT_DASHBOARD_RANGE ? undefined : id,
                }))}
              />
              <HelpTip label={t("dashboard.range")} text={t("dashboard.rangeHint")} />
            </div>
            <DataFreshness initialStats={stats} />
          </div>
        }
      />
      <section aria-label={t("dashboard.keyFigures")}>
        <TicketMetricCards days={days} initialStats={stats} initialTrends={trends} />
      </section>
      {hasOnCall ? (
        <section aria-label={t("oncall.now.title")}>
          <OnCallNowPanel initialNow={oncall} compact />
        </section>
      ) : null}
      <section
        aria-label={t("dashboard.loadAndTrend")}
        className="grid auto-rows-fr items-stretch gap-5 @4xl:grid-cols-2"
      >
        <div className="min-w-0">
          <QueueLoadCard initialStats={stats} />
        </div>
        <div className="min-w-0">
          <MetricTrendChart days={days} initialStats={stats} initialTrends={trends} />
        </div>
      </section>
      {/* 模板这一层只有一块表，就是升级队列，这里保持一致。
          用的是工单页那张 DataGrid，只把「未结案且 SLA 违约」锁成固定条件，
          排序、筛选、行选中、批量操作、列设置、分页全都还在。
          曾经在它下面另加过一块「最近工单」，那是模板没有的第二块表，
          按时间倒序回答的问题跟这块重复，删掉。 */}
      <section aria-label={t("dashboard.escalationQueue")}>
        <TicketTable
          baseParams={ESCALATION_QUEUE_PARAMS}
          followScope={false}
          initialTickets={escalations}
          title={t("dashboard.escalationQueue")}
          description={t(
            "dashboard.escalationQueueDesc",
            String(escalations.total)
          )}
          pageSize={10}
        />
      </section>
    </div>
  )
}
