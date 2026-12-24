// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute, getRouteApi } from "@tanstack/react-router"
import {
  CalendarClockIcon,
  FileChartColumnIcon,
  LayoutDashboardIcon,
  ScrollTextIcon,
  ShieldCheckIcon,
} from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { ee, type EeReportsViewKey } from "@/ee-registry"
import {
  fetchReportsOverview,
  type ReportsOverviewData,
} from "@/features/reports/api"
import { fetchAuditLogs, type AuditListResult } from "@/features/reports/audit/api"
import { AUDIT_INITIAL_PARAMS, AuditPanel } from "@/features/reports/audit/audit-panel"
import { DEFAULT_SOC_RANGE, fetchSocMetrics, type SocMetrics } from "@/features/reports/soc-metrics/api"
import { SocMetricsPanel } from "@/features/reports/soc-metrics/soc-metrics-panel"
import { AgentScorecard } from "@/features/reports/components/agent-scorecard"
import { ReportsExportMenu } from "@/features/reports/components/export-menu"
import { OperationalMetrics } from "@/features/reports/components/operational-metrics"
import { ForbiddenError } from "@/features/errors"
import { PageHeader } from "@/features/shared/page-header"
import { ViewToggle } from "@/features/shared/view-toggle"
import { isManager } from "@/lib/roles"
import { LockMark } from "@/features/shared/edition-badge"

type ReportsView = "overview" | EeReportsViewKey | "audit" | "soc"
type ReportsSearchView = Exclude<ReportsView, "overview">

/** 付费视图（app/ee/）在社区版构建里不存在：URL 里带了也当没带，切换器里也不出现 */
function isEeView(v: unknown): v is EeReportsViewKey {
  return (v === "reports" || v === "schedules") && v in ee.reportsViews
}

// 角色取自 _app 的 loader 而不是 auth store：store 是客户端 effect 才填的，
// SSR 期间是空的，用它判断会让每个管理员先看到一次 403 再被纠正，还带一个水合错位。
const appRoute = getRouteApi("/_app")

export const Route = createFileRoute("/_app/reports")({
  /**
   * 四个视图进 URL：概览是默认值，对应「没有这个参数」，跟团队页 ?view=groups
   * 同一套规矩。旧页是 Tabs 报表 / 审计日志 / 定时订阅。
   */
  validateSearch: (search: Record<string, unknown>): { view?: ReportsSearchView } =>
    search.view === "audit" || search.view === "soc" || isEeView(search.view) ? { view: search.view } : {},
  loaderDeps: ({ search }) => ({ view: search.view }),
  /**
   * 只预取当前视图的数据。概览三份数据（月报指标、30 天趋势、人员负载）非管理员
   * 后端会 403，吞掉让页面走下面的 ForbiddenError；列表的 402 / 403 在各自
   * fetch 里吞成 forbidden，面板降级成说明，都不让 loader 把整页打崩。
   */
  loader: async ({ deps }) => {
    const eeView = isEeView(deps.view) ? ee.reportsViews[deps.view] : undefined
    const [overview, eeData, audit, soc] = await Promise.all([
      deps.view === undefined
        ? fetchReportsOverview().catch(() => undefined as ReportsOverviewData | undefined)
        : Promise.resolve<ReportsOverviewData | undefined>(undefined),
      eeView ? eeView.load() : Promise.resolve(undefined),
      deps.view === "audit"
        ? fetchAuditLogs(AUDIT_INITIAL_PARAMS)
        : Promise.resolve<AuditListResult | undefined>(undefined),
      // SOC 指标：失败吞成 undefined，面板自己显示加载失败，不让整页崩
      deps.view === "soc"
        ? fetchSocMetrics(DEFAULT_SOC_RANGE).catch(() => undefined as SocMetrics | undefined)
        : Promise.resolve<SocMetrics | undefined>(undefined),
    ])
    return { overview, eeData, audit, soc }
  },
  component: ReportsPage,
})

/**
 * Reports — the month, not the minute.
 *
 * The Dashboard answers "what is happening right now": open tickets, what is
 * breaching within the hour, today's escalations. This page answers "how did we
 * do, and who did it", which is why nothing here is a live count. The two pages
 * share no component and no surface.
 *
 * 指标卡读 /api/dashboard/reports/monthly，与月报 CSV、定时报告同一份口径；
 * 记分卡读 /api/users/workload，与团队页负载视图同一份数据。
 */
function ReportsPage() {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const { overview, eeData, audit, soc } = Route.useLoaderData()
  const { view } = Route.useSearch()
  // validateSearch 返回 {} 时，URL 里原有的 view 仍会透传下来：这里再判一次，
  // 社区版构建里 ?view=schedules 之类的旧链接一律回到概览，而不是落进审计日志分支
  const current: ReportsView = view === "audit" || view === "soc" || isEeView(view) ? view : "overview"
  const canManage = isManager(user?.role)

  // 渲染 403 而不是跳回首页：跳转会让人以为自己点错了链接，页面明说「你没有权限」
  // 才不用去问同事。真门禁在后端 requireRoles，这里只是不让人白跑一趟。
  if (!canManage) return <ForbiddenError />

  const eeItems = [
    // 两个付费视图都要 reports_scheduled：未授权照样能切过去（看到锁定页），带锁标
    { id: "reports", label: t("report.tabReports"), icon: FileChartColumnIcon, search: "reports", suffix: <LockMark feature="reports_scheduled" /> },
    { id: "schedules", label: t("report.schedules"), icon: CalendarClockIcon, search: "schedules", suffix: <LockMark feature="reports_scheduled" /> },
  ] as const

  // 切换器放在每张卡片头的右侧，跟团队页同一个位置；概览视图没有单独的卡头，
  // 放页头 action 位与导出菜单并排
  const toggle = (
    <ViewToggle
      ariaLabel={t("report.title")}
      value={current}
      items={[
        { id: "overview", label: t("report.overview"), icon: LayoutDashboardIcon, search: undefined },
        ...eeItems.filter((item) => item.id in ee.reportsViews),
        { id: "soc", label: t("socMetrics.tab"), icon: ShieldCheckIcon, search: "soc" },
        { id: "audit", label: t("audit.title"), icon: ScrollTextIcon, search: "audit" },
      ]}
    />
  )

  const EeView = isEeView(current) ? ee.reportsViews[current]?.Component : undefined

  return (
    <div className="@container mx-auto flex w-full max-w-[71rem] flex-col gap-5">
      <PageHeader
        page={t("report.title")}
        action={
          current === "overview" ? (
            <div className="flex flex-wrap items-center gap-2">
              {toggle}
              <ReportsExportMenu />
            </div>
          ) : (
            <ReportsExportMenu />
          )
        }
      />
      {current === "overview" ? (
        <>
          <section aria-label={t("reports.monthly")}>
            <OperationalMetrics
              initialMetrics={overview?.monthly}
              initialTrends={overview?.trends}
            />
          </section>
          <section aria-label={t("report.scorecardTitle")}>
            <AgentScorecard initialWorkload={overview?.workload} />
          </section>
        </>
      ) : current === "soc" ? (
        <section aria-label={t("socMetrics.title")}>
          <SocMetricsPanel initialData={soc} viewToggle={toggle} />
        </section>
      ) : EeView ? (
        <EeView data={eeData} canManage={canManage} viewToggle={toggle} />
      ) : (
        <section aria-label={t("audit.title")}>
          <AuditPanel
            canManage={canManage}
            canEditRetention={user?.role === "OPS_ADMIN"}
            initialData={audit}
            viewToggle={toggle}
          />
        </section>
      )}
    </div>
  )
}
