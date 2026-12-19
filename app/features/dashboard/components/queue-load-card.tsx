// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Source: https://reui.io/r/base-nova/solution-ai-ops-9.json - file `components/spend-drivers.tsx`
// Edits:
//   1. Adapted from the block's registry JSON by hand, not through the CLI, so
//      the block's table and chart dependencies stay out.
//   2. IconPlaceholder replaced by the plain lucide icon its own prop names.
//   3. shadcn `Card` replaced by ReUI `Frame dense`, on the developer's
//      direction. This is a surface change to a ported block, and it is the
//      largest edit in this file, so it is worth stating why it is not a
//      regression: the block was the only Card on a page whose other surfaces
//      are Frames, which the shared standard forbids. The header now mirrors
//      MetricTrendChart's exactly, title over description, so the two cards in
//      this row line their headers up. Card -> Frame, CardHeader -> FrameHeader,
//      CardTitle -> FrameTitle, the header's `<p>` -> FrameDescription,
//      CardAction -> a plain right-hand div, CardContent -> FramePanel. Every
//      class inside the body is the block's own and untouched.
//   4. Reseeded to the help desk. The block is "Spend drivers": LLM provider
//      spend by route, in dollars, against budget caps — a support agent has no
//      use for any of it, and one of its four rows carried a real vendor name.
//      Structure, classes and control mix are unchanged; what moved is the copy
//      and the seed data in `data.tsx`. It is now the queue breakdown that sits
//      behind the Unresolved KPI: same four queues the escalation grid filters
//      by, counts summing to that KPI's 24.
import { Link } from "@tanstack/react-router"
import { InfoIcon } from "lucide-react"

import { Badge } from "@/components/reui/badge"
import { HelpTip } from "@/features/shared/help-tip"
import {
  Frame,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

import { useLanguage } from "@/context/language-provider"

import { useDashboardStats, type DashboardStats } from "../api"
import { statusLoad } from "../metrics"
import { type QueueSlaState } from "./data"

const STATE_VARIANT: Record<
  QueueSlaState,
  "success-light" | "warning-light" | "destructive-light"
> = {
  within_sla: "success-light",
  nearing_sla: "warning-light",
  over_sla: "destructive-light",
}

export function QueueLoadCard({
  initialStats,
}: {
  initialStats?: DashboardStats
}) {
  const { t } = useLanguage()
  // 跟上面那排 KPI 同一个数据源，所以这里的总数永远等于「未处置工单」那张卡
  const { data: stats } = useDashboardStats(initialStats)
  const queueLoad = statusLoad(stats, t)
  const openTotal = queueLoad.reduce((sum, item) => sum + Number(item.count), 0)
  return (
    <Frame dense className="h-full">
      {/* `items-center`, not `items-start`: View All sat pinned to the top of
          a two-line block. */}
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
            {t("dashboard.statusLoad")}
            <HelpTip label={t("dashboard.statusLoad")} text={t("dashboard.statusLoadDesc")} />
          </FrameTitle>
        </div>
        <div className="flex shrink-0 items-center gap-3 pt-0.5">
          {/* The block ships this button with no handler, so it did nothing on
              every click. Only the handler is added — the card's own text,
              seed data and layout are untouched, on the owner's direction that
              this card stays as it is. Tickets is the full list the summary
              here is a slice of.

              `nativeButton={false}`: Base UI's Button defaults it to true, so
              rendering it as an anchor logged "A component that acts as a
              button expected a native <button>" on every Dashboard load. The
              account tab bar already carries the same prop for the same
              reason. */}
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={<Link to="/tickets" search={true} />}
          >
            {t("dashboard.viewAll")}
          </Button>
        </div>
      </FrameHeader>

      <FramePanel className="flex flex-1 flex-col gap-5">
        <div className="flex items-end justify-between gap-4">
          <div>
            <div className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {t("dashboard.openTickets")}
            </div>
            {/* Summed from the queues below, so it is the same number as the
                Unresolved KPI above and follows the product switcher. It was
                hard-coded to 24, which stayed 24 when the queues under it
                filtered to four. Old note: 9 + 7 + 5 + 3 — same 24 as the
                Tickets badge in the sidebar. */}
            <div className="text-2xl font-bold">{openTotal}</div>
          </div>
          <Badge variant="warning-light">
            {t("dashboard.statusCount", String(queueLoad.length))}
          </Badge>
        </div>

        <div className="flex h-2.5 w-full items-center gap-0.5 overflow-hidden rounded-full bg-muted">
          {queueLoad.map((item) => (
            <div
              key={item.queue}
              className={cn("h-full", item.colorClassName)}
              style={{ width: `${item.share}%` }}
            />
          ))}
        </div>

        <div className="flex flex-1 flex-col gap-2">
          {queueLoad.map((item) => (
            <div
              key={item.queue}
              className="flex items-center justify-between gap-3 rounded-md border border-border/40 bg-muted/40 px-3 py-2.5"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    item.colorClassName
                  )}
                  aria-hidden="true"
                />
                {/* `gap-0.5`: the queue name and its description sat on
                    adjacent baselines with nothing between them. Same 2px the
                    card headers on this page use. */}
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="truncate text-sm font-medium text-foreground">
                    {item.queue}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {item.label}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-sm font-medium text-foreground tabular-nums">
                  {item.count}
                </span>
                {/* 徽章写占比而不是 SLA 状态：一条状态里的工单会不会违约，
                    跟它在积压里占多大比例没有关系 */}
                <Badge variant={STATE_VARIANT[item.state]}>{item.share}%</Badge>
              </div>
            </div>
          ))}
        </div>

        <div className="mt-auto flex items-center gap-2 text-xs text-muted-foreground">
          <InfoIcon className="size-3.5" aria-hidden="true" />
          {t("dashboard.statusLoadHint")}
        </div>
      </FramePanel>
    </Frame>
  )
}
