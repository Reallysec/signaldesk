// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `chart-15`.
 * Source: https://reui.io/r/base-nova/chart-15.json (components/chart.tsx)
 * Preview: https://reui.io/preview/base/chart-15
 *
 * Structure verbatim: `Frame` → `FramePanel className="space-y-5"` → the
 * coloured icon + title row, then the `flex items-end justify-between` pairing
 * of the period/value column with a `h-16 w-full max-w-40` `ResponsiveContainer`.
 * The `AreaChart`, its `linearGradient` stops at 0.3 and 0.05, the dashed
 * `Tooltip` cursor, `type="monotone"`, `strokeWidth={2}`, `dot={false}` and the
 * white-ringed `activeDot` are all the block's.
 *
 * Mechanical
 *   1. `"use client"` stripped — `components.json` has `rsc: false`.
 *   2. `IconPlaceholder` resolved to its `lucide` prop.
 *   3. `gap-4` → `gap-5`, `variant="ghost"` → `dense`, `max-w-6xl` dropped:
 *      template standards, same as every other card on this page.
 *
 * 数据（本轮改动）
 *   4. 三张卡读 GET /api/dashboard/reports/monthly：解决率 =
 *      (totalResolved + totalClosed) / totalCreated，平均处理时长 =
 *      avgResolutionMinutes，CSAT = csat.avgScore。没有工单 / 没有回收的评价时
 *      显示「暂无数据」，不编数字。模板的「vs 上月」那行后端没有对比值，去掉。
 *   5. 走势：GET /api/dashboard/trends 的 tickets 逐日新建 / 解决两条画在解决率卡
 *      （两条 Area，同一张图）；resolution / csat 两条序列（services/report-metrics.ts 的
 *      computeDailySeries）画在处理时长卡与 CSAT 卡。没数的日子留 null 断开，不补 0，
 *      否则「当天没结案」会被画成「处理时长为零」。
 */

import { Area, AreaChart, ResponsiveContainer, Tooltip, YAxis } from "recharts"

import { Frame, FramePanel } from "@/components/reui/frame"
import { useLanguage } from "@/context/language-provider"
import {
  fillDays,
  type DashboardTrends,
} from "@/features/dashboard/api"
import { formatDate, formatShortDate, useDateLocale } from "@/features/shared/date-time"

import {
  TREND_DAYS,
  useReportMetrics,
  useReportTrends,
  type ReportMetrics,
} from "../api"
import { formatAvgMinutes } from "./data"
import { CircleCheckBigIcon, SmileIcon, TimerIcon } from "lucide-react"
import type { ReactNode } from "react"

// ── Types ──

/** 一张卡一条主序列（value），解决率卡另带一条虚线的新建数（secondary）；tip 是悬停文案 */
interface TrendPoint {
  label: string
  value: number | null
  secondary?: number
  tip: string
}

interface OperationalMetric {
  id: string
  title: string
  period: string
  value: string
  data: TrendPoint[]
  /** 画第二条虚线序列（解决率卡的新建数） */
  withSecondary?: boolean
  color: string
  gradientId: string
  icon: ReactNode
}

const CREATED_COLOR = "var(--color-slate-400)"

// ── Operational Metrics ──

export function OperationalMetrics({
  initialMetrics,
  initialTrends,
}: {
  initialMetrics?: ReportMetrics
  initialTrends?: DashboardTrends
}) {
  const { t, language } = useLanguage()
  const dateLocale = useDateLocale()
  const { data: metrics } = useReportMetrics("monthly", initialMetrics)
  const { data: trends } = useReportTrends(initialTrends)

  const noData = t("common.noData")
  const tickets = metrics?.tickets
  const csat = metrics?.csat
  const period = metrics
    ? `${formatDate(metrics.period.start, dateLocale)} – ${formatDate(metrics.period.end, dateLocale)}`
    : ""

  // 日期键按后端回的「今天」补零：服务器按运行时 DEFAULT_TIMEZONE 切日，而前端的
  // DISPLAY_TIMEZONE 是构建期变量，海外部署两者不同时会多出一个空的「明天」
  const today = trends?.period?.today
  // YYYY-MM-DD 配正午 UTC 再格式化，西半球显示时区下标签不会退到前一天
  const dayLabel = (date: string) => formatShortDate(`${date}T12:00:00Z`, language)

  const trendData: TrendPoint[] = fillDays(trends?.tickets ?? [], TREND_DAYS, {
    created: 0,
    resolved: 0,
  }, today).map((point) => ({
    label: dayLabel(point.date),
    value: point.resolved,
    secondary: point.created,
    tip: `${t("dashboard.resolved")} ${point.resolved} · ${t("dashboard.created")} ${point.created}`,
  }))

  // 处理时长 / CSAT：没结案 / 没回收的日子 value 为 null，图上断开而不是画成 0
  const handleTimeData: TrendPoint[] = fillDays(trends?.resolution ?? [], TREND_DAYS, {
    resolved: 0,
    avgMinutes: 0,
  }, today).map((point) => ({
    label: dayLabel(point.date),
    value: point.resolved > 0 ? point.avgMinutes : null,
    tip:
      point.resolved > 0
        ? `${formatAvgMinutes(point.avgMinutes, t)} · ${t("dashboard.resolved")} ${point.resolved}`
        : noData,
  }))
  const csatData: TrendPoint[] = fillDays(trends?.csat ?? [], TREND_DAYS, {
    responded: 0,
    avgScore: 0,
  }, today).map((point) => ({
    label: dayLabel(point.date),
    value: point.responded > 0 ? point.avgScore : null,
    tip: point.responded > 0 ? `${point.avgScore.toFixed(1)} / 5 · ${point.responded}` : noData,
  }))
  // 后端没给序列（旧版本）或整段都没数时图位留空并写明，不用别的序列充数
  const hasPoints = (series: TrendPoint[]) => series.some((point) => point.value !== null)

  const cards: OperationalMetric[] = [
    {
      id: "resolution-rate",
      title: t("dashboard.resolveRate"),
      period,
      value:
        tickets && tickets.totalCreated > 0
          ? `${(((tickets.totalResolved + tickets.totalClosed) / tickets.totalCreated) * 100).toFixed(1)}%`
          : noData,
      data: trendData,
      withSecondary: true,
      color: "var(--color-emerald-500)",
      gradientId: "resolutionGradient",
      icon: <CircleCheckBigIcon aria-hidden="true" />,
    },
    {
      id: "handle-time",
      title: t("report.avgHandleTime"),
      period,
      value:
        tickets && tickets.totalResolved + tickets.totalClosed > 0
          ? formatAvgMinutes(tickets.avgResolutionMinutes, t)
          : noData,
      data: hasPoints(handleTimeData) ? handleTimeData : [],
      color: "var(--color-blue-500)",
      gradientId: "handleTimeGradient",
      icon: <TimerIcon aria-hidden="true" />,
    },
    {
      id: "csat",
      title: "CSAT",
      period,
      value:
        csat && csat.responded > 0
          ? `${csat.avgScore.toFixed(1)} / 5`
          : noData,
      data: hasPoints(csatData) ? csatData : [],
      color: "var(--color-amber-500)",
      gradientId: "csatGradient",
      icon: <SmileIcon aria-hidden="true" />,
    },
  ]

  return (
    <div className="@container w-full">
      <div className="grid grid-cols-1 gap-5 @3xl:grid-cols-3">
        {cards.map((card) => (
          <Frame key={card.id} dense>
            <FramePanel className="space-y-5">
              {/* Header */}
              <div className="flex items-center gap-2">
                <span style={{ color: card.color }} className="[&_svg]:size-5">
                  {card.icon}
                </span>
                <span className="text-sm font-semibold">{card.title}</span>
              </div>

              {/* Chart */}
              <div className="flex items-end justify-between gap-2.5">
                {/* Value */}
                <div className="flex flex-col gap-px pb-2">
                  <div className="text-xs whitespace-nowrap text-muted-foreground">
                    {card.period}
                  </div>
                  <div className="text-xl font-semibold tracking-tight text-foreground">
                    {card.value}
                  </div>
                </div>

                <div className="relative h-16 w-full max-w-40">
                  {card.data.length === 0 ? (
                    <div className="flex h-full items-center justify-end text-xs text-muted-foreground">
                      {t("report.noDailySeries")}
                    </div>
                  ) : (
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart
                        data={card.data}
                        margin={{ top: 5, right: 5, left: 5, bottom: 5 }}
                      >
                        <defs>
                          <linearGradient
                            id={card.gradientId}
                            x1="0"
                            y1="0"
                            x2="0"
                            y2="1"
                          >
                            <stop
                              offset="0%"
                              stopColor={card.color}
                              stopOpacity={0.3}
                            />
                            <stop
                              offset="100%"
                              stopColor={card.color}
                              stopOpacity={0.05}
                            />
                          </linearGradient>
                        </defs>

                        {/* Recharts 默认 Y 轴从 0 起，逐日计数量级小，贴合数据域才看得出起伏；
                            `hide` 保持 block 原样不画轴 */}
                        <YAxis hide domain={["dataMin", "dataMax"]} />

                        <Tooltip
                          cursor={{
                            stroke: card.color,
                            strokeWidth: 1,
                            strokeDasharray: "2 2",
                          }}
                          content={({ active, payload }) => {
                            if (active && payload && payload.length) {
                              const point = payload[0].payload as TrendPoint
                              return (
                                <div className="pointer-events-none rounded-md border border-border bg-popover p-2 shadow-lg backdrop-blur-sm">
                                  <p className="text-xs text-muted-foreground">
                                    {point.label}
                                  </p>
                                  <p className="text-sm font-semibold text-popover-foreground">
                                    {point.tip}
                                  </p>
                                </div>
                              )
                            }
                            return null
                          }}
                        />

                        {card.withSecondary ? (
                          <Area
                            type="monotone"
                            dataKey="secondary"
                            stroke={CREATED_COLOR}
                            fill="none"
                            strokeWidth={1}
                            strokeDasharray="3 3"
                            dot={false}
                            activeDot={false}
                          />
                        ) : null}
                        <Area
                          type="monotone"
                          dataKey="value"
                          connectNulls
                          stroke={card.color}
                          fill={`url(#${card.gradientId})`}
                          strokeWidth={2}
                          dot={false}
                          activeDot={{
                            r: 4,
                            fill: card.color,
                            stroke: "white",
                            strokeWidth: 2,
                          }}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  )}
                </div>
              </div>
            </FramePanel>
          </Frame>
        ))}
      </div>
    </div>
  )
}
