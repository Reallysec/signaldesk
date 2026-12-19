// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Source: https://reui.io/r/base-nova/solution-analytics-8.json - file `components/metric-trend-chart.tsx`
// Edits:
//   1. Adapted from the block's registry JSON by hand, not through the CLI, so
//      the block's timeline, dropdown, select and progress dependencies stay
//      out for a component that uses none of them.
//   2. IconPlaceholder replaced by the plain lucide icon its own prop names.
//   3. `"use client"` stripped. components.json sets `rsc: false`, so the
//      directive is meaningless in this template.
//   4. `dense` added on the developer's direction, so this card's frame padding
//      matches its neighbours in the same row. Without it the frame keeps a 3px
//      tray inset the dense cards do not have, and the headers sit 3px apart.
//   5. The two strings the block hardcodes outside its data file, the frame
//      title and the tooltip legend, retitled to First Contact Resolution so
//      they agree with the reseeded series. Domain text only.
//   6. YAxis `width` is 39, twice measured. The block ships 36, at which the
//      three character tick labels (80%, 70%) clip on their left edge inside
//      this card, which is narrower than the full width page the block ships
//      on; it was raised to 48, and at 48 the labels sat 9px right of the
//      card's title, subtitle and footer, which all share one left edge. 39
//      clears the clip and puts the labels on that same edge. Layout, not
//      restyle. See the note at the prop.
//   Nothing else is changed: same chart, same classNames, same footer. The figures are still the block's own and await direction.
import { BellIcon } from "lucide-react"

import { Badge } from "@/components/reui/badge"
import { HelpTip } from "@/features/shared/help-tip"
import {
  Frame,
  FrameFooter,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  XAxis,
  YAxis,
} from "recharts"

import { ChartContainer, ChartTooltip } from "@/components/ui/chart"

import { useLanguage } from "@/context/language-provider"
import { formatShortDate } from "@/features/shared/date-time"

import {
  fillDays,
  fillHours,
  useDashboardStats,
  useDashboardTrends,
  type DashboardStats,
  type DashboardTrends,
} from "../api"
import { rangeLabel } from "../metrics"
import { alertRuleStatusVariant, chartConfig } from "./data"

/** 超过这个点数就不画逐点圆点：90 天的 90 个圆点挤成一条粗线，反而看不清走势 */
const MAX_DOTTED_POINTS = 31

// Trend tooltip: the compact popover card grammar from the chart donors,
// showing the week and the resolution rate for the hovered point.
function TrendTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean
  payload?: { value: number | null; name?: string; color?: string }[]
  label?: string
}) {
  // 「今天」图里还没到的小时值是 null：悬停那里不弹一张空卡
  if (active && payload && payload.some((entry) => entry.value != null)) {
    return (
      <div className="min-w-[160px] rounded-lg border bg-popover p-3 shadow-sm">
        <div className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {label}
        </div>
        <div className="flex flex-col gap-1.5">
          {payload.map((entry) => (
            <div
              key={entry.name}
              className="flex items-center justify-between gap-3 text-xs"
            >
              <span className="flex items-center gap-1.5">
                <span
                  className="size-2.5 rounded-full"
                  style={{ backgroundColor: entry.color }}
                />
                <span className="text-muted-foreground">{entry.name}</span>
              </span>
              <span className="font-semibold text-popover-foreground tabular-nums">
                {entry.value}
              </span>
            </div>
          ))}
        </div>
      </div>
    )
  }
  return null
}

// Signature surface: the metric trend built from the ui/chart composition
// (ChartContainer + ComposedChart) using application/chart/chart-20 grammar
// (area gradient, metric line with dots, a dashed target ReferenceLine), wrapped
// in a Frame to keep the page's container family. The attached alert rule sits
// in the FrameFooter as the metric's guard rail.
export function MetricTrendChart({
  days,
  initialStats,
  initialTrends,
}: {
  /** 时间范围（天）。1 = 今天，按小时画 */
  days: number
  initialStats?: DashboardStats
  initialTrends?: DashboardTrends
}) {
  const { t, language } = useLanguage()
  const { data: stats } = useDashboardStats(initialStats)
  const { data: trends } = useDashboardTrends(days, initialTrends)
  const period = trends?.period

  /**
   * 「今天」只有一个日桶，画出来是孤零零一个点，所以按本地小时画 00:00..23:00，
   * 还没到的小时留空（不是零），线画到当前小时为止。
   * 其余范围逐日画，横轴取月日两段；7 天每天一个标签，30 / 90 天由 recharts
   * 按 minTickGap 自己抽稀，数据点仍是逐日的。
   */
  const hourly = days === 1 && trends?.hourly && period
  const data = hourly
    ? fillHours(trends.hourly!.tickets, period.today, period.hour).map((point) => ({
        week: `${String(point.hour).padStart(2, "0")}:00`,
        created: point.created,
        resolved: point.resolved,
      }))
    : fillDays(
        trends?.tickets ?? [],
        days,
        { created: 0, resolved: 0 },
        period?.today
      ).map((point) => ({
        // 日期键配正午 UTC 再格式化：直接给 YYYY-MM-DD 会被当成 UTC 零点，
        // 显示时区在西半球时标签会退到前一天
        week: formatShortDate(`${point.date}T12:00:00Z`, language),
        created: point.created as number | null,
        resolved: point.resolved as number | null,
      }))
  const dotted = data.length <= MAX_DOTTED_POINTS
  // 范围名取自数据里的 period.days（同 KPI 卡），标签与图上的数出自同一份响应
  const label = rangeLabel(period?.days ?? days, t)
  const description = hourly
    ? t("dashboard.ticketTrendDescToday")
    : t("dashboard.ticketTrendDesc", label)

  return (
    <Frame dense className="h-full">
      {/* Matched to the Escalation Queue card, the reference on this page:
          measured, its description is 12px against the 14px these shipped and
          its title/description gap is 2px against 4px. `items-center` so the
          legend sits against the middle of the two-line block rather than its
          top. */}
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
        <div className="flex flex-col gap-0.5">
          <FrameTitle className="flex items-center gap-2 text-balance">
            {t("dashboard.ticketTrend")}
            <span className="text-xs font-normal text-muted-foreground">
              {label}
            </span>
            <HelpTip label={t("dashboard.ticketTrend")} text={description} />
          </FrameTitle>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <span className="flex items-center gap-1.5">
            <span
              className="size-2 rounded-full"
              style={{ backgroundColor: chartConfig.rate.color }}
              aria-hidden="true"
            />
            <span className="text-xs text-muted-foreground">
              {t("dashboard.created")}
            </span>
          </span>
          <span className="flex items-center gap-1.5">
            <span
              className="size-2 rounded-full"
              style={{ backgroundColor: chartConfig.resolved.color }}
              aria-hidden="true"
            />
            <span className="text-xs text-muted-foreground">
              {t("dashboard.resolved")}
            </span>
          </span>
        </div>
      </FrameHeader>

      <FramePanel className="flex grow flex-col">
        <div className="mt-auto">
          <ChartContainer config={chartConfig} className="h-[300px] w-full">
            <ComposedChart
              accessibilityLayer
              data={data}
              margin={{ top: 10, right: 12, left: 0, bottom: 5 }}
            >
              <defs>
                <linearGradient id="rateGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop
                    offset="0%"
                    stopColor={chartConfig.rate.color}
                    stopOpacity={0.18}
                  />
                  <stop
                    offset="100%"
                    stopColor={chartConfig.rate.color}
                    stopOpacity={0}
                  />
                </linearGradient>
              </defs>
              <CartesianGrid
                vertical={false}
                strokeDasharray="4 4"
                stroke="var(--border)"
              />
              <XAxis
                dataKey="week"
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11 }}
                tickMargin={12}
                minTickGap={12}
              />
              {/* 计数轴，不再是模板那条写死 [40,80] 的百分比轴：每天的
                  工单量没有上限也没有下限，钉死区间会把一根平线画成锯齿，
                  或者把高峰截掉 */}
              <YAxis
                allowDecimals={false}
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11 }}
                tickMargin={8}
                width={39}
              />
              <ChartTooltip content={<TrendTooltip />} />
              <Area
                type="monotone"
                dataKey="created"
                name={t("dashboard.created")}
                fill="url(#rateGradient)"
                stroke="transparent"
              />
              <Line
                type="monotone"
                dataKey="created"
                name={t("dashboard.created")}
                stroke={chartConfig.rate.color}
                strokeWidth={2}
                dot={
                  dotted
                    ? {
                        r: 3,
                        fill: "var(--background)",
                        stroke: chartConfig.rate.color,
                        strokeWidth: 2,
                      }
                    : false
                }
                activeDot={{
                  r: 5,
                  fill: chartConfig.rate.color,
                  stroke: "var(--background)",
                  strokeWidth: 2,
                }}
              />
              {/* 已解决画成虚线：两条实线在数值接近时几乎重合，读的人分不出
                  哪条是哪条，而这两条的差值恰恰是这张图要说的事 */}
              <Line
                type="monotone"
                dataKey="resolved"
                name={t("dashboard.resolved")}
                stroke={chartConfig.resolved.color}
                strokeWidth={2}
                strokeDasharray="4 4"
                dot={false}
                activeDot={{
                  r: 5,
                  fill: chartConfig.resolved.color,
                  stroke: "var(--background)",
                  strokeWidth: 2,
                }}
              />
            </ComposedChart>
          </ChartContainer>
        </div>
      </FramePanel>

      {/* Guard rail: the alert rule attached to this metric */}
      <FrameFooter className="flex-row flex-wrap items-center gap-x-2.5 gap-y-1.5">
        {/* `size-4`, not `size-5`. Measured 2026-08-21: the card's title,
            subtitle and the chart's "80%" tick all start at the same x, and
            this wrapper's box did too — but it was a 20px box centring a 16px
            icon, so the icon itself painted 2px further in and the footer read
            as indented. Sized to its own icon, the glyph starts on the same
            edge as everything above it. The row is `items-center`, so the
            wrapper was never carrying the vertical alignment. */}
        <span className="grid size-4 shrink-0 place-items-center text-warning [&_svg]:size-4">
          <BellIcon aria-hidden="true" />
        </span>
        <span className="text-sm font-medium text-foreground">
          {t("dashboard.slaGuard")}
        </span>
        {/* 模板这里是一条演示告警规则的 Armed / Firing / Muted。换成真实的
            SLA 违约数：有违约就是红的，没有就是绿的，这是这张图真正的护栏 */}
        <Badge
          variant={
            alertRuleStatusVariant[
              (stats?.tickets.breached ?? 0) > 0 ? "Firing" : "Armed"
            ]
          }
        >
          {String(stats?.tickets.breached ?? 0)}
        </Badge>
        <span className="inline-flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
          <span>{t("dashboard.slaGuardHint")}</span>
        </span>
      </FrameFooter>
    </Frame>
  )
}
