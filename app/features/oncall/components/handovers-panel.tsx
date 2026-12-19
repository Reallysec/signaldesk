// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 交接班：交接单列表 + 详情抽屉（快照、交班备注、提交、确认接班、AI 摘要）。
 *
 * 快照在交接时刻定格（server/services/oncall/handover.ts），这里只读；工单编号链到工单详情。
 * 谁能做什么与后端一致：交班人 / 管理层写备注与提交，接班人 / 管理层确认接班；
 * 按钮对没权限的人直接不显示，后端仍会 403 兜底。
 */

import { useMemo, useState, type FormEvent, type ReactNode } from "react"
import { Link } from "@tanstack/react-router"
import { type ColumnDef } from "@tanstack/react-table"
import { toast } from "sonner"
import { SparklesIcon } from "lucide-react"

import { Badge } from "@/components/reui/badge"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { useLanguage } from "@/context/language-provider"
import { DateTimeText } from "@/features/shared/date-time"
import { EditorSheet } from "@/features/settings/components/settings-dialogs"
import { SettingsGrid } from "@/features/settings/components/settings-grid"

import {
  useAcceptHandover,
  useHandover,
  useHandoverAiSummary,
  useHandovers,
  useSaveHandoverNotes,
  type Handover,
  type HandoverSummary,
  type OnCallSchedule,
  type SnapshotTicket,
} from "../api"
import { formatSeconds, HANDOVER_STATUS_VARIANT, handoverScheduleLabel } from "../labels"

export function HandoversPanel({
  schedules,
  currentUserId,
  canManage,
  openId,
  onOpenIdChange,
}: {
  schedules: OnCallSchedule[]
  currentUserId?: string
  canManage: boolean
  /** ?id= 指向的交接单（站内信点进来） */
  openId?: string
  onOpenIdChange: (id: string | undefined) => void
}) {
  const { t } = useLanguage()
  const { data, isLoading, error } = useHandovers()
  const scheduleName = useMemo(() => new Map(schedules.map((s) => [s.id, s.name])), [schedules])
  const blocked = data?.forbidden ?? (error ? (error instanceof Error ? error.message : t("common.loadError")) : null)

  const columns = useMemo<ColumnDef<DataGridFeatures, HandoverSummary>[]>(
    () => [
      {
        accessorKey: "shiftEnd",
        id: "shiftEnd",
        header: ({ column }) => <DataGridColumnHeader title={t("oncall.handover.colShift")} column={column} />,
        cell: ({ row }) => (
          <button type="button" className="flex min-w-0 flex-col gap-0.5 text-start" onClick={() => onOpenIdChange(row.original.id)}>
            <span className="truncate text-sm font-medium text-foreground hover:underline">{handoverScheduleLabel(row.original, scheduleName, t)}</span>
            <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
              <DateTimeText value={row.original.shiftStart} /> – <DateTimeText value={row.original.shiftEnd} />
              {row.original.backfilled ? <Badge variant="warning-light" size="sm">{t("oncall.handover.backfilled")}</Badge> : null}
            </span>
          </button>
        ),
        enableSorting: true,
        size: 300,
        minSize: 220,
        meta: {
          headerTitle: t("oncall.handover.colShift"),
          headerClassName: "ps-(--frame-panel-header-px)",
          cellClassName: "ps-(--frame-panel-px)",
          skeleton: <Skeleton className="h-4 w-48" />,
        },
      },
      {
        id: "people",
        header: ({ column }) => <DataGridColumnHeader title={t("oncall.handover.colPeople")} column={column} />,
        cell: ({ row }) => (
          <span className="text-sm">
            {row.original.fromUserName ?? "—"} → {row.original.toUserName ?? "—"}
          </span>
        ),
        enableSorting: false,
        size: 220,
        meta: { headerTitle: t("oncall.handover.colPeople"), skeleton: <Skeleton className="h-4 w-28" /> },
      },
      {
        accessorKey: "status",
        id: "status",
        header: ({ column }) => <DataGridColumnHeader title={t("alertPolicy.colState")} column={column} />,
        cell: ({ row }) => <Badge variant={HANDOVER_STATUS_VARIANT[row.original.status]}>{t(`oncall.handover.status.${row.original.status}`)}</Badge>,
        enableSorting: true,
        size: 120,
        meta: { headerTitle: t("alertPolicy.colState"), skeleton: <Skeleton className="h-5 w-14 rounded-sm" /> },
      },
      {
        id: "open",
        header: "",
        cell: ({ row }) => (
          <div className="flex justify-end">
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenIdChange(row.original.id)}>
              {t("oncall.handover.open")}
            </Button>
          </div>
        ),
        enableSorting: false,
        enableHiding: false,
        enableResizing: false,
        size: 110,
        meta: { headerClassName: "pe-(--frame-panel-header-px)", cellClassName: "pe-(--frame-panel-px)", skeleton: <Skeleton className="ms-auto h-7 w-14" /> },
      },
    ],
    [t, scheduleName, onOpenIdChange]
  )

  return (
    <>
      <SettingsGrid
        title={t("oncall.handover.title")}
        description={t("oncall.handover.subtitle")}
        columns={columns}
        rows={data?.items ?? []}
        isLoading={isLoading}
        blocked={blocked ?? undefined}
        emptyMessage={
          <span className="inline-flex flex-col items-center gap-1">
            <span>{t("oncall.handover.empty")}</span>
            <span className="text-xs">{t("oncall.handover.emptyHint")}</span>
          </span>
        }
        initialSorting={[{ id: "shiftEnd", desc: true }]}
        getRowId={(row) => row.id}
      />
      <HandoverSheet id={openId ?? null} onClose={() => onOpenIdChange(undefined)} currentUserId={currentUserId} canManage={canManage} scheduleName={scheduleName} />
    </>
  )
}

function HandoverSheet({
  id,
  onClose,
  currentUserId,
  canManage,
  scheduleName,
}: {
  id: string | null
  onClose: () => void
  currentUserId?: string
  canManage: boolean
  scheduleName: Map<string, string>
}) {
  const { t } = useLanguage()
  const { data: h, isLoading } = useHandover(id)
  const saveNotes = useSaveHandoverNotes()
  const accept = useAcceptHandover()
  const ai = useHandoverAiSummary()
  const [notes, setNotes] = useState("")
  const [acceptNote, setAcceptNote] = useState("")
  const [loadedId, setLoadedId] = useState<string | null>(null)
  if (h && loadedId !== h.id) {
    setLoadedId(h.id)
    setNotes(h.notes ?? "")
    setAcceptNote("")
  }

  const canWrite = !!h && h.status !== "ACCEPTED" && (canManage || h.fromUserId === currentUserId)
  // 与后端一致：管理层可代确认，但交班人本人不能自己确认接班
  const canAccept = !!h && h.status !== "ACCEPTED" && (h.toUserId === currentUserId || (canManage && h.fromUserId !== currentUserId))
  const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : String(e))

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!h) return
    if (canWrite) {
      saveNotes.mutate({ id: h.id, notes, submit: h.status === "OPEN" }, { onSuccess: () => toast.success(t("common.updated")), onError: fail })
    } else {
      onClose()
    }
  }

  return (
    <EditorSheet
      open={!!id}
      onOpenChange={(next) => {
        if (!next) {
          setLoadedId(null)
          onClose()
        }
      }}
      title={h ? handoverScheduleLabel(h, scheduleName, t) : t("oncall.handover.title")}
      description={h ? `${h.fromUserName ?? "—"} → ${h.toUserName ?? "—"}` : ""}
      formId="oncall-handover-form"
      onSubmit={handleSubmit}
      pending={saveNotes.isPending}
      submitLabel={canWrite ? (h?.status === "OPEN" ? t("oncall.handover.submit") : t("oncall.handover.saveNotes")) : t("common.close")}
      extraAction={
        canAccept ? (
          <Button
            type="button"
            variant="outline"
            disabled={accept.isPending}
            onClick={() => h && accept.mutate({ id: h.id, note: acceptNote.trim() || null }, { onSuccess: () => toast.success(t("oncall.handover.accepted")), onError: fail })}
          >
            {t("oncall.handover.accept")}
          </Button>
        ) : undefined
      }
    >
      {isLoading || !h ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <HandoverBody
          h={h}
          notes={notes}
          setNotes={setNotes}
          canWrite={canWrite}
          canAccept={canAccept}
          acceptNote={acceptNote}
          setAcceptNote={setAcceptNote}
          aiAction={
            // 摘要会提到全部条目：有条目被按可见范围滤掉的人不能生成（后端同样 403）
            h.hiddenCount > 0 ? null : (
              <Button type="button" variant="outline" size="sm" disabled={ai.isPending} onClick={() => ai.mutate(h.id, { onError: fail })}>
                <SparklesIcon aria-hidden="true" />
                {h.aiSummary ? t("oncall.handover.aiRegenerate") : t("oncall.handover.aiGenerate")}
              </Button>
            )
          }
        />
      )}
    </EditorSheet>
  )
}

function HandoverBody({
  h,
  notes,
  setNotes,
  canWrite,
  canAccept,
  acceptNote,
  setAcceptNote,
  aiAction,
}: {
  h: Handover
  notes: string
  setNotes: (v: string) => void
  canWrite: boolean
  canAccept: boolean
  acceptNote: string
  setAcceptNote: (v: string) => void
  aiAction: ReactNode
}) {
  const { t } = useLanguage()
  const s = h.snapshot
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge variant={HANDOVER_STATUS_VARIANT[h.status]}>{t(`oncall.handover.status.${h.status}`)}</Badge>
        <span className="tabular-nums">
          <DateTimeText value={h.shiftStart} /> – <DateTimeText value={h.shiftEnd} />
        </span>
        {s.scope?.groupName ? <Badge variant="outline">{s.scope.groupName}</Badge> : null}
        {h.backfilled ? <Badge variant="warning-light">{t("oncall.handover.backfilled")}</Badge> : null}
      </div>
      {h.hiddenCount > 0 ? <FieldDescription className="m-0">{t("oncall.handover.hidden", String(h.hiddenCount))}</FieldDescription> : null}

      <dl className="grid grid-cols-3 gap-3 text-center">
        {(
          [
            ["oncall.handover.newTickets", s.newTickets?.total ?? 0],
            ["oncall.handover.openTickets", s.openTickets?.total ?? 0],
            ["oncall.handover.slaRisk", s.slaRisk?.total ?? 0],
            ["oncall.handover.approvals", s.pendingApprovals?.total ?? 0],
            ["oncall.handover.actions", s.activeActions?.total ?? 0],
            ["oncall.handover.pages", s.pages?.total ?? 0],
          ] as const
        ).map(([key, n]) => (
          <div key={key} className="flex flex-col gap-0.5 rounded-md border px-2 py-2">
            <dd className="text-lg font-semibold tabular-nums">{n}</dd>
            <dt className="text-xs text-muted-foreground">{t(key)}</dt>
          </div>
        ))}
      </dl>

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{t("oncall.handover.aiSummary")}</span>
          {aiAction}
        </div>
        {h.aiSummary ? (
          <p className="rounded-md border bg-muted/30 px-3 py-2 text-sm whitespace-pre-wrap">
            {h.aiSummary}
          </p>
        ) : (
          <FieldDescription className="m-0">{h.hiddenCount > 0 ? t("oncall.handover.aiHiddenHint") : t("oncall.handover.aiHint")}</FieldDescription>
        )}
      </section>

      <TicketList title={t("oncall.handover.slaRisk")} items={s.slaRisk?.items ?? []} total={s.slaRisk?.total ?? 0} risk />
      <TicketList title={t("oncall.handover.newTickets")} items={s.newTickets?.items ?? []} total={s.newTickets?.total ?? 0} />
      <TicketList title={t("oncall.handover.openTickets")} items={s.openTickets?.items ?? []} total={s.openTickets?.total ?? 0} />

      {s.pendingApprovals?.items?.length ? (
        <section className="flex flex-col gap-1.5">
          <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{t("oncall.handover.approvals")}</span>
          <ul className="flex flex-col gap-1 text-sm">
            {s.pendingApprovals.items.map((a) => (
              <li key={a.id} className="truncate">
                {a.title} <span className="text-xs text-muted-foreground">· {a.requestedByName}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {s.activeActions?.items?.length ? (
        <section className="flex flex-col gap-1.5">
          <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{t("oncall.handover.actions")}</span>
          <ul className="flex flex-col gap-1 text-sm">
            {s.activeActions.items.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2">
                <Link to="/tickets/$ticketId" params={{ ticketId: a.ticketId }} className="truncate hover:underline">
                  {a.targetLabel}
                </Link>
                <Badge variant="outline" size="sm">
                  {a.status}
                </Badge>
                {a.rollbackAt ? (
                  <span className="text-xs text-muted-foreground">
                    {t("oncall.handover.rollbackAt")} <DateTimeText value={a.rollbackAt} />
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <p className="text-xs text-muted-foreground">
        {t("oncall.handover.pagesLine", String(s.pages?.total ?? 0), String(s.pages?.acked ?? 0), String(s.pages?.unacked ?? 0), formatSeconds(s.pages?.mttaAvgSeconds, t))}
      </p>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="ho-notes">{t("oncall.handover.notes")}</FieldLabel>
        {canWrite ? (
          <Textarea id="ho-notes" rows={6} maxLength={10_000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t("oncall.handover.notesPlaceholder")} />
        ) : (
          <p id="ho-notes" className="text-sm whitespace-pre-wrap">
            {h.notes || "—"}
          </p>
        )}
        {h.submittedAt ? (
          <FieldDescription className="m-0">
            {t("oncall.handover.submittedBy", h.submittedByName ?? "—")} <DateTimeText value={h.submittedAt} />
          </FieldDescription>
        ) : null}
      </Field>

      {h.status === "ACCEPTED" ? (
        <FieldDescription className="m-0">
          {t("oncall.handover.acceptedBy", h.acceptedByName ?? "—")} <DateTimeText value={h.acceptedAt} />
          {h.acceptNote ? ` · ${h.acceptNote}` : ""}
        </FieldDescription>
      ) : canAccept ? (
        <Field className="gap-1.5">
          <FieldLabel htmlFor="ho-accept-note">{t("oncall.handover.acceptNote")}</FieldLabel>
          <Input id="ho-accept-note" maxLength={1000} value={acceptNote} onChange={(e) => setAcceptNote(e.target.value)} />
        </Field>
      ) : null}
    </div>
  )
}

function TicketList({ title, items, total, risk = false }: { title: string; items: SnapshotTicket[]; total: number; risk?: boolean }) {
  const { t } = useLanguage()
  if (items.length === 0) return null
  return (
    <section className="flex flex-col gap-1.5">
      <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {title}
        {total > items.length ? ` · ${t("oncall.handover.showingOf", String(items.length), String(total))}` : ""}
      </span>
      <ul className="flex flex-col gap-1">
        {items.map((x) => (
          <li key={x.id} className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
            <Badge variant={x.priority === "P1" ? "destructive-light" : x.priority === "P2" ? "warning-light" : "secondary"} size="sm">
              {x.priority}
            </Badge>
            <Link to="/tickets/$ticketId" params={{ ticketId: x.id }} className="shrink-0 font-mono text-xs hover:underline">
              {x.ticketNumber}
            </Link>
            <span className="min-w-0 flex-1 truncate">{x.title}</span>
            {risk ? (
              <Badge variant={x.breached ? "destructive-light" : "warning-light"} size="sm">
                {x.breached ? t("oncall.handover.breached") : t("oncall.handover.dueSoon")}
              </Badge>
            ) : (
              <span className="text-xs text-muted-foreground">{x.assigneeName ?? t("oncall.handover.unassigned")}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
