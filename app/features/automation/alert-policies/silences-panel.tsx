// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 静默规则：列表（生效中 / 全部）+ 新建抽屉 + 提前结束。静默必须写原因、到点自动失效，
 * 谁建的、谁提前结束的都记着（后端同时写审计）。告警详情里的「静默此类」走同一套接口。
 */

import { useMemo, useState, type FormEvent } from "react"
import { type ColumnDef } from "@tanstack/react-table"
import { toast } from "sonner"
import { BellOffIcon, PlusIcon, SquareIcon } from "lucide-react"

import { Badge } from "@/components/reui/badge"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useLanguage } from "@/context/language-provider"
import { DateTimeText } from "@/features/shared/date-time"
import { TileIcon } from "@/features/shared/tile-icon"
import { useFormErrors } from "@/features/shared/use-form-errors"
import { EditorSheet } from "@/features/settings/components/settings-dialogs"
import { SettingsGrid } from "@/features/settings/components/settings-grid"

import {
  draftFromMatcher,
  draftHasBroadPattern,
  isDraftEmpty,
  matcherFromDraft,
  matcherSummary,
  useCreateSilence,
  useExpireSilence,
  useSilences,
  type AlertMatcher,
  type AlertSilence,
  type MatcherDraft,
  type MatcherPreview,
} from "./api"
import { MatcherFields } from "./matcher-fields"
import { previewToast, usePreviewGate } from "./preview-gate"
import { SilenceDurationSelect } from "./silence-duration-select"

export function SilencesPanel({ canSilence, canManage = false }: { canSilence: boolean; canManage?: boolean }) {
  const { t } = useLanguage()
  const [state, setState] = useState<"active" | "all">("active")
  const { data, isLoading, error } = useSilences(state)
  const expire = useExpireSilence()
  const [createOpen, setCreateOpen] = useState(false)
  const [expireTarget, setExpireTarget] = useState<AlertSilence | null>(null)

  const blocked =
    data?.forbidden ?? (error ? (error instanceof Error ? error.message : t("common.loadError")) : null)
  const items = data?.items ?? []

  const columns = useMemo<ColumnDef<DataGridFeatures, AlertSilence>[]>(
    () => [
      {
        accessorKey: "reason",
        id: "reason",
        header: ({ column }) => <DataGridColumnHeader title={t("alertPolicy.silence.fieldReason")} column={column} />,
        cell: ({ row }) => (
          <div className="flex min-w-0 items-center gap-3">
            <TileIcon>
              <BellOffIcon className="size-4" aria-hidden="true" />
            </TileIcon>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-sm font-medium text-foreground" title={row.original.reason}>
                {row.original.reason}
              </span>
              <span className="truncate text-xs text-muted-foreground" title={matcherSummary(row.original.matcher, t)}>
                {matcherSummary(row.original.matcher, t)}
              </span>
            </div>
          </div>
        ),
        enableSorting: true,
        size: 320,
        minSize: 220,
        meta: {
          headerTitle: t("alertPolicy.silence.fieldReason"),
          headerClassName: "ps-(--frame-panel-header-px)",
          cellClassName: "ps-(--frame-panel-px)",
          skeleton: <Skeleton className="h-4 w-40" />,
        },
      },
      {
        accessorKey: "endsAt",
        id: "endsAt",
        header: ({ column }) => <DataGridColumnHeader title={t("alertPolicy.silence.colEndsAt")} column={column} />,
        cell: ({ row }) => (
          <div className="flex min-w-0 flex-col gap-0.5">
            <DateTimeText value={row.original.endsAt} className="text-sm tabular-nums" />
            {row.original.expiredByName ? (
              <span className="truncate text-xs text-muted-foreground">
                {t("alertPolicy.silence.expiredBy", row.original.expiredByName)}
              </span>
            ) : null}
          </div>
        ),
        enableSorting: true,
        size: 180,
        meta: { headerTitle: t("alertPolicy.silence.colEndsAt"), skeleton: <Skeleton className="h-4 w-28" /> },
      },
      {
        accessorKey: "createdByName",
        id: "createdByName",
        header: ({ column }) => <DataGridColumnHeader title={t("alertPolicy.silence.colCreatedBy")} column={column} />,
        cell: ({ row }) => (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-sm">{row.original.createdByName}</span>
            <DateTimeText value={row.original.createdAt} className="text-xs text-muted-foreground tabular-nums" />
          </div>
        ),
        enableSorting: true,
        size: 160,
        meta: { headerTitle: t("alertPolicy.silence.colCreatedBy"), skeleton: <Skeleton className="h-4 w-20" /> },
      },
      {
        id: "state",
        accessorFn: (row) => (row.activeNow ? 1 : 0),
        header: ({ column }) => <DataGridColumnHeader title={t("alertPolicy.colState")} column={column} />,
        cell: ({ row }) =>
          row.original.activeNow ? (
            <Badge variant="warning-light">{t("alertPolicy.activeNow")}</Badge>
          ) : new Date(row.original.endsAt) <= new Date() ? (
            <Badge variant="outline">{t("alertPolicy.silence.ended")}</Badge>
          ) : (
            <Badge variant="secondary">{t("alertPolicy.notActive")}</Badge>
          ),
        enableSorting: true,
        size: 110,
        meta: { headerTitle: t("alertPolicy.colState"), skeleton: <Skeleton className="h-5 w-14 rounded-sm" /> },
      },
      {
        accessorKey: "suppressedCount",
        id: "suppressedCount",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("alertPolicy.colSuppressed")} column={column} className="justify-end" />
        ),
        cell: ({ row }) => <span className="block text-end text-sm tabular-nums">{row.original.suppressedCount}</span>,
        enableSorting: true,
        size: 110,
        meta: {
          headerTitle: t("alertPolicy.colSuppressed"),
          headerClassName: "text-end",
          cellClassName: "text-end",
          skeleton: <Skeleton className="ms-auto h-4 w-8" />,
        },
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) =>
          canSilence && new Date(row.original.endsAt) > new Date() ? (
            <div className="flex justify-end">
              <Button type="button" variant="ghost" onClick={() => setExpireTarget(row.original)}>
                <SquareIcon aria-hidden="true" />
                {t("alertPolicy.silence.expire")}
              </Button>
            </div>
          ) : null,
        enableSorting: false,
        enableHiding: false,
        enableResizing: false,
        size: 130,
        meta: {
          headerClassName: "pe-(--frame-panel-header-px)",
          cellClassName: "pe-(--frame-panel-px)",
          skeleton: <Skeleton className="ms-auto h-7 w-20 rounded" />,
        },
      },
    ],
    [t, canSilence]
  )

  return (
    <>
      <SettingsGrid
        title={t("alertPolicy.silence.title")}
        description={t("alertPolicy.silence.subtitle")}
        action={
          <div className="flex items-center gap-2">
            <ToggleGroup
              multiple={false}
              value={[state]}
              variant="outline"
              onValueChange={(v) => {
                if (v.length > 0) setState(v[0] as "active" | "all")
              }}
              aria-label={t("alertPolicy.colState")}
            >
              <ToggleGroupItem value="active">{t("alertPolicy.silence.showActive")}</ToggleGroupItem>
              <ToggleGroupItem value="all">{t("alertPolicy.silence.showAll")}</ToggleGroupItem>
            </ToggleGroup>
            {canSilence && !blocked ? (
              <Button type="button" onClick={() => setCreateOpen(true)}>
                <PlusIcon aria-hidden="true" />
                {t("alertPolicy.silence.new")}
              </Button>
            ) : null}
          </div>
        }
        columns={columns}
        rows={items}
        isLoading={isLoading}
        blocked={blocked ?? undefined}
        emptyMessage={
          <span className="inline-flex flex-col items-center gap-1">
            <span>{t("alertPolicy.silence.empty")}</span>
            <span className="text-xs">{t("alertPolicy.silence.emptyHint")}</span>
          </span>
        }
        initialSorting={[{ id: "endsAt", desc: true }]}
        getRowId={(row) => row.id}
      />

      <SilenceCreateSheet open={createOpen} onOpenChange={setCreateOpen} canManage={canManage} />

      <AlertDialog
        open={expireTarget !== null}
        onOpenChange={(open) => {
          if (!open) setExpireTarget(null)
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("alertPolicy.silence.expireTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("alertPolicy.silence.expireDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={expire.isPending}
              onClick={() => {
                const target = expireTarget
                setExpireTarget(null)
                if (!target) return
                expire.mutate(target.id, {
                  onSuccess: () => toast.success(t("alertPolicy.silence.expired")),
                  onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
                })
              }}
            >
              {t("alertPolicy.silence.expire")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function SilenceCreateSheet({
  open,
  onOpenChange,
  canManage,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 「包括安全告警」只给 SOC_MANAGER / OPS_ADMIN */
  canManage: boolean
}) {
  const { t } = useLanguage()
  const create = useCreateSilence()
  const { errors, validate, clearError, resetErrors } = useFormErrors()
  const [reason, setReason] = useState("")
  const [hours, setHours] = useState(4)
  const [includeSecurity, setIncludeSecurity] = useState(false)
  const [matcher, setMatcher] = useState<MatcherDraft>(draftFromMatcher(null))
  const { gate, checking, dialog } = usePreviewGate()

  const [loaded, setLoaded] = useState(false)
  if (open && !loaded) {
    setLoaded(true)
    setReason("")
    setHours(4)
    setIncludeSecurity(false)
    setMatcher(draftFromMatcher(null))
    resetErrors()
  }

  const rules = {
    "si-reason": () => (reason.trim() ? undefined : t("alertPolicy.silence.reasonRequired")),
    "si-matcher": () =>
      isDraftEmpty(matcher)
        ? t("alertPolicy.matcher.required")
        : draftHasBroadPattern(matcher)
          ? t("alertPolicy.matcher.tooBroad")
          : undefined,
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || create.isPending || checking) return
    const m = matcherFromDraft(matcher)
    gate(m, includeSecurity, (estimate) => doCreate(m, estimate))
  }

  function doCreate(m: AlertMatcher, estimate: MatcherPreview | null) {
    create.mutate(
      { matcher: m, includeSecurity, reason: reason.trim(), durationHours: hours },
      {
        onSuccess: () => {
          toast.success(t("alertPolicy.silence.created"), { description: previewToast(t, estimate) })
          setLoaded(false)
          onOpenChange(false)
        },
        onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
      }
    )
  }

  return (
    <EditorSheet
      open={open}
      onOpenChange={(next) => {
        if (!next) setLoaded(false)
        onOpenChange(next)
      }}
      title={t("alertPolicy.silence.dialogCreate")}
      description={t("alertPolicy.silence.subtitle")}
      formId="alert-silence-form"
      onSubmit={handleSubmit}
      pending={create.isPending || checking}
    >
      <Field className="gap-1.5">
        <FieldLabel htmlFor="si-reason">{t("alertPolicy.silence.fieldReason")}</FieldLabel>
        <Textarea
          id="si-reason"
          rows={2}
          maxLength={500}
          value={reason}
          aria-invalid={Boolean(errors["si-reason"])}
          onChange={(e) => {
            setReason(e.target.value)
            clearError("si-reason")
          }}
        />
        <FieldError>{errors["si-reason"]}</FieldError>
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="si-hours">{t("alertPolicy.silence.fieldDuration")}</FieldLabel>
        <SilenceDurationSelect id="si-hours" value={hours} onChange={setHours} />
      </Field>

      <MatcherFields
        idPrefix="si"
        value={matcher}
        onChange={(next) => {
          setMatcher(next)
          clearError("si-matcher")
        }}
        error={errors["si-matcher"]}
      />

      <Field className="gap-1.5">
        <Field orientation="horizontal" className="items-center gap-2">
          <Checkbox
            id="si-include-security"
            checked={includeSecurity}
            disabled={!canManage}
            onCheckedChange={(checked) => setIncludeSecurity(checked === true)}
          />
          <FieldLabel htmlFor="si-include-security" className="font-normal">
            {t("alertPolicy.includeSecurity")}
          </FieldLabel>
        </Field>
        <FieldDescription>
          {canManage ? t("alertPolicy.includeSecurityHint") : t("alertPolicy.includeSecurityManagerOnly")}
        </FieldDescription>
      </Field>
      {dialog}
    </EditorSheet>
  )
}
