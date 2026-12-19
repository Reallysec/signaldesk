// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 呼叫详情卡片（/oncall?page=<id>，站内信与邮件的链接落在这里）。
 *
 * 被呼的人不一定在工单的记录范围里（二线、全租户表上的值班人）：这里给他工单的只读摘要和「确认」，
 * 确认后若成为负责人，工单详情自然就能打开。
 */

import { Link } from "@tanstack/react-router"
import { toast } from "sonner"
import { CheckIcon } from "lucide-react"

import { Badge } from "@/components/reui/badge"
import { Frame, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useLanguage } from "@/context/language-provider"
import { DateTimeText } from "@/features/shared/date-time"

import { useAckPage, usePageDetail } from "../api"
import { formatSeconds, levelLabel, MANAGER_STAGE, PAGE_STATUS_VARIANT } from "../labels"

export function PageDetailCard({ pageId }: { pageId: string }) {
  const { t } = useLanguage()
  const { data: page, isLoading, error } = usePageDetail(pageId)
  const ack = useAckPage()

  if (error) {
    return (
      <Frame dense>
        <FramePanel>
          <p className="text-sm text-muted-foreground">{error instanceof Error ? error.message : t("common.loadError")}</p>
        </FramePanel>
      </Frame>
    )
  }

  return (
    <Frame dense>
      <FrameHeader className="flex-row flex-wrap items-center justify-between gap-3 pb-[calc(var(--frame-panel-header-py)+2px)]">
        <FrameTitle className="flex min-w-0 items-center gap-2">
          <span className="truncate">{page?.title ?? t("oncall.page.detail")}</span>
          {page ? <Badge variant={PAGE_STATUS_VARIANT[page.status]}>{t(`oncall.page.status.${page.status}`)}</Badge> : null}
        </FrameTitle>
        {page?.status === "OPEN" ? (
          <Button
            type="button"
            size="sm"
            disabled={ack.isPending}
            onClick={() =>
              ack.mutate(page.id, {
                onSuccess: (r) => (r && r.ok ? toast.success(t("oncall.page.acked")) : toast.info(t("oncall.page.alreadyAcked", (r && !r.ok && r.ackedByName) || "—"))),
                onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
              })
            }
          >
            <CheckIcon aria-hidden="true" />
            {t("oncall.page.ack")}
          </Button>
        ) : null}
      </FrameHeader>
      <FramePanel className="flex flex-col gap-3">
        {isLoading || !page ? (
          <Skeleton className="h-16 w-full" />
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              {page.status === "ACKED"
                ? `${t("oncall.page.status.ACKED")} · ${page.ackedByName ?? "—"} · ${formatSeconds(page.mttaSeconds, t)}`
                : t(
                    "oncall.page.calling",
                    page.stage === MANAGER_STAGE ? t("oncall.dutyManager") : levelLabel(page.stage + 1, t),
                    page.targetUserName ?? "—",
                    String(page.attempt)
                  )}
              {" · "}
              <DateTimeText value={page.createdAt} />
            </p>
            {page.ticket ? (
              <div className="flex flex-col gap-1.5 rounded-md border px-3 py-2 text-sm">
                <span className="flex flex-wrap items-center gap-2">
                  <Badge variant={page.ticket.priority === "P1" ? "destructive-light" : "warning-light"} size="sm">
                    {page.ticket.priority}
                  </Badge>
                  <span className="font-mono text-xs">{page.ticket.ticketNumber}</span>
                  <span className="font-medium text-foreground">{page.ticket.title}</span>
                </span>
                <span className="text-xs text-muted-foreground">
                  {page.ticket.status} · {page.ticket.assignmentGroup ?? "—"} · {page.ticket.assigneeName ?? t("oncall.handover.unassigned")}
                </span>
                {page.ticket.description ? <p className="line-clamp-6 text-sm whitespace-pre-wrap">{page.ticket.description}</p> : null}
                <Link to="/tickets/$ticketId" params={{ ticketId: page.ticket.id }} className="text-xs hover:underline">
                  {t("oncall.page.openTicket")}
                </Link>
              </div>
            ) : null}
          </>
        )}
      </FramePanel>
    </Frame>
  )
}
