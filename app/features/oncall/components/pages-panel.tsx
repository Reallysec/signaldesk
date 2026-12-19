// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 呼叫记录：近 30 天的 MTTA 概览 + 呼叫列表（含每一步的呼叫历史），开着的可以直接确认。
 * 列表外壳照 SettingsGrid（同值班表、维护窗口）。
 */

import { useMemo, useState } from "react"
import { Link } from "@tanstack/react-router"
import { type ColumnDef } from "@tanstack/react-table"
import { toast } from "sonner"
import { CheckIcon, HistoryIcon } from "lucide-react"

import { Badge } from "@/components/reui/badge"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
import { Frame, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useLanguage } from "@/context/language-provider"
import { DateTimeText } from "@/features/shared/date-time"
import { HelpTip } from "@/features/shared/help-tip"
import { SettingsGrid } from "@/features/settings/components/settings-grid"
import { EditorSheet } from "@/features/settings/components/settings-dialogs"

import { useAckPage, usePageStats, usePages, type OnCallPage } from "../api"
import { formatSeconds, levelLabel, MANAGER_STAGE, PAGE_STATUS_VARIANT } from "../labels"

export function PageStatsCard() {
  const { t } = useLanguage()
  const { data, isLoading } = usePageStats(30)
  const tiles: Array<[string, string]> = data
    ? [
        [t("oncall.stats.total"), String(data.total)],
        [t("oncall.stats.acked"), String(data.acked)],
        [t("oncall.stats.mttaMedian"), formatSeconds(data.mttaMedianSeconds, t)],
        [t("oncall.stats.mttaAvg"), formatSeconds(data.mttaAvgSeconds, t)],
        [t("oncall.stats.exhausted"), String(data.exhausted)],
      ]
    : []
  return (
    <Frame dense>
      <FrameHeader className="flex-row items-center gap-2 pb-[calc(var(--frame-panel-header-py)+2px)]">
        <FrameTitle className="flex items-center gap-2">
          {t("oncall.stats.title")}
          <HelpTip label={t("oncall.stats.title")} text={t("oncall.stats.desc")} />
        </FrameTitle>
      </FrameHeader>
      <FramePanel>
        {isLoading ? (
          <Skeleton className="h-12 w-full" />
        ) : (
          <dl className="grid grid-cols-2 gap-4 @2xl:grid-cols-5">
            {tiles.map(([label, value]) => (
              <div key={label} className="flex flex-col gap-0.5">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="text-xl font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </FramePanel>
    </Frame>
  )
}

export function PagesPanel() {
  const { t } = useLanguage()
  const { data = [], isLoading, error } = usePages("ALL")
  const ack = useAckPage()
  const [historyOf, setHistoryOf] = useState<OnCallPage | null>(null)

  const columns = useMemo<ColumnDef<DataGridFeatures, OnCallPage>[]>(
    () => [
      {
        accessorKey: "title",
        id: "title",
        header: ({ column }) => <DataGridColumnHeader title={t("oncall.page.colTitle")} column={column} />,
        cell: ({ row }) => (
          <div className="flex min-w-0 flex-col gap-0.5">
            {row.original.title === null ? (
              <span className="truncate text-sm text-muted-foreground">{t("oncall.page.hidden")}</span>
            ) : row.original.ticketId && !row.original.mine ? (
              <Link to="/tickets/$ticketId" params={{ ticketId: row.original.ticketId }} className="truncate text-sm font-medium text-foreground hover:underline">
                {row.original.title}
              </Link>
            ) : (
              <Link to="/oncall" search={{ page: row.original.id }} className="truncate text-sm font-medium text-foreground hover:underline">
                {row.original.title}
              </Link>
            )}
            <span className="text-xs text-muted-foreground">{t(`oncall.page.source.${row.original.source}`)}</span>
          </div>
        ),
        enableSorting: false,
        size: 320,
        minSize: 220,
        meta: {
          headerTitle: t("oncall.page.colTitle"),
          headerClassName: "ps-(--frame-panel-header-px)",
          cellClassName: "ps-(--frame-panel-px)",
          skeleton: <Skeleton className="h-4 w-48" />,
        },
      },
      {
        accessorKey: "status",
        id: "status",
        header: ({ column }) => <DataGridColumnHeader title={t("alertPolicy.colState")} column={column} />,
        cell: ({ row }) => <Badge variant={PAGE_STATUS_VARIANT[row.original.status]}>{t(`oncall.page.status.${row.original.status}`)}</Badge>,
        enableSorting: true,
        size: 110,
        meta: { headerTitle: t("alertPolicy.colState"), skeleton: <Skeleton className="h-5 w-14 rounded-sm" /> },
      },
      {
        id: "target",
        header: ({ column }) => <DataGridColumnHeader title={t("oncall.page.colTarget")} column={column} />,
        cell: ({ row }) => {
          const p = row.original
          const stage = p.stage === MANAGER_STAGE ? t("oncall.dutyManager") : levelLabel(p.stage + 1, t)
          return (
            <span className="text-sm">
              {p.status === "ACKED" ? p.ackedByName : (p.targetUserName ?? "—")}
              <span className="ms-1 text-xs text-muted-foreground">
                {p.status === "ACKED" ? t(`oncall.page.via.${p.ackVia ?? "WEB"}`) : `${stage} · #${p.attempt}`}
              </span>
            </span>
          )
        },
        enableSorting: false,
        size: 200,
        meta: { headerTitle: t("oncall.page.colTarget"), skeleton: <Skeleton className="h-4 w-24" /> },
      },
      {
        accessorKey: "createdAt",
        id: "createdAt",
        header: ({ column }) => <DataGridColumnHeader title={t("oncall.page.colCreated")} column={column} />,
        cell: ({ row }) => <DateTimeText value={row.original.createdAt} className="text-sm tabular-nums" />,
        enableSorting: true,
        size: 160,
        meta: { headerTitle: t("oncall.page.colCreated"), skeleton: <Skeleton className="h-4 w-28" /> },
      },
      {
        accessorKey: "mttaSeconds",
        id: "mtta",
        header: ({ column }) => <DataGridColumnHeader title={t("oncall.page.colMtta")} column={column} className="justify-end" />,
        cell: ({ row }) => <span className="block text-end text-sm tabular-nums">{formatSeconds(row.original.mttaSeconds, t)}</span>,
        enableSorting: true,
        size: 110,
        meta: { headerTitle: t("oncall.page.colMtta"), headerClassName: "text-end", cellClassName: "text-end", skeleton: <Skeleton className="ms-auto h-4 w-10" /> },
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) => (
          <div className="flex justify-end gap-1">
            {row.original.status === "OPEN" && row.original.visible ? (
              <Button
                type="button"
                size="sm"
                disabled={ack.isPending}
                onClick={() =>
                  ack.mutate(row.original.id, {
                    onSuccess: (r) => (r && r.ok ? toast.success(t("oncall.page.acked")) : toast.info(t("oncall.page.alreadyAcked", (r && !r.ok && r.ackedByName) || "—"))),
                    onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
                  })
                }
              >
                <CheckIcon aria-hidden="true" />
                {t("oncall.page.ack")}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" size="icon" aria-label={t("oncall.page.history")} onClick={() => setHistoryOf(row.original)}>
              <HistoryIcon aria-hidden="true" />
            </Button>
          </div>
        ),
        enableSorting: false,
        enableHiding: false,
        enableResizing: false,
        size: 150,
        meta: { headerClassName: "pe-(--frame-panel-header-px)", cellClassName: "pe-(--frame-panel-px)", skeleton: <Skeleton className="ms-auto size-7 rounded" /> },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, ack.isPending]
  )

  return (
    <>
      <SettingsGrid
        title={t("oncall.page.title")}
        description={t("oncall.page.subtitle")}
        columns={columns}
        rows={data}
        isLoading={isLoading}
        blocked={error ? (error instanceof Error ? error.message : t("common.loadError")) : undefined}
        emptyMessage={t("oncall.page.empty")}
        initialSorting={[{ id: "createdAt", desc: true }]}
        getRowId={(row) => row.id}
      />
      <EditorSheet
        open={!!historyOf}
        onOpenChange={(next) => {
          if (!next) setHistoryOf(null)
        }}
        title={t("oncall.page.history")}
        description={historyOf?.title ?? t("oncall.page.hidden")}
        formId="oncall-page-history"
        onSubmit={(e) => {
          e.preventDefault()
          setHistoryOf(null)
        }}
        pending={false}
        submitLabel={t("common.close")}
      >
        <ol className="flex flex-col gap-2">
          {(historyOf?.history ?? []).map((h, i) => (
            <li key={i} className="flex flex-col gap-0.5 rounded-md border px-3 py-2 text-sm">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">{t(`oncall.page.event.${h.event}`)}</span>
                {h.userName ? <span>{h.userName}</span> : null}
                <DateTimeText value={h.at} className="text-xs text-muted-foreground tabular-nums" />
              </span>
              {h.channels ? (
                <span className="flex flex-wrap gap-1.5 text-xs">
                  {(["inApp", "email", "telegram"] as const)
                    .filter((ch) => h.channels?.[ch] !== undefined)
                    .map((ch) => (
                      <Badge key={ch} size="sm" variant={h.channels?.[ch] ? "success-light" : "destructive-light"}>
                        {t(`oncall.channel.${ch}`)}
                      </Badge>
                    ))}
                </span>
              ) : null}
            </li>
          ))}
        </ol>
      </EditorSheet>
    </>
  )
}
