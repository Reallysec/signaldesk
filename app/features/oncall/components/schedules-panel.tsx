// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 值班表：列表 + 新建 / 编辑抽屉（层、轮换、参与者顺序、时区、呼叫配置）。
 * 外壳与列写法照 automation/alert-policies/maintenance-windows-panel.tsx
 * （SettingsGrid + EditorSheet + DeleteConfirm）。
 *
 * 层的顺序就是呼叫顺序（第 1 层 = 一线），level 由顺序生成，不单独填；
 * 参与者的选择顺序就是轮换顺序。层 ID 只在新建时生成一次：覆盖与交接单按它挂。
 */

import { useMemo, useState, type FormEvent } from "react"
import { type ColumnDef } from "@tanstack/react-table"
import { toast } from "sonner"
import { ArrowDownIcon, ArrowUpIcon, CalendarRangeIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react"

import { Badge } from "@/components/reui/badge"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxValue,
  useComboboxAnchor,
} from "@/components/ui/combobox"
import { Field, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useLanguage } from "@/context/language-provider"
import { DISPLAY_TIMEZONE, formatDateTime, useDateLocale } from "@/features/shared/date-time"
import { TileIcon } from "@/features/shared/tile-icon"
import { useFormErrors } from "@/features/shared/use-form-errors"
import { DeleteConfirm, EditorSheet } from "@/features/settings/components/settings-dialogs"
import { SettingsGrid } from "@/features/settings/components/settings-grid"
import { useUserGroups } from "@/features/team/api"
import { useAssignableUsers } from "@/features/tickets/api"

import {
  PAGE_PRIORITIES,
  ROTATION_TYPES,
  useDeleteSchedule,
  useSaveSchedule,
  useSchedules,
  type Listed,
  type OnCallLayer,
  type OnCallSchedule,
  type PagingConfig,
  type RotationType,
} from "../api"
import { describeRotation, levelLabel } from "../labels"

const NONE = "none"
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const
const MAX_LAYERS = 5

interface LayerForm {
  id: string
  name: string
  type: RotationType
  startDate: string
  handoffTime: string
  handoffWeekday: number
  shiftHours: string
  participants: string[]
}

function newLayerId(): string {
  return `layer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

function todayIn(tz: string): string {
  try {
    return new Date().toLocaleDateString("sv-SE", { timeZone: tz })
  } catch {
    return new Date().toISOString().slice(0, 10)
  }
}

function newLayer(index: number, tz: string, t: (k: string) => string): LayerForm {
  return {
    id: newLayerId(),
    name: levelLabel(index + 1, t),
    type: "DAILY",
    startDate: todayIn(tz),
    handoffTime: "08:00",
    handoffWeekday: 1,
    shiftHours: "12",
    participants: [],
  }
}

function layerToForm(l: OnCallLayer): LayerForm {
  return {
    id: l.id,
    name: l.name,
    type: l.rotation.type,
    startDate: l.rotation.startDate,
    handoffTime: l.rotation.handoffTime,
    handoffWeekday: l.rotation.handoffWeekday ?? 1,
    shiftHours: String(l.rotation.shiftHours ?? 12),
    participants: l.participants,
  }
}

function formToLayer(f: LayerForm, index: number): OnCallLayer {
  return {
    id: f.id,
    name: f.name.trim(),
    level: index + 1,
    participants: f.participants,
    rotation: {
      type: f.type,
      startDate: f.startDate,
      handoffTime: f.handoffTime,
      ...(f.type === "WEEKLY" ? { handoffWeekday: f.handoffWeekday } : {}),
      ...(f.type === "CUSTOM" ? { shiftHours: Number(f.shiftHours) } : {}),
    },
  }
}

const DEFAULT_PAGING: PagingConfig = {
  enabled: true,
  priorities: ["P1", "P2"],
  ackTimeoutMinutes: 10,
  repeats: 1,
  channels: { inApp: true, email: true, telegram: true },
}

export function SchedulesPanel({
  canManage,
  initialData,
}: {
  canManage: boolean
  initialData?: Listed<OnCallSchedule>
}) {
  const { t } = useLanguage()
  const { data, isLoading, error } = useSchedules(initialData)
  const remove = useDeleteSchedule()
  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<OnCallSchedule | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<OnCallSchedule | null>(null)

  const blocked = data?.forbidden ?? (error ? (error instanceof Error ? error.message : t("common.loadError")) : null)
  const items = data?.items ?? []

  const columns = useMemo<ColumnDef<DataGridFeatures, OnCallSchedule>[]>(
    () => [
      {
        accessorKey: "name",
        id: "name",
        header: ({ column }) => <DataGridColumnHeader title={t("oncall.schedule.fieldName")} column={column} />,
        cell: ({ row }) => (
          <div className="flex min-w-0 items-center gap-3">
            <TileIcon>
              <CalendarRangeIcon className="size-4" aria-hidden="true" />
            </TileIcon>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="flex items-center gap-2 truncate text-sm font-medium text-foreground">
                {row.original.name}
                {row.original.isDutyManager ? <Badge variant="primary-light" size="sm">{t("oncall.dutyManager")}</Badge> : null}
                {row.original.upcoming ? <Badge variant="info-light" size="sm">{t("oncall.schedule.upcomingBadge")}</Badge> : null}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {(row.original.groupName ?? t("oncall.schedule.wholeTenant")) + ` · ${row.original.timezone}`}
              </span>
            </div>
          </div>
        ),
        enableSorting: true,
        size: 280,
        minSize: 220,
        meta: {
          headerTitle: t("oncall.schedule.fieldName"),
          headerClassName: "ps-(--frame-panel-header-px)",
          cellClassName: "ps-(--frame-panel-px)",
          skeleton: <Skeleton className="h-4 w-40" />,
        },
      },
      {
        id: "layers",
        header: ({ column }) => <DataGridColumnHeader title={t("oncall.schedule.colLayers")} column={column} />,
        cell: ({ row }) => (
          <div className="flex flex-col gap-0.5 text-xs">
            {row.original.layers.map((l) => (
              <span key={l.id} className="truncate">
                <span className="text-muted-foreground">{levelLabel(l.level, t)}</span> {describeRotation(l, t)}
              </span>
            ))}
          </div>
        ),
        enableSorting: false,
        size: 240,
        meta: { headerTitle: t("oncall.schedule.colLayers"), skeleton: <Skeleton className="h-4 w-32" /> },
      },
      {
        id: "current",
        header: ({ column }) => <DataGridColumnHeader title={t("oncall.schedule.colCurrent")} column={column} />,
        cell: ({ row }) => (
          <div className="flex flex-col gap-0.5 text-sm">
            {row.original.current.map((c) => (
              <span key={c.layerId} className={c.userId && c.available ? "" : "text-warning-foreground dark:text-warning"}>
                {c.userId && c.available ? c.userName : t("oncall.now.nobody")}
              </span>
            ))}
          </div>
        ),
        enableSorting: false,
        size: 160,
        meta: { headerTitle: t("oncall.schedule.colCurrent"), skeleton: <Skeleton className="h-4 w-20" /> },
      },
      {
        id: "paging",
        header: ({ column }) => <DataGridColumnHeader title={t("oncall.schedule.colPaging")} column={column} />,
        cell: ({ row }) =>
          row.original.paging.enabled && !row.original.isDutyManager ? (
            <span className="text-xs">
              {row.original.paging.priorities.join(" / ")} · {t("oncall.schedule.ackIn", String(row.original.paging.ackTimeoutMinutes))}
            </span>
          ) : (
            <Badge variant="outline">{t("common.disabled")}</Badge>
          ),
        enableSorting: false,
        size: 160,
        meta: { headerTitle: t("oncall.schedule.colPaging"), skeleton: <Skeleton className="h-4 w-24" /> },
      },
      {
        id: "state",
        accessorFn: (row) => (row.isActive ? 1 : 0),
        header: ({ column }) => <DataGridColumnHeader title={t("alertPolicy.colState")} column={column} />,
        cell: ({ row }) =>
          row.original.isActive ? <Badge variant="success-light">{t("common.enabled")}</Badge> : <Badge variant="outline">{t("common.disabled")}</Badge>,
        enableSorting: true,
        size: 90,
        meta: { headerTitle: t("alertPolicy.colState"), skeleton: <Skeleton className="h-5 w-14 rounded-sm" /> },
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
              <Button type="button" variant="ghost" size="icon" aria-label={t("common.delete")} onClick={() => setDeleteTarget(row.original)}>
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
    [t, canManage]
  )

  return (
    <>
      <SettingsGrid
        title={t("oncall.schedule.title")}
        description={t("oncall.schedule.subtitle")}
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
              {t("oncall.schedule.new")}
            </Button>
          ) : null
        }
        columns={columns}
        rows={items}
        isLoading={isLoading}
        blocked={blocked ?? undefined}
        emptyMessage={
          <span className="inline-flex flex-col items-center gap-1">
            <span>{t("oncall.schedule.empty")}</span>
            <span className="text-xs">{t("oncall.schedule.emptyHint")}</span>
          </span>
        }
        initialSorting={[{ id: "name", desc: false }]}
        getRowId={(row) => row.id}
      />

      <ScheduleEditorSheet
        open={editorOpen}
        onOpenChange={(next) => {
          setEditorOpen(next)
          if (!next) setEditing(null)
        }}
        source={editing}
      />

      <DeleteConfirm
        name={deleteTarget?.name ?? null}
        description={deleteTarget ? t("oncall.schedule.deleteDesc", deleteTarget.name) : null}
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

function ScheduleEditorSheet({
  open,
  onOpenChange,
  source,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  source: OnCallSchedule | null
}) {
  const { t } = useLanguage()
  const save = useSaveSchedule()
  const dateLocale = useDateLocale()
  const { errors, validate, clearError, resetErrors } = useFormErrors()
  const { data: users = [] } = useAssignableUsers()
  const { data: groupsResult } = useUserGroups(true)
  const groups = useMemo(() => (groupsResult?.groups ?? []).filter((g) => g.isActive).map((g) => g.name), [groupsResult])
  const userName = useMemo(() => new Map(users.map((u) => [u.id, u.name])), [users])

  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [timezone, setTimezone] = useState(DISPLAY_TIMEZONE)
  const [groupName, setGroupName] = useState<string>(NONE)
  const [isDutyManager, setIsDutyManager] = useState(false)
  const [handoverEnabled, setHandoverEnabled] = useState(true)
  const [isActive, setIsActive] = useState(true)
  const [paging, setPaging] = useState<PagingConfig>(DEFAULT_PAGING)
  const [layers, setLayers] = useState<LayerForm[]>([])
  const [effective, setEffective] = useState<"NEXT_HANDOFF" | "NOW">("NEXT_HANDOFF")

  const [loadedId, setLoadedId] = useState<string | null>(null)
  const targetId = source?.id ?? "__new__"
  if (open && loadedId !== targetId) {
    setLoadedId(targetId)
    // 编辑从最新的一版开始：有未生效的新版就接着改它
    const tz = source?.upcoming?.timezone ?? source?.timezone ?? DISPLAY_TIMEZONE
    setName(source?.name ?? "")
    setDescription(source?.description ?? "")
    setTimezone(tz)
    setGroupName(source?.groupName ?? NONE)
    setIsDutyManager(source?.isDutyManager ?? false)
    setHandoverEnabled(source?.handoverEnabled ?? true)
    setIsActive(source?.isActive ?? true)
    setPaging(source?.paging ?? DEFAULT_PAGING)
    setLayers(source ? (source.upcoming?.layers ?? source.layers).map(layerToForm) : [newLayer(0, tz, t)])
    setEffective("NEXT_HANDOFF")
    resetErrors()
  }

  const updateLayer = (i: number, patch: Partial<LayerForm>) => setLayers((cur) => cur.map((l, idx) => (idx === i ? { ...l, ...patch } : l)))
  const moveLayer = (i: number, delta: number) =>
    setLayers((cur) => {
      const j = i + delta
      if (j < 0 || j >= cur.length) return cur
      const next = [...cur]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })

  const rules: Record<string, () => string | undefined> = {
    "oc-name": () => (name.trim() ? undefined : t("validation.nameRequired")),
    "oc-timezone": () => {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: timezone.trim() })
        return undefined
      } catch {
        return t("oncall.schedule.timezoneInvalid")
      }
    },
    "oc-timeout": () => (paging.ackTimeoutMinutes >= 1 && paging.ackTimeoutMinutes <= 120 ? undefined : t("oncall.schedule.timeoutInvalid")),
  }
  layers.forEach((l, i) => {
    rules[`oc-layer-${i}-name`] = () => (l.name.trim() ? undefined : t("validation.nameRequired"))
    rules[`oc-layer-${i}-start`] = () => (/^\d{4}-\d{2}-\d{2}$/.test(l.startDate) ? undefined : t("validation.required"))
    if (l.type === "CUSTOM") {
      rules[`oc-layer-${i}-hours`] = () =>
        /^\d+$/.test(l.shiftHours) && Number(l.shiftHours) >= 2 && Number(l.shiftHours) <= 336 ? undefined : t("oncall.schedule.hoursInvalid")
    }
  })

  // 层与时区改了才发：发出去就是一个新版本（默认下一交接时刻生效），没改的保存不该凭空多一版
  const baseLayers = source ? (source.upcoming?.layers ?? source.layers) : []
  const baseTz = source ? (source.upcoming?.timezone ?? source.timezone) : ""
  const nextLayers = layers.map(formToLayer)
  const layersChanged = !source || JSON.stringify(nextLayers) !== JSON.stringify(baseLayers.map((l, i) => formToLayer(layerToForm(l), i)))
  const tzChanged = !source || timezone.trim() !== baseTz
  const rotationChange =
    layersChanged || tzChanged
      ? { timezone: timezone.trim(), layers: nextLayers, ...(source ? { effective } : {}) }
      : {}

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || save.isPending) return
    save.mutate(
      {
        id: source?.id,
        name: name.trim(),
        description: description.trim() || null,
        ...rotationChange,
        groupName: groupName === NONE ? null : groupName,
        isDutyManager,
        handoverEnabled,
        isActive,
        paging,
      },
      {
        onSuccess: () => {
          toast.success(t("common.updated"))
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
      title={source ? t("oncall.schedule.dialogEdit") : t("oncall.schedule.dialogCreate")}
      description={t("oncall.schedule.subtitle")}
      formId="oncall-schedule-form"
      onSubmit={handleSubmit}
      pending={save.isPending}
    >
      <Field className="gap-1.5">
        <FieldLabel htmlFor="oc-name">{t("oncall.schedule.fieldName")}</FieldLabel>
        <Input
          id="oc-name"
          value={name}
          maxLength={100}
          aria-invalid={Boolean(errors["oc-name"])}
          onChange={(e) => {
            setName(e.target.value)
            clearError("oc-name")
          }}
        />
        <FieldError>{errors["oc-name"]}</FieldError>
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="oc-description">{t("oncall.schedule.fieldDescription")}</FieldLabel>
        <Textarea id="oc-description" rows={2} maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field className="gap-1.5">
          <FieldLabel htmlFor="oc-group">{t("oncall.schedule.fieldGroup")}</FieldLabel>
          <Select value={groupName} onValueChange={(next) => next && setGroupName(next)}>
            <SelectTrigger id="oc-group">
              <SelectValue>{groupName === NONE ? t("oncall.schedule.wholeTenant") : groupName}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>{t("oncall.schedule.wholeTenant")}</SelectItem>
              {groups.map((g) => (
                <SelectItem key={g} value={g}>
                  {g}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field className="gap-1.5">
          <FieldLabel htmlFor="oc-timezone">{t("oncall.schedule.fieldTimezone")}</FieldLabel>
          <Input
            id="oc-timezone"
            value={timezone}
            maxLength={64}
            aria-invalid={Boolean(errors["oc-timezone"])}
            onChange={(e) => {
              setTimezone(e.target.value)
              clearError("oc-timezone")
            }}
          />
          <FieldError>{errors["oc-timezone"]}</FieldError>
        </Field>
      </div>
      <FieldDescription className="m-0">{t("oncall.schedule.groupHint")}</FieldDescription>

      <Field orientation="horizontal" className="items-center gap-2">
        <Switch id="oc-duty" checked={isDutyManager} onCheckedChange={(c) => setIsDutyManager(c === true)} />
        <FieldLabel htmlFor="oc-duty" className="font-normal">
          {t("oncall.schedule.fieldDutyManager")}
        </FieldLabel>
      </Field>
      <FieldDescription className="m-0">{t("oncall.schedule.dutyManagerHint")}</FieldDescription>

      {/* ---- 层 ---- */}
      <FieldSet className="gap-3">
        <div className="flex items-center justify-between gap-2">
          <FieldLegend variant="label" className="m-0">
            {t("oncall.schedule.layers")}
          </FieldLegend>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={layers.length >= MAX_LAYERS}
            onClick={() => setLayers((cur) => [...cur, newLayer(cur.length, timezone, t)])}
          >
            <PlusIcon aria-hidden="true" />
            {t("oncall.schedule.addLayer")}
          </Button>
        </div>
        <FieldDescription className="m-0">{t("oncall.schedule.layersHint")}</FieldDescription>
        {source?.upcoming ? (
          <FieldDescription className="m-0">{t("oncall.schedule.upcomingHint", formatDateTime(source.upcoming.effectiveFrom, dateLocale))}</FieldDescription>
        ) : null}
        {source && (layersChanged || tzChanged) ? (
          <Field className="gap-1.5">
            <FieldLabel>{t("oncall.schedule.effective")}</FieldLabel>
            <ToggleGroup
              multiple={false}
              value={[effective]}
              variant="outline"
              onValueChange={(v) => {
                if (v.length > 0) setEffective(v[0] as "NEXT_HANDOFF" | "NOW")
              }}
              aria-label={t("oncall.schedule.effective")}
            >
              <ToggleGroupItem value="NEXT_HANDOFF">{t("oncall.schedule.effectiveNext")}</ToggleGroupItem>
              <ToggleGroupItem value="NOW">{t("oncall.schedule.effectiveNow")}</ToggleGroupItem>
            </ToggleGroup>
            <FieldDescription className="m-0">{effective === "NOW" ? t("oncall.schedule.effectiveNowHint") : t("oncall.schedule.effectiveNextHint")}</FieldDescription>
          </Field>
        ) : null}
        {layers.length === 0 ? <p className="text-sm text-muted-foreground">{t("oncall.schedule.noLayers")}</p> : null}
        {layers.map((l, i) => {
          const p = `oc-layer-${i}`
          return (
            <div key={l.id} className="flex flex-col gap-3 rounded-lg border p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-sm font-medium text-foreground">
                  {levelLabel(i + 1, t)}
                </span>
                <div className="flex items-center gap-1">
                  <Button type="button" variant="ghost" size="icon" aria-label={t("slaEsc.moveUp")} disabled={i === 0} onClick={() => moveLayer(i, -1)}>
                    <ArrowUpIcon aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("slaEsc.moveDown")}
                    disabled={i === layers.length - 1}
                    onClick={() => moveLayer(i, 1)}
                  >
                    <ArrowDownIcon aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("common.delete")}
                    onClick={() => setLayers((cur) => cur.filter((_, idx) => idx !== i))}
                  >
                    <Trash2Icon aria-hidden="true" />
                  </Button>
                </div>
              </div>

              <Field className="gap-1.5">
                <FieldLabel htmlFor={`${p}-name`}>{t("oncall.schedule.layerName")}</FieldLabel>
                <Input
                  id={`${p}-name`}
                  value={l.name}
                  maxLength={60}
                  aria-invalid={Boolean(errors[`${p}-name`])}
                  onChange={(e) => {
                    updateLayer(i, { name: e.target.value })
                    clearError(`${p}-name`)
                  }}
                />
                <FieldError>{errors[`${p}-name`]}</FieldError>
              </Field>

              <Field className="gap-1.5">
                <FieldLabel>{t("oncall.schedule.rotationType")}</FieldLabel>
                <ToggleGroup
                  multiple={false}
                  value={[l.type]}
                  variant="outline"
                  onValueChange={(v) => {
                    if (v.length > 0) updateLayer(i, { type: v[0] as RotationType })
                  }}
                  aria-label={t("oncall.schedule.rotationType")}
                >
                  {ROTATION_TYPES.map((rt) => (
                    <ToggleGroupItem key={rt} value={rt}>
                      {t(`oncall.rotation.${rt}`)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </Field>

              <div className="grid gap-3 sm:grid-cols-3">
                <Field className="gap-1.5">
                  <FieldLabel htmlFor={`${p}-start`}>{t("oncall.schedule.startDate")}</FieldLabel>
                  <Input
                    id={`${p}-start`}
                    type="date"
                    value={l.startDate}
                    aria-invalid={Boolean(errors[`${p}-start`])}
                    onChange={(e) => {
                      updateLayer(i, { startDate: e.target.value })
                      clearError(`${p}-start`)
                    }}
                  />
                  <FieldError>{errors[`${p}-start`]}</FieldError>
                </Field>
                <Field className="gap-1.5">
                  <FieldLabel htmlFor={`${p}-time`}>{t("oncall.schedule.handoffTime")}</FieldLabel>
                  <Input id={`${p}-time`} type="time" value={l.handoffTime} onChange={(e) => e.target.value && updateLayer(i, { handoffTime: e.target.value })} />
                </Field>
                {l.type === "WEEKLY" ? (
                  <Field className="gap-1.5">
                    <FieldLabel htmlFor={`${p}-weekday`}>{t("oncall.schedule.handoffWeekday")}</FieldLabel>
                    <Select value={String(l.handoffWeekday)} onValueChange={(next) => next && updateLayer(i, { handoffWeekday: Number(next) })}>
                      <SelectTrigger id={`${p}-weekday`}>
                        <SelectValue>{t(`oncall.weekday.${l.handoffWeekday}`)}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {WEEKDAYS.map((d) => (
                          <SelectItem key={d} value={String(d)}>
                            {t(`oncall.weekday.${d}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                ) : l.type === "CUSTOM" ? (
                  <Field className="gap-1.5">
                    <FieldLabel htmlFor={`${p}-hours`}>{t("oncall.schedule.shiftHours")}</FieldLabel>
                    <Input
                      id={`${p}-hours`}
                      inputMode="numeric"
                      value={l.shiftHours}
                      aria-invalid={Boolean(errors[`${p}-hours`])}
                      onChange={(e) => {
                        updateLayer(i, { shiftHours: e.target.value })
                        clearError(`${p}-hours`)
                      }}
                    />
                    <FieldError>{errors[`${p}-hours`]}</FieldError>
                  </Field>
                ) : null}
              </div>

              <ParticipantsPick
                id={`${p}-participants`}
                label={t("oncall.schedule.participants")}
                items={users.map((u) => u.id)}
                value={l.participants}
                labelOf={(id) => userName.get(id) ?? id}
                emptyText={t("slaEsc.noUsers")}
                onChange={(v) => updateLayer(i, { participants: v })}
              />
              <FieldDescription className="m-0">
                {l.participants.length > 1
                  ? t("oncall.schedule.orderHint", l.participants.map((id) => userName.get(id) ?? id).join(" → "))
                  : t("oncall.schedule.participantsHint")}
              </FieldDescription>
            </div>
          )
        })}
      </FieldSet>

      {/* ---- 呼叫 ---- */}
      <FieldSet className="gap-3">
        <FieldLegend variant="label" className="m-0">
          {t("oncall.schedule.paging")}
        </FieldLegend>
        <Field orientation="horizontal" className="items-center gap-2">
          <Switch id="oc-paging" checked={paging.enabled} onCheckedChange={(c) => setPaging({ ...paging, enabled: c === true })} />
          <FieldLabel htmlFor="oc-paging" className="font-normal">
            {t("oncall.schedule.pagingEnabled")}
          </FieldLabel>
        </Field>
        <FieldDescription className="m-0">{t("oncall.schedule.pagingHint")}</FieldDescription>
        <Field className="gap-1.5">
          <FieldLabel>{t("oncall.schedule.priorities")}</FieldLabel>
          <div className="flex flex-wrap gap-3">
            {PAGE_PRIORITIES.map((pr) => (
              <div key={pr} className="flex items-center gap-1.5">
                <Checkbox
                  id={`oc-pr-${pr}`}
                  checked={paging.priorities.includes(pr)}
                  onCheckedChange={(c) =>
                    setPaging({
                      ...paging,
                      priorities: c === true ? [...new Set([...paging.priorities, pr])] : paging.priorities.filter((x) => x !== pr),
                    })
                  }
                />
                <Label htmlFor={`oc-pr-${pr}`} className="font-normal">
                  {pr}
                </Label>
              </div>
            ))}
          </div>
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field className="gap-1.5">
            <FieldLabel htmlFor="oc-timeout">{t("oncall.schedule.ackTimeout")}</FieldLabel>
            <Input
              id="oc-timeout"
              inputMode="numeric"
              value={String(paging.ackTimeoutMinutes)}
              aria-invalid={Boolean(errors["oc-timeout"])}
              onChange={(e) => {
                setPaging({ ...paging, ackTimeoutMinutes: Number(e.target.value.replace(/\D/g, "")) || 0 })
                clearError("oc-timeout")
              }}
            />
            <FieldError>{errors["oc-timeout"]}</FieldError>
          </Field>
          <Field className="gap-1.5">
            <FieldLabel htmlFor="oc-repeats">{t("oncall.schedule.repeats")}</FieldLabel>
            <Select value={String(paging.repeats)} onValueChange={(next) => next && setPaging({ ...paging, repeats: Number(next) })}>
              <SelectTrigger id="oc-repeats">
                <SelectValue>{String(paging.repeats)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {[0, 1, 2, 3, 4, 5].map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {String(n)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
        <Field className="gap-1.5">
          <FieldLabel>{t("oncall.schedule.channels")}</FieldLabel>
          <div className="flex flex-wrap gap-3">
            {(["inApp", "email", "telegram"] as const).map((ch) => (
              <div key={ch} className="flex items-center gap-1.5">
                <Checkbox
                  id={`oc-ch-${ch}`}
                  checked={paging.channels[ch]}
                  onCheckedChange={(c) => setPaging({ ...paging, channels: { ...paging.channels, [ch]: c === true } })}
                />
                <Label htmlFor={`oc-ch-${ch}`} className="font-normal">
                  {t(`oncall.channel.${ch}`)}
                </Label>
              </div>
            ))}
          </div>
          <FieldDescription className="m-0">{t("oncall.schedule.channelsHint")}</FieldDescription>
        </Field>
      </FieldSet>

      <Field orientation="horizontal" className="items-center gap-2">
        <Switch id="oc-handover" checked={handoverEnabled} onCheckedChange={(c) => setHandoverEnabled(c === true)} />
        <FieldLabel htmlFor="oc-handover" className="font-normal">
          {t("oncall.schedule.handoverEnabled")}
        </FieldLabel>
      </Field>
      <Field orientation="horizontal" className="items-center gap-2">
        <Switch id="oc-active" checked={isActive} onCheckedChange={(c) => setIsActive(c === true)} />
        <FieldLabel htmlFor="oc-active" className="font-normal">
          {t("common.enabled")}
        </FieldLabel>
      </Field>
    </EditorSheet>
  )
}

/** 同 automation/sla/escalation-steps-editor.tsx 的 MultiPick：已选的顺序就是轮换顺序 */
function ParticipantsPick({
  id,
  label,
  items,
  value,
  labelOf,
  emptyText,
  onChange,
}: {
  id: string
  label: string
  items: string[]
  value: string[]
  labelOf: (v: string) => string
  emptyText: string
  onChange: (next: string[]) => void
}) {
  const anchor = useComboboxAnchor()
  return (
    <Field className="gap-1.5">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Combobox multiple items={items} value={value} itemToStringLabel={labelOf} onValueChange={(next: string[]) => onChange(next)}>
        <ComboboxChips ref={anchor}>
          <ComboboxValue>
            {(values: string[]) => (
              <>
                {values.map((v) => (
                  <ComboboxChip key={v}>{labelOf(v)}</ComboboxChip>
                ))}
                <ComboboxChipsInput id={id} />
              </>
            )}
          </ComboboxValue>
        </ComboboxChips>
        <ComboboxContent anchor={anchor}>
          <ComboboxEmpty>{emptyText}</ComboboxEmpty>
          <ComboboxList>
            {(item: string) => (
              <ComboboxItem key={item} value={item}>
                {labelOf(item)}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </Field>
  )
}
