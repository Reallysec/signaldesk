// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Source: https://reui.io/r/base-nova/solution-ai-ops-1.json - file `components/ticket-metric-cards.tsx`
// Edits:
//   1. Adapted from the block's registry JSON by hand, not through the CLI, so
//      the block's chart, data-grid, filters and timeline dependencies stay out
//      for a component that uses none of them.
//   2. `@4xl:grid-cols-3` became `@4xl:grid-cols-4` on the developer's
//      direction: four tiles, not three. This is a className edit to a ported
//      ReUI block and the only one.
//   3. Time range (2026-11): a muted scope word beside each title (Current, or
//      the selected range) and an optional badge beside the comparison value,
//      so a stock figure never carries a flow badge. Markup otherwise as shipped.
//   The Frame already ships `dense`; nothing was added for that.
import { Badge } from "@/components/reui/badge"
import {
  Frame,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"

import { Separator } from "@/components/ui/separator"

import { useLanguage } from "@/context/language-provider"

import {
  useDashboardStats,
  useDashboardTrends,
  type DashboardStats,
  type DashboardTrends,
} from "../api"
import { dashboardMetrics } from "../metrics"

export function TicketMetricCards({
  days,
  initialStats,
  initialTrends,
}: {
  /** 流量数字的时间范围（天）；存量不受它影响 */
  days: number
  initialStats?: DashboardStats
  initialTrends?: DashboardTrends
}) {
  const { t } = useLanguage()
  const { data: stats } = useDashboardStats(initialStats)
  const { data: trends } = useDashboardTrends(days, initialTrends)
  const ticketMetrics = dashboardMetrics(stats, trends, t)
  return (
    <div className="grid auto-rows-fr items-stretch gap-6 @4xl:grid-cols-4">
      {ticketMetrics.map((metric) => (
        <Frame key={metric.title} dense className="h-full min-w-0">
          {/* template standard: a card header wraps rather than crushes — `flex-wrap`
              is what @reui/solution-agents-8 ships on its own header, and what the
              Reports scorecard already carries. Without it the title column is the
              only flexible child, so it floors at min-content: measured at 330px this
              header put its description on 3 lines beside the legend. The block ships
                `pb-2` because the header is not the bottom of its own band: under
                it sit a 1px border and the panel's own 6px before the first control,
                which the top has no counterpart for. Measured on Contacts at both 330
                and 1280px, the primitive's symmetric 6px/6px renders as 8.5px above the
                title ink against 13px below; 2px brings that to 8.5 / 9. Not a wrap
                issue — it is the same at every width, wrapped or not. */}
          <FrameHeader className="flex-row flex-wrap items-center justify-between gap-3 pb-[calc(var(--frame-panel-header-py)+2px)]">
            {/* Design decision: a step darker than the block's
                `text-muted-foreground`. Not all the way to `text-foreground` —
                that is what the three full-size card titles on this same page
                use, and these four KPI labels should still read as secondary
                to them. Measured: oklch(0.556) → oklab(0.145 / 0.7). */}
            <FrameTitle className="text-sm font-medium text-foreground/70">
              {metric.title}
              {/* 口径小字：「当前」= 此刻的存量，不随时间范围变；其余写出范围本身 */}
              {metric.scope ? (
                <span className="ms-1.5 text-xs font-normal text-muted-foreground">
                  {metric.scope}
                </span>
              ) : null}
            </FrameTitle>
            <div className="[&_svg]:size-4 [&_svg]:text-muted-foreground">
              {metric.icon}
            </div>
          </FrameHeader>
          <FramePanel className="flex flex-1 flex-col gap-2.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-2xl font-medium tracking-tight text-foreground">
                {metric.valueBold}
                <span className="font-medium text-muted-foreground/40">
                  {metric.valueFaint}
                </span>
              </span>
              {/* 没有可比的上一周期时不放徽章：一个写着 0% 的徽章跟
                  「没有数据」不是一回事，而读的人分不出来 */}
              {metric.badge ? (
                <Badge variant={metric.variant} title={metric.badgeTitle}>
                  {metric.badgeIcon != null && metric.badgeIcon}
                  <span>{metric.badge}</span>
                </Badge>
              ) : null}
            </div>
            <Separator />
            <div className="space-y-1">
              <div className="text-xs text-muted-foreground">
                {metric.description}
              </div>
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
                <span>
                  {metric.comparisonLabel}:{" "}
                  <span className="font-medium text-foreground">
                    {metric.comparisonValue}
                  </span>
                </span>
                {metric.comparisonBadge ? (
                  <Badge
                    variant={metric.comparisonBadge.variant}
                    title={metric.comparisonBadge.title}
                  >
                    {metric.comparisonBadge.badgeIcon}
                    <span>{metric.comparisonBadge.badge}</span>
                  </Badge>
                ) : null}
              </div>
            </div>
          </FramePanel>
        </Frame>
      ))}
    </div>
  )
}
