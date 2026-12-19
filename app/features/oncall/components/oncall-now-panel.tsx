// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 「当前值班」：每张启用中的值班表各层此刻是谁（含覆盖），以及还没确认的呼叫。
 * 值班页首屏与仪表盘小卡片共用；compact 只列一线与待确认数，给仪表盘用。
 *
 * 外壳照 dashboard/components/queue-load-card.tsx（Frame dense + FrameHeader + FramePanel）。
 */

import { Link } from "@tanstack/react-router"
import { toast } from "sonner"
import { BellRingIcon, CheckCheckIcon, CheckIcon, PhoneCallIcon, TriangleAlertIcon, UserXIcon } from "lucide-react"

import { Badge } from "@/components/reui/badge"
import { Frame, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useLanguage } from "@/context/language-provider"
import { DateTimeText } from "@/features/shared/date-time"
import { HelpTip } from "@/features/shared/help-tip"
import { cn } from "@/lib/utils"

import { useAckMyPages, useAckPage, useOnCallNow, usePages, type OnCallNow, type OnCallPage } from "../api"
import { levelLabel, MANAGER_STAGE } from "../labels"

export function OnCallNowPanel({
  initialNow,
  compact = false,
  highlightPageId,
  currentUserId,
}: {
  initialNow?: OnCallNow
  compact?: boolean
  /** 从站内信点进来的那次呼叫：排在最前并高亮 */
  highlightPageId?: string
  currentUserId?: string
}) {
  const { t } = useLanguage()
  const { data, isLoading } = useOnCallNow(initialNow)
  const { data: open = [] } = usePages("OPEN")
  const schedules = (data?.schedules ?? []).filter((s) => s.isActive)
  const pages = [...open].sort((a, b) => Number(b.id === highlightPageId) - Number(a.id === highlightPageId))
  const mineCount = open.filter((p) => p.mine && p.targetUserId === currentUserId).length
  const ackMine = useAckMyPages()

  return (
    <Frame dense className="h-full">
      <FrameHeader className="flex-row flex-wrap items-center justify-between gap-3 pb-[calc(var(--frame-panel-header-py)+2px)]">
        <FrameTitle className="flex items-center gap-2 text-balance">
          {t("oncall.now.title")}
          <HelpTip label={t("oncall.now.title")} text={t("oncall.now.desc")} />
        </FrameTitle>
        <div className="flex shrink-0 items-center gap-2 pt-0.5">
          {open.length > 0 ? (
            <Badge variant="destructive-light">{t("oncall.now.openPages", String(open.length))}</Badge>
          ) : null}
          {compact ? (
            <Button variant="outline" size="sm" nativeButton={false} render={<Link to="/oncall" />}>
              {t("dashboard.viewAll")}
            </Button>
          ) : null}
        </div>
      </FrameHeader>

      <FramePanel className="flex flex-1 flex-col gap-4">
        {data && data.overduePages > 0 ? (
          <p role="alert" className="flex items-center gap-1.5 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning-foreground dark:text-warning">
            <TriangleAlertIcon className="size-4 shrink-0" aria-hidden="true" />
            {t("oncall.now.overdue", String(data.overduePages))}
          </p>
        ) : null}
        {isLoading ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-5 w-64" />
          </div>
        ) : schedules.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("oncall.now.empty")}</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {schedules.map((s) => {
              const layers = compact ? s.current.slice(0, 1) : s.current
              return (
                <li key={s.id} className="flex flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-foreground">{s.name}</span>
                    {s.groupName ? <Badge variant="outline">{s.groupName}</Badge> : null}
                    {s.isDutyManager ? <Badge variant="primary-light">{t("oncall.dutyManager")}</Badge> : null}
                  </div>
                  {layers.length === 0 ? (
                    <span className="text-xs text-muted-foreground">{t("oncall.now.noLayers")}</span>
                  ) : (
                    <ul className="flex flex-col gap-1">
                      {layers.map((l) => (
                        <li key={l.layerId} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                          <span className="w-12 shrink-0 text-xs text-muted-foreground">{levelLabel(l.level, t)}</span>
                          {l.userId && l.available ? (
                            <span className="font-medium text-foreground">{l.userName}</span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-warning-foreground dark:text-warning">
                              <UserXIcon className="size-3.5" aria-hidden="true" />
                              {l.userId ? t("oncall.now.unavailable", l.userName ?? "") : t("oncall.now.nobody")}
                            </span>
                          )}
                          {l.source === "OVERRIDE" ? <Badge variant="info-light" size="sm">{t("oncall.override.badge")}</Badge> : null}
                          {l.fallback ? <Badge variant="warning-light" size="sm">{t("oncall.now.fallback")}</Badge> : null}
                          {l.end ? (
                            <span className="text-xs text-muted-foreground">
                              {t("oncall.now.until")} <DateTimeText value={l.end} />
                            </span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              )
            })}
          </ul>
        )}

        {!compact && pages.length > 0 ? (
          <div className="flex flex-col gap-2 border-t pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                <BellRingIcon className="size-3.5" aria-hidden="true" />
                {t("oncall.now.pendingAck")}
              </span>
              {mineCount > 1 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={ackMine.isPending}
                  onClick={() =>
                    ackMine.mutate(undefined, {
                      onSuccess: (r) => toast.success(t("oncall.page.ackedMine", String(r?.acked ?? 0))),
                      onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
                    })
                  }
                >
                  <CheckCheckIcon aria-hidden="true" />
                  {t("oncall.page.ackMine", String(mineCount))}
                </Button>
              ) : null}
            </div>
            <ul className="flex flex-col gap-2">
              {pages.map((p) => (
                <PageRow key={p.id} page={p} highlight={p.id === highlightPageId} mine={p.targetUserId === currentUserId} />
              ))}
            </ul>
          </div>
        ) : null}
      </FramePanel>
    </Frame>
  )
}

function PageRow({ page, highlight, mine }: { page: OnCallPage; highlight: boolean; mine: boolean }) {
  const { t } = useLanguage()
  const ack = useAckPage()
  const target = page.stage === MANAGER_STAGE ? t("oncall.dutyManager") : levelLabel(page.stage + 1, t)
  return (
    <li
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 transition-colors",
        highlight && "border-destructive/40 bg-destructive/5"
      )}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
          <PhoneCallIcon className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
          {page.title === null ? (
            <span className="truncate text-muted-foreground">{t("oncall.page.hidden")}</span>
          ) : page.ticketId && !page.mine ? (
            <Link to="/tickets/$ticketId" params={{ ticketId: page.ticketId }} className="truncate hover:underline">
              {page.title}
            </Link>
          ) : (
            // 被呼的人不一定在工单的记录范围里：链到呼叫详情（带工单只读摘要），不直接链工单
            <Link to="/oncall" search={{ page: page.id }} className="truncate hover:underline">
              {page.title}
            </Link>
          )}
        </span>
        <span className="text-xs text-muted-foreground">
          {t("oncall.page.calling", target, page.targetUserName ?? "—", String(page.attempt))}
          {mine ? ` · ${t("oncall.page.mine")}` : ""}
        </span>
      </div>
      <Button
        type="button"
        size="sm"
        disabled={ack.isPending || !page.visible}
        onClick={() =>
          ack.mutate(page.id, {
            onSuccess: (r) => {
              if (r && r.ok) toast.success(t("oncall.page.acked"))
              else toast.info(t("oncall.page.alreadyAcked", (r && !r.ok && r.ackedByName) || "—"))
            },
            onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
          })
        }
      >
        <CheckIcon aria-hidden="true" />
        {t("oncall.page.ack")}
      </Button>
    </li>
  )
}
