// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 维护窗口：列表 + 新建 / 编辑抽屉。外壳与列写法照 ../recurring/recurring-rules-panel.tsx
 * （SettingsGrid + EditorSheet + DeleteConfirm）。
 *
 * 一次性窗口的起止按界面显示时区填（datetime-local 不带时区，进出用 toLocalInput / fromLocalInput 换算）；
 * 周期窗口的「每周几 几点到几点」按窗口自己的时区解释，默认实例时区。
 */

import { useMemo, useState, type FormEvent } from "react"
import { type ColumnDef } from "@tanstack/react-table"
import { toast } from "sonner"
import { CalendarClockIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react"

import { Badge } from "@/components/reui/badge"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useLanguage } from "@/context/language-provider"
import { DISPLAY_TIMEZONE, formatDateTime, fromLocalInput, toLocalInput, useDateLocale } from "@/features/shared/date-time"
import { TileIcon } from "@/features/shared/tile-icon"
import { useFormErrors } from "@/features/shared/use-form-errors"
import { DeleteConfirm, EditorSheet } from "@/features/settings/components/settings-dialogs"
import { SettingsGrid } from "@/features/settings/components/settings-grid"

import {
  draftFromMatcher,
  draftHasBroadPattern,
  isDraftEmpty,
  matcherFromDraft,
  matcherSummary,
  useDeleteMaintenanceWindow,
  useMaintenanceWindows,
  useSaveMaintenanceWindow,
  type AlertMatcher,
  type Listed,
  type MaintenanceWindow,
  type MatcherDraft,
  type MatcherPreview,
} from "./api"
import { MatcherFields } from "./matcher-fields"
import { previewToast, usePreviewGate } from "./preview-gate"

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const

function useScheduleText() {
  const { t } = useLanguage()
  const dateLocale = useDateLocale()
  return (w: MaintenanceWindow) => {
    if (w.recurrence) {
      const days =
        w.recurrence.days.length === 7
          ? t("alertPolicy.window.everyDay")
          : w.recurrence.days.map((d) => t(`alertPolicy.weekday.${d}`)).join(" ")
      return `${days} ${w.recurrence.startTime}–${w.recurrence.endTime} (${w.timezone})`
    }
    return `${formatDateTime(w.startsAt, dateLocale, "-")} – ${formatDateTime(w.endsAt, dateLocale, "-")}`
  }
}

export function MaintenanceWindowsPanel({
  canManage,
  initialData,
}: {
  canManage: boolean
  initialData?: Listed<MaintenanceWindow>
}) {
  const { t } = useLanguage()
  const { data, isLoading, error } = useMaintenanceWindows(initialData)
  const save = useSaveMaintenanceWindow()
  const remove = useDeleteMaintenanceWindow()
  const scheduleText = useScheduleText()

  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<MaintenanceWindow | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<MaintenanceWindow | null>(null)

  const blocked =
    data?.forbidden ?? (error ? (error instanceof Error ? error.message : t("common.loadError")) : null)
  const items = data?.items ?? []

  const columns = useMemo<ColumnDef<DataGridFeatures, MaintenanceWindow>[]>(
    () => [
      {
        accessorKey: "name",
        id: "name",
        header: ({ column }) => <DataGridColumnHeader title={t("alertPolicy.window.fieldName")} column={column} />,
        cell: ({ row }) => (
          <div className="flex min-w-0 items-center gap-3">
            <TileIcon>
              <CalendarClockIcon className="size-4" aria-hidden="true" />
            </TileIcon>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-sm font-medium text-foreground">{row.original.name}</span>
              <span className="truncate text-xs text-muted-foreground" title={matcherSummary(row.original.matcher, t)}>
                {matcherSummary(row.original.matcher, t)}
              </span>
            </div>
          </div>
        ),
        enableSorting: true,
        size: 300,
        minSize: 220,
        meta: {
          headerTitle: t("alertPolicy.window.fieldName"),
          headerClassName: "ps-(--frame-panel-header-px)",
          cellClassName: "ps-(--frame-panel-px)",
          skeleton: <Skeleton className="h-4 w-40" />,
        },
      },
      {
        id: "schedule",
        accessorFn: (row) => scheduleText(row),
        header: ({ column }) => <DataGridColumnHeader title={t("alertPolicy.window.colSchedule")} column={column} />,
        cell: ({ row }) => <span className="text-sm tabular-nums">{scheduleText(row.original)}</span>,
        enableSorting: false,
        size: 260,
        meta: { headerTitle: t("alertPolicy.window.colSchedule"), skeleton: <Skeleton className="h-4 w-40" /> },
      },
      {
        id: "state",
        accessorFn: (row) => (row.activeNow ? 1 : 0),
        header: ({ column }) => <DataGridColumnHeader title={t("alertPolicy.colState")} column={column} />,
        cell: ({ row }) =>
          !row.original.enabled ? (
            <Badge variant="outline">{t("common.disabled")}</Badge>
          ) : row.original.activeNow ? (
            <Badge variant="warning-light">{t("alertPolicy.activeNow")}</Badge>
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
        accessorKey: "enabled",
        id: "enabled",
        header: ({ column }) => <DataGridColumnHeader title={t("common.enabled")} column={column} />,
        cell: ({ row }) => {
          const item = row.original
          return (
            <Switch
              checked={item.enabled}
              disabled={!canManage || save.isPending}
              aria-label={`${item.enabled ? t("common.disable") : t("common.enable")} ${item.name}`}
              onCheckedChange={(checked) =>
                save.mutate(
                  { id: item.id, enabled: checked === true },
                  {
                    onSuccess: () => toast.success(t("common.updated")),
                    onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
                  }
                )
              }
            />
          )
        },
        enableSorting: true,
        size: 90,
        meta: { headerTitle: t("common.enabled"), skeleton: <Skeleton className="h-5 w-9 rounded-full" /> },
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) =>
          canManage ? (
            <div className="flex justify-end gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("common.edit")}
                onClick={() => {
                  setEditing(row.original)
                  setEditorOpen(true)
                }}
              >
                <PencilIcon aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("common.delete")}
                onClick={() => setDeleteTarget(row.original)}
              >
                <Trash2Icon aria-hidden="true" />
              </Button>
            </div>
          ) : null,
        enableSorting: false,
        enableHiding: false,
        enableResizing: false,
        size: 100,
        meta: {
          headerClassName: "pe-(--frame-panel-header-px)",
          cellClassName: "pe-(--frame-panel-px)",
          skeleton: <Skeleton className="ms-auto size-7 rounded" />,
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, save, canManage]
  )

  return (
    <>
      <SettingsGrid
        title={t("alertPolicy.window.title")}
        description={t("alertPolicy.window.subtitle")}
        action={
          canManage && !blocked ? (
            <Button
              type="button"
              onClick={() => {
                setEditing(null)
                setEditorOpen(true)
              }}
            >
              <PlusIcon aria-hidden="true" />
              {t("alertPolicy.window.new")}
            </Button>
          ) : null
        }
        columns={columns}
        rows={items}
        isLoading={isLoading}
        blocked={blocked ?? undefined}
        emptyMessage={
          <span className="inline-flex flex-col items-center gap-1">
            <span>{t("alertPolicy.window.empty")}</span>
            <span className="text-xs">{t("alertPolicy.window.emptyHint")}</span>
          </span>
        }
        initialSorting={[{ id: "name", desc: false }]}
        getRowId={(row) => row.id}
      />

      <WindowEditorSheet
        open={editorOpen}
        onOpenChange={(next) => {
          setEditorOpen(next)
          if (!next) setEditing(null)
        }}
        source={editing}
      />

      <DeleteConfirm
        name={deleteTarget?.name ?? null}
        description={deleteTarget ? t("alertPolicy.window.deleteDesc", deleteTarget.name) : null}
        pending={remove.isPending}
        onOpenChange={(next) => {
          if (!next) setDeleteTarget(null)
        }}
        onConfirm={() => {
          if (!deleteTarget) return
          remove.mutate(deleteTarget.id, {
            onSuccess: () => {
              toast.success(t("common.deleted"))
              setDeleteTarget(null)
            },
            onError: (e) => toast.error(e instanceof Error ? e.message : t("common.deleteFailed")),
          })
        }}
      />
    </>
  )
}

function WindowEditorSheet({
  open,
  onOpenChange,
  source,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  source: MaintenanceWindow | null
}) {
  const { t } = useLanguage()
  const save = useSaveMaintenanceWindow()
  const { errors, validate, clearError, resetErrors } = useFormErrors()

  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [kind, setKind] = useState<"once" | "weekly">("once")
  const [startsAt, setStartsAt] = useState("")
  const [endsAt, setEndsAt] = useState("")
  const [days, setDays] = useState<number[]>([0])
  const [startTime, setStartTime] = useState("02:00")
  const [endTime, setEndTime] = useState("04:00")
  const [timezone, setTimezone] = useState(DISPLAY_TIMEZONE)
  const [enabled, setEnabled] = useState(true)
  const [includeSecurity, setIncludeSecurity] = useState(false)
  const [matcher, setMatcher] = useState<MatcherDraft>(draftFromMatcher(null))
  const { gate, checking, dialog } = usePreviewGate()

  // 打开时按目标灌一次表单（同 recurring 的 loadedId 写法，不用 effect）
  const [loadedId, setLoadedId] = useState<string | null>(null)
  const targetId = source?.id ?? "__new__"
  if (open && loadedId !== targetId) {
    setLoadedId(targetId)
    setName(source?.name ?? "")
    setDescription(source?.description ?? "")
    setKind(source?.recurrence ? "weekly" : "once")
    setStartsAt(source ? toLocalInput(source.startsAt) : toLocalInput(new Date().toISOString()))
    setEndsAt(source?.endsAt ? toLocalInput(source.endsAt) : "")
    setDays(source?.recurrence?.days ?? [0])
    setStartTime(source?.recurrence?.startTime ?? "02:00")
    setEndTime(source?.recurrence?.endTime ?? "04:00")
    setTimezone(source?.timezone ?? DISPLAY_TIMEZONE)
    setEnabled(source?.enabled ?? true)
    setIncludeSecurity(source?.includeSecurity ?? false)
    setMatcher(draftFromMatcher(source?.matcher))
    resetErrors()
  }

  const rules = {
    "mw-name": () => (name.trim() ? undefined : t("validation.nameRequired")),
    "mw-start": () => (startsAt ? undefined : t("validation.required")),
    "mw-end": () =>
      kind === "once" && !endsAt
        ? t("validation.required")
        : endsAt && startsAt && endsAt <= startsAt
          ? t("alertPolicy.window.endBeforeStart")
          : undefined,
    "mw-days": () => (kind === "weekly" && days.length === 0 ? t("validation.required") : undefined),
    "mw-matcher": () =>
      isDraftEmpty(matcher)
        ? t("alertPolicy.matcher.required")
        : draftHasBroadPattern(matcher)
          ? t("alertPolicy.matcher.tooBroad")
          : undefined,
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || save.isPending || checking) return
    const m = matcherFromDraft(matcher)
    gate(m, includeSecurity, (estimate) => doSave(m, estimate))
  }

  function doSave(m: AlertMatcher, estimate: MatcherPreview | null) {
    save.mutate(
      {
        id: source?.id,
        name: name.trim(),
        description: description.trim() || null,
        enabled,
        includeSecurity,
        matcher: m,
        startsAt: fromLocalInput(startsAt),
        endsAt: endsAt ? fromLocalInput(endsAt) : null,
        recurrence: kind === "weekly" ? { days: [...days].sort(), startTime, endTime } : null,
        timezone: timezone.trim() || DISPLAY_TIMEZONE,
      },
      {
        onSuccess: () => {
          toast.success(t("common.updated"), { description: previewToast(t, estimate) })
          setLoadedId(null)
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
        if (!next) setLoadedId(null)
        onOpenChange(next)
      }}
      title={source ? t("alertPolicy.window.dialogEdit") : t("alertPolicy.window.dialogCreate")}
      description={t("alertPolicy.window.subtitle")}
      formId="maintenance-window-form"
      onSubmit={handleSubmit}
      pending={save.isPending || checking}
    >
      <Field className="gap-1.5">
        <FieldLabel htmlFor="mw-name">{t("alertPolicy.window.fieldName")}</FieldLabel>
        <Input
          id="mw-name"
          value={name}
          maxLength={120}
          aria-invalid={Boolean(errors["mw-name"])}
          onChange={(e) => {
            setName(e.target.value)
            clearError("mw-name")
          }}
        />
        <FieldError>{errors["mw-name"]}</FieldError>
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="mw-description">{t("alertPolicy.window.fieldDescription")}</FieldLabel>
        <Textarea id="mw-description" rows={2} maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>

      <Field className="gap-1.5">
        <FieldLabel>{t("alertPolicy.window.fieldKind")}</FieldLabel>
        <ToggleGroup
          multiple={false}
          value={[kind]}
          variant="outline"
          onValueChange={(v) => {
            if (v.length > 0) setKind(v[0] as "once" | "weekly")
          }}
          aria-label={t("alertPolicy.window.fieldKind")}
        >
          <ToggleGroupItem value="once">{t("alertPolicy.window.kindOnce")}</ToggleGroupItem>
          <ToggleGroupItem value="weekly">{t("alertPolicy.window.kindWeekly")}</ToggleGroupItem>
        </ToggleGroup>
      </Field>

      {kind === "weekly" ? (
        <>
          <Field className="gap-1.5">
            <FieldLabel>{t("alertPolicy.window.fieldDays")}</FieldLabel>
            <div className="flex flex-wrap gap-3">
              {WEEKDAYS.map((d) => (
                <div key={d} className="flex items-center gap-1.5">
                  <Checkbox
                    id={`mw-day-${d}`}
                    checked={days.includes(d)}
                    onCheckedChange={(checked) => {
                      setDays((cur) => (checked === true ? [...new Set([...cur, d])] : cur.filter((x) => x !== d)))
                      clearError("mw-days")
                    }}
                  />
                  <Label htmlFor={`mw-day-${d}`} className="font-normal">
                    {t(`alertPolicy.weekday.${d}`)}
                  </Label>
                </div>
              ))}
            </div>
            <FieldError>{errors["mw-days"]}</FieldError>
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field className="gap-1.5">
              <FieldLabel htmlFor="mw-start-time">{t("alertPolicy.window.fieldStartTime")}</FieldLabel>
              <Input id="mw-start-time" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
            </Field>
            <Field className="gap-1.5">
              <FieldLabel htmlFor="mw-end-time">{t("alertPolicy.window.fieldEndTime")}</FieldLabel>
              <Input id="mw-end-time" type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} />
            </Field>
            <Field className="gap-1.5">
              <FieldLabel htmlFor="mw-timezone">{t("alertPolicy.window.fieldTimezone")}</FieldLabel>
              <Input id="mw-timezone" value={timezone} maxLength={60} onChange={(e) => setTimezone(e.target.value)} />
            </Field>
          </div>
          <FieldDescription>{t("alertPolicy.window.weeklyHint")}</FieldDescription>
        </>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field className="gap-1.5">
          <FieldLabel htmlFor="mw-start">
            {kind === "weekly" ? t("alertPolicy.window.fieldEffectiveFrom") : t("alertPolicy.window.fieldStartsAt")}
          </FieldLabel>
          <Input
            id="mw-start"
            type="datetime-local"
            value={startsAt}
            aria-invalid={Boolean(errors["mw-start"])}
            onChange={(e) => {
              setStartsAt(e.target.value)
              clearError("mw-start")
            }}
          />
          <FieldError>{errors["mw-start"]}</FieldError>
        </Field>
        <Field className="gap-1.5">
          <FieldLabel htmlFor="mw-end">
            {kind === "weekly" ? t("alertPolicy.window.fieldEffectiveUntil") : t("alertPolicy.window.fieldEndsAt")}
          </FieldLabel>
          <Input
            id="mw-end"
            type="datetime-local"
            value={endsAt}
            aria-invalid={Boolean(errors["mw-end"])}
            onChange={(e) => {
              setEndsAt(e.target.value)
              clearError("mw-end")
            }}
          />
          <FieldError>{errors["mw-end"]}</FieldError>
        </Field>
      </div>
      <FieldDescription>{t("alertPolicy.window.timeHint", DISPLAY_TIMEZONE)}</FieldDescription>

      <MatcherFields
        idPrefix="mw"
        value={matcher}
        onChange={(next) => {
          setMatcher(next)
          clearError("mw-matcher")
        }}
        error={errors["mw-matcher"]}
      />

      <Field className="gap-1.5">
        <Field orientation="horizontal" className="items-center gap-2">
          <Checkbox
            id="mw-include-security"
            checked={includeSecurity}
            onCheckedChange={(checked) => setIncludeSecurity(checked === true)}
          />
          <FieldLabel htmlFor="mw-include-security" className="font-normal">
            {t("alertPolicy.includeSecurity")}
          </FieldLabel>
        </Field>
        <FieldDescription>{t("alertPolicy.includeSecurityHint")}</FieldDescription>
      </Field>

      <Field orientation="horizontal" className="items-center gap-2">
        <Switch id="mw-enabled" checked={enabled} onCheckedChange={(checked) => setEnabled(checked === true)} />
        <FieldLabel htmlFor="mw-enabled" className="font-normal">
          {t("common.enabled")}
        </FieldLabel>
      </Field>
      {dialog}
    </EditorSheet>
  )
}
