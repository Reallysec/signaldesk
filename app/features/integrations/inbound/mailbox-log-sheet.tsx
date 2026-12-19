// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 「最近处理记录」抽屉：GET /api/inbound-mailboxes/:id/log 的 50 条，用 ReUI
 * Timeline 列出来，写法照 tickets/components/detail-page/ticket-trace.tsx
 * （每条一个 TimelineItem，指示灯按结果换色，正文折叠在 Frame 里）。
 *
 * 抽屉外壳与 ticket-detail-sheet.tsx 同一套 SheetContent class 串。
 *
 * 旧页是 Dialog 里一列卡片；这里换 Timeline 是任务指定的形态。接口按时间倒序
 * 给，处理记录不像工单时间线有「进行中」的一步，最新的在上，全部算已完成。
 */

import { Link } from "@tanstack/react-router"
import { CheckIcon, MessageSquareIcon, MinusIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { cn } from "@/lib/utils"
import { Badge, type BadgeProps } from "@/components/reui/badge"
import { Frame, FrameHeader, FramePanel } from "@/components/reui/frame"
import {
  Timeline,
  TimelineContent,
  TimelineHeader,
  TimelineIndicator,
  TimelineItem,
  TimelineSeparator,
  TimelineTitle,
} from "@/components/reui/timeline"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"

import { useInboundMailLog, type InboundMailbox, type MailOutcome } from "./api"

const OUTCOME_META: Record<
  MailOutcome,
  { key: string; variant: BadgeProps["variant"]; icon: React.ReactNode }
> = {
  created: {
    key: "inboundMail.outcomeCreated",
    variant: "success-outline",
    icon: <CheckIcon className="size-3" />,
  },
  commented: {
    key: "inboundMail.outcomeCommented",
    variant: "info-outline",
    icon: <MessageSquareIcon className="size-3" />,
  },
  ignored: {
    key: "inboundMail.outcomeIgnored",
    variant: "outline",
    icon: <MinusIcon className="size-3" />,
  },
}

export function MailboxLogSheet({
  box,
  onOpenChange,
}: {
  /** null 表示关闭 */
  box: InboundMailbox | null
  onOpenChange: (open: boolean) => void
}) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()
  const log = useInboundMailLog(box?.id ?? null)
  const entries = log.data ?? []

  return (
    <Sheet open={box !== null} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        showCloseButton={false}
        initialFocus={false}
        className="inset-y-4! right-4! left-auto z-50 flex h-[calc(100svh-2rem)]! w-[min(32rem,calc(100vw-2rem))]! max-w-[32rem]! flex-col gap-0 overflow-hidden rounded-xl border-0! bg-popover p-0 outline-none"
      >
        <SheetHeader className="shrink-0 gap-0 border-b p-0">
          <div className="flex min-h-10 items-center justify-between gap-2 px-5">
            <SheetTitle className="text-base font-semibold tracking-tight">
              {t("inboundMail.logTitle")}
            </SheetTitle>
            <SheetCloseButton label={t("common.close")} />
          </div>
          <SheetDescription className="sr-only">{box?.name ?? ""}</SheetDescription>
        </SheetHeader>

        <ScrollArea className="min-h-0 flex-1">
          <div className="p-5">
            <p className="text-muted-foreground mb-4 min-w-0 truncate text-sm">{box?.name}</p>

            {log.isPending ? (
              <div className="space-y-3">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : log.error ? (
              <p className="text-destructive text-sm">
                {log.error instanceof Error ? log.error.message : t("inboundMail.fetchError")}
              </p>
            ) : entries.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t("inboundMail.logEmpty")}</p>
            ) : (
              <Timeline value={entries.length}>
                {entries.map((entry, index) => {
                  const meta = OUTCOME_META[entry.outcome] ?? OUTCOME_META.ignored
                  const hasBody = Boolean(entry.fromAddr || entry.reason || entry.ticketId)
                  return (
                    <TimelineItem key={entry.id} step={index + 1}>
                      <TimelineHeader>
                        <TimelineSeparator className="bg-border group-data-[orientation=vertical]/timeline:h-[calc(100%-1.25rem-0.5rem)] group-data-[orientation=vertical]/timeline:translate-y-6" />
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <TimelineTitle className="text-sm font-semibold">
                            <Badge variant={meta.variant} size="sm">
                              {t(meta.key)}
                            </Badge>
                          </TimelineTitle>
                          <span className="text-muted-foreground text-xs tabular-nums">
                            {formatDateTime(entry.createdAt, dateLocale)}
                          </span>
                        </div>
                        <TimelineIndicator
                          className={cn(
                            "bg-muted text-muted-foreground group-data-completed/timeline-item:bg-primary group-data-completed/timeline-item:text-primary-foreground flex size-5 items-center justify-center border-none",
                            entry.outcome === "ignored" &&
                              "group-data-completed/timeline-item:bg-muted group-data-completed/timeline-item:text-muted-foreground"
                          )}
                        >
                          {meta.icon}
                        </TimelineIndicator>
                      </TimelineHeader>
                      <TimelineContent className="mt-2">
                        <Frame stacked dense spacing="sm">
                          <FrameHeader className="flex flex-row items-center justify-between gap-2">
                            <span className="text-foreground min-w-0 truncate text-sm font-medium">
                              {entry.subject || t("common.none")}
                            </span>
                          </FrameHeader>
                          {hasBody ? (
                            <FramePanel className="space-y-1.5">
                              {entry.fromAddr ? (
                                <p className="text-muted-foreground truncate text-xs leading-5">
                                  {entry.fromAddr}
                                </p>
                              ) : null}
                              {entry.reason ? (
                                <p className="text-muted-foreground text-xs leading-5">
                                  {entry.reason}
                                </p>
                              ) : null}
                              {entry.ticketId ? (
                                // 建了单 / 追加了评论的记录直接跳到那张单
                                <Link
                                  to="/tickets/$ticketId"
                                  params={{ ticketId: entry.ticketId }}
                                  className="text-primary block truncate font-mono text-xs leading-5 hover:underline"
                                >
                                  {entry.ticketId}
                                </Link>
                              ) : null}
                            </FramePanel>
                          ) : null}
                        </Frame>
                      </TimelineContent>
                    </TimelineItem>
                  )
                })}
              </Timeline>
            )}
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  )
}
