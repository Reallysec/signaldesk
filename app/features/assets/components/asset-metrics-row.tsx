// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `solution-inventory-2` (components/inventory-metrics-row.tsx).
 * Preview: https://reui.io/preview/base/solution-inventory-2
 *
 * 改了什么：
 *   1. 卡片内部换成仓库通行的 KPI 卡写法（features/dashboard/components/
 *      ticket-metric-cards.tsx：FrameHeader 标题 + 图标，FramePanel 大数字 +
 *      徽章，Separator，两行说明），block 自带的 sparkline 与 delta 徽章去掉，
 *      同 AI 页的改法。
 *   2. 四张卡的数据来自 GET /api/assets 带回的 summary（后端数整本台账，列表
 *      已是服务端分页，当前页算不出来）：资产总数 / 关键资产 / 有在办工单的
 *      资产 / 最后同步时间。
 *   3. 容器网格 `@lg:grid-cols-2 @4xl:grid-cols-4` 保留 block 的。
 */
import { ClockIcon, ServerIcon, ShieldAlertIcon, TicketIcon } from "lucide-react"

import { Badge } from "@/components/reui/badge"
import { Frame, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
import { Separator } from "@/components/ui/separator"
import { useLanguage } from "@/context/language-provider"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"

import type { AssetSummary } from "../api"

function pct(part: number, total: number) {
  return total === 0 ? "0%" : `${Math.round((part / total) * 100)}%`
}

export function AssetMetricsRow({ summary }: { summary: AssetSummary }) {
  const { t } = useLanguage()
  const dateLocale = useDateLocale()

  const { total, withTickets, openTickets, syncedCount, lastSync } = summary
  const active = summary.byStatus.ACTIVE ?? 0
  const critical = summary.byCriticality.CRITICAL ?? 0
  const high = summary.byCriticality.HIGH ?? 0

  const metrics = [
    {
      title: t("asset.kpiTotal"),
      icon: <ServerIcon aria-hidden="true" />,
      value: String(total),
      badge: null,
      description: t("asset.kpiTotalDesc"),
      comparisonLabel: t("asset.statusActive"),
      comparisonValue: String(active),
    },
    {
      title: t("asset.kpiCritical"),
      icon: <ShieldAlertIcon aria-hidden="true" />,
      value: String(critical),
      badge: pct(critical, total),
      description: t("asset.kpiCriticalDesc"),
      comparisonLabel: t("asset.critHigh"),
      comparisonValue: String(high),
    },
    {
      title: t("asset.kpiWithTickets"),
      icon: <TicketIcon aria-hidden="true" />,
      value: String(withTickets),
      badge: pct(withTickets, total),
      description: t("asset.kpiWithTicketsDesc"),
      comparisonLabel: t("asset.kpiOpenTicketsSum"),
      comparisonValue: String(openTickets),
    },
    {
      title: t("asset.fieldLastScan"),
      icon: <ClockIcon aria-hidden="true" />,
      value: formatDateTime(lastSync, dateLocale),
      badge: null,
      description: t("asset.kpiLastSyncDesc"),
      comparisonLabel: t("asset.kpiSyncedCount"),
      comparisonValue: String(syncedCount),
    },
  ]

  return (
    <section
      aria-label={t("asset.kpiSection")}
      className="grid grid-cols-1 gap-4 @lg:grid-cols-2 @4xl:grid-cols-4"
    >
      {metrics.map((metric) => (
        <Frame key={metric.title} dense className="h-full min-w-0">
          <FrameHeader className="flex-row flex-wrap items-center justify-between gap-3 pb-[calc(var(--frame-panel-header-py)+2px)]">
            <FrameTitle className="text-sm font-medium text-foreground/70">
              {metric.title}
            </FrameTitle>
            <div className="[&_svg]:size-4 [&_svg]:text-muted-foreground">
              {metric.icon}
            </div>
          </FrameHeader>
          <FramePanel className="flex flex-1 flex-col gap-2.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-2xl font-medium tracking-tight text-foreground tabular-nums">
                {metric.value}
              </span>
              {metric.badge ? <Badge variant="secondary">{metric.badge}</Badge> : null}
            </div>
            <Separator />
            <div className="space-y-1">
              <div className="text-xs text-muted-foreground">{metric.description}</div>
              <div className="text-xs text-muted-foreground">
                {metric.comparisonLabel}:{" "}
                <span className="font-medium text-foreground">{metric.comparisonValue}</span>
              </div>
            </div>
          </FramePanel>
        </Frame>
      ))}
    </section>
  )
}
