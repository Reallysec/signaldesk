// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * SLA 响应规则：旧页 src/features/automation/components/sla-tab.tsx 的移植。
 *
 * 能力逐项对齐：全量列表（优先级、名称、首次响应 / 首次处置 / 解决 / 关闭时限、
 * 启停状态）、新建、编辑（名称、优先级、工作时间与非工作时间各四个时限、三项通知
 * 设置）、启停、删除。旧页行菜单里的「启用 / 停用」改成行 Switch，删除改成
 * DeleteConfirm 二次确认。
 *
 * 外壳是 ReUI block settings-14 的网格（features/settings/components/settings-grid.tsx），
 * 列写法照 features/settings/announcements/announcements-panel.tsx 与
 * features/integrations/templates/templates-panel.tsx。
 *
 * 后端一条规则同时带 businessHoursConfig 与 nonBusinessHoursConfig（都必填），
 * 不是二选一，所以时限列上行是工作时间、下行灰字是非工作时间，抽屉里两组各四格。
 *
 * 计时方式：7x24（按自然时间计时）或工作时间（工作日 + 时段 + 时区）。以前抽屉从不发
 * businessHours，后端兜底周一至周五 09:00-18:00，P1 周六凌晨进来要到周一才开始计时。
 * 7x24 时非工作时间那组时限不会被用到，抽屉里收起，提交时照旧带上（后端必填）。
 */

import { useMemo, useState, type FormEvent } from "react"
import { type ColumnDef } from "@tanstack/react-table"
import { toast } from "sonner"
import { ClockIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
import {
  DataGridTableRowSelect,
  DataGridTableRowSelectAll,
} from "@/components/reui/data-grid/data-grid-table"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { DISPLAY_TIMEZONE } from "@/features/shared/date-time"
import { TileIcon } from "@/features/shared/tile-icon"
import { useFormErrors } from "@/features/shared/use-form-errors"
import { TICKET_PRIORITY_BADGE_VARIANT } from "@/features/tickets/components/ticket-columns"
import type { TicketPriority } from "@/features/tickets/api"
import { DeleteConfirm, EditorSheet } from "@/features/settings/components/settings-dialogs"
import { SettingsGrid } from "@/features/settings/components/settings-grid"

import { EscalationStepsEditor } from "./escalation-steps-editor"
import { escalationRules, formToSteps, stepsToForm, type StepForm } from "./escalation-form"
import {
  policyStepsOf,
  SLA_PRIORITIES,
  SLA_TIMING_KEYS,
  useDeleteSlaRule,
  useSaveSlaRule,
  useSlaRules,
  type SlaBusinessHours,
  type SlaRule,
  type SlaRulesResult,
  type SlaTiming,
} from "./api"

type ClockMode = "business" | "24x7"

/**
 * 新建规则的计时口径默认 7x24，与后端「没给 businessHours 时的默认」一致；
 * 编辑已有规则按规则本身（老规则没有 mode 键的按工作时间）
 */
export function initialClockMode(source: { businessHours?: SlaBusinessHours | null } | null): ClockMode {
  return source ? clockModeOf(source.businessHours) : "24x7"
}

/** 老规则没有 mode 键，按工作时间处理（与后端 is24x7 同口径） */
export function clockModeOf(bh: SlaBusinessHours | null | undefined): ClockMode {
  return bh?.mode === "24x7" ? "24x7" : "business"
}

/** 工作日按周一在前排列；值是 Date.getDay() 口径（0=周日） */
const WEEK_DAYS = [1, 2, 3, 4, 5, 6, 0] as const

/** 列表里展示的「周一至周五 09:00-18:00」摘要 */
export function formatBusinessHours(bh: SlaBusinessHours, t: Translate): string {
  const days = WEEK_DAYS.filter((d) => bh.workDays.includes(d))
    .map((d) => t(`sla.dayShort${d}`))
    .join(" ")
  return `${days} ${bh.startTime}-${bh.endTime}`
}

/** 分钟数落成「30 分钟 / 2 小时 / 3 天」，整除才升位，90 分钟仍显示分钟 */
type Translate = (key: string, ...args: string[]) => string

export function formatMinutes(minutes: number, t: Translate): string {
  if (minutes >= 1440 && minutes % 1440 === 0) {
    return t("sla.unitDays", String(minutes / 1440))
  }
  if (minutes >= 60 && minutes % 60 === 0) {
    return t("sla.unitHours", String(minutes / 60))
  }
  return t("sla.unitMinutes", String(minutes))
}

/** 列头与抽屉字段共用；sla.colClose 字典里没有，带兜底 */
const TIMING_LABEL: Record<keyof SlaTiming, [key: string, zh: string]> = {
  firstResponseMinutes: ["sla.colFirstResponse", "首次响应"],
  firstHandleMinutes: ["sla.colFirstHandle", "首次处置"],
  resolveMinutes: ["sla.colResolve", "解决时限"],
  closeMinutes: ["sla.colClose", "关闭时限"],
}
const timingLabel = (key: keyof SlaTiming, t: Translate) => t(...TIMING_LABEL[key])

/** 旧页的默认值：工作时间 1h / 4h / 1d / 2d，非工作时间翻倍 */
const DEFAULT_BUSINESS: SlaTiming = {
  firstResponseMinutes: 60,
  firstHandleMinutes: 240,
  resolveMinutes: 1440,
  closeMinutes: 2880,
}
const DEFAULT_NON_BUSINESS: SlaTiming = {
  firstResponseMinutes: 120,
  firstHandleMinutes: 480,
  resolveMinutes: 2880,
  closeMinutes: 5760,
}

export function SlaRulesPanel({
  canManage,
  initialData,
}: {
  canManage: boolean
  initialData?: SlaRulesResult
}) {
  const { t } = useLanguage()
  const { data, isLoading, error } = useSlaRules(initialData)
  const save = useSaveSlaRule()
  const remove = useDeleteSlaRule()

  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<SlaRule | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<SlaRule | null>(null)

  const blocked = !canManage
    ? t("sla.managerOnly")
    : (data?.forbidden ?? (error ? (error instanceof Error ? error.message : t("sla.fetchError")) : null))

  const items = data?.items ?? []

  const columns = useMemo<ColumnDef<DataGridFeatures, SlaRule>[]>(
    () => [
      {
        id: "select",
        header: () => <DataGridTableRowSelectAll />,
        cell: ({ row }) => <DataGridTableRowSelect row={row} />,
        enableSorting: false,
        enableResizing: false,
        enableHiding: false,
        size: 40,
        meta: {
          headerClassName: "ps-(--frame-panel-header-px)",
          cellClassName: "ps-(--frame-panel-px)",
          skeleton: <Skeleton className="size-4 rounded-full" />,
        },
      },
      {
        accessorKey: "name",
        id: "name",
        header: ({ column }) => <DataGridColumnHeader title={t("sla.colName")} column={column} />,
        cell: ({ row }) => (
          <div className="flex min-w-0 items-center gap-3">
            <TileIcon>
              <ClockIcon className="size-4" aria-hidden="true" />
            </TileIcon>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-sm font-medium text-foreground">{row.original.name}</span>
              {row.original.description ? (
                <span className="truncate text-xs text-muted-foreground" title={row.original.description}>
                  {row.original.description}
                </span>
              ) : null}
            </div>
          </div>
        ),
        enableSorting: true,
        size: 240,
        minSize: 180,
        meta: {
          headerTitle: t("sla.colName"),
          skeleton: (
            <div className="flex min-w-0 items-center gap-3">
              <Skeleton className="size-7 shrink-0 rounded" />
              <div className="flex min-w-0 flex-col gap-0.5">
                <Skeleton className="h-3.5 w-28" />
                <Skeleton className="h-3 w-40" />
              </div>
            </div>
          ),
        },
      },
      {
        accessorKey: "ticketPriority",
        id: "ticketPriority",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("sla.colPriority")} column={column} />
        ),
        cell: ({ row }) => (
          <Badge variant={TICKET_PRIORITY_BADGE_VARIANT[row.original.ticketPriority] ?? "secondary"}>
            {t(`priority.${row.original.ticketPriority}`, row.original.ticketPriority)}
          </Badge>
        ),
        enableSorting: true,
        size: 100,
        meta: {
          headerTitle: t("sla.colPriority"),
          skeleton: <Skeleton className="h-6 w-14 rounded-full" />,
        },
      },
      {
        id: "clockMode",
        accessorFn: (row) => clockModeOf(row.businessHours),
        header: ({ column }) => <DataGridColumnHeader title={t("sla.clockMode")} column={column} />,
        cell: ({ row }) => {
          const bh = row.original.businessHours
          if (clockModeOf(bh) === "24x7") {
            return <Badge variant="outline">{t("sla.mode24x7")}</Badge>
          }
          return (
            <div className="flex min-w-0 flex-col items-start gap-0.5">
              <Badge variant="outline">{t("sla.modeBusiness")}</Badge>
              {bh ? (
                <span className="truncate text-xs text-muted-foreground tabular-nums">
                  {formatBusinessHours(bh, t)}
                </span>
              ) : null}
            </div>
          )
        },
        enableSorting: true,
        size: 170,
        meta: {
          headerTitle: t("sla.clockMode"),
          skeleton: <Skeleton className="h-5 w-16 rounded-full" />,
        },
      },
      ...SLA_TIMING_KEYS.map<ColumnDef<DataGridFeatures, SlaRule>>((key) => ({
        id: key,
        accessorFn: (row) => row.businessHoursConfig[key],
        header: ({ column }) => (
          <DataGridColumnHeader
            title={timingLabel(key, t)}
            column={column}
            className="justify-end"
          />
        ),
        cell: ({ row }) => (
          <div
            className="flex flex-col items-end gap-0.5 tabular-nums"
            title={`${t("sla.businessHours")} / ${t("sla.nonBusinessHours")}`}
          >
            <span className="text-sm text-foreground">
              {formatMinutes(row.original.businessHoursConfig[key], t)}
            </span>
            {/* 7x24 规则只用第一组时限，非工作时间那组不展示 */}
            {clockModeOf(row.original.businessHours) === "business" ? (
              <span className="text-xs text-muted-foreground">
                {formatMinutes(row.original.nonBusinessHoursConfig[key], t)}
              </span>
            ) : null}
          </div>
        ),
        enableSorting: true,
        size: 110,
        meta: {
          headerTitle: timingLabel(key, t),
          headerClassName: "text-end",
          cellClassName: "text-end",
          skeleton: (
            <div className="flex flex-col items-end gap-0.5">
              <Skeleton className="h-3.5 w-12" />
              <Skeleton className="h-3 w-10" />
            </div>
          ),
        },
      })),
      {
        id: "notify",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("sla.notifications")} column={column} />
        ),
        cell: ({ row }) => {
          const { notifyOnBreach, notifyBeforeBreach, notifyBeforeBreachMinutes } = row.original
          const escalationCount = policyStepsOf(row.original.escalations).length
          if (!notifyOnBreach && !notifyBeforeBreach && escalationCount === 0) {
            return (
              <span className="text-sm text-muted-foreground">{t("sla.noNotify")}</span>
            )
          }
          return (
            <div className="flex flex-wrap items-center gap-1">
              {notifyOnBreach ? (
                <Badge variant="outline">{t("sla.notifyBreachShort")}</Badge>
              ) : null}
              {notifyBeforeBreach ? (
                <Badge variant="outline">
                  {t("sla.notifyBeforeShort", String(notifyBeforeBreachMinutes))}
                </Badge>
              ) : null}
              {escalationCount > 0 ? (
                <Badge variant="primary-light">{t("slaEsc.levelsShort", String(escalationCount))}</Badge>
              ) : null}
            </div>
          )
        },
        enableSorting: false,
        size: 200,
        meta: {
          headerTitle: t("sla.notifications"),
          skeleton: (
            <div className="flex flex-wrap items-center gap-1">
              <Skeleton className="h-5 w-16 rounded-full" />
              <Skeleton className="h-5 w-24 rounded-full" />
            </div>
          ),
        },
      },
      {
        accessorKey: "isActive",
        id: "isActive",
        header: ({ column }) => <DataGridColumnHeader title={t("sla.colStatus")} column={column} />,
        cell: ({ row }) => {
          const item = row.original
          return (
            <Switch
              checked={item.isActive}
              disabled={save.isPending}
              aria-label={`${item.isActive ? t("common.disable") : t("common.enable")} ${item.name}`}
              onCheckedChange={(checked) =>
                save.mutate(
                  { id: item.id, isActive: checked === true },
                  {
                    onSuccess: () => toast.success(t("common.updated")),
                    onError: (e) => toast.error(e instanceof Error ? e.message : t("common.saveFailed")),
                  }
                )
              }
            />
          )
        },
        enableSorting: true,
        size: 90,
        meta: {
          headerTitle: t("sla.colStatus"),
          skeleton: <Skeleton className="h-5 w-9 rounded-full" />,
        },
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) => (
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
        ),
        enableSorting: false,
        enableHiding: false,
        enableResizing: false,
        size: 90,
        meta: {
          headerClassName: "pe-(--frame-panel-header-px)",
          cellClassName: "pe-(--frame-panel-px)",
          skeleton: <Skeleton className="ms-auto size-7 rounded" />,
        },
      },
    ],
    [t, save]
  )

  return (
    <>
      <SettingsGrid
        title={t("sla.title")}
        action={
          canManage && !blocked ? (
            <Button
              type="button"
              size="default"
              onClick={() => {
                setEditing(null)
                setEditorOpen(true)
              }}
            >
              <PlusIcon aria-hidden="true" />
              {t("sla.create")}
            </Button>
          ) : null
        }
        columns={columns}
        rows={items}
        isLoading={isLoading}
        blocked={
          blocked ? (
            <span className="inline-flex flex-col items-center gap-2">
              <ClockIcon className="size-8 opacity-40" aria-hidden="true" />
              {blocked}
            </span>
          ) : undefined
        }
        emptyMessage={t("sla.empty")}
        initialSorting={[{ id: "ticketPriority", desc: false }]}
        getRowId={(row) => row.id}
      />

      <SlaRuleEditorSheet
        open={editorOpen}
        onOpenChange={(next) => {
          setEditorOpen(next)
          if (!next) setEditing(null)
        }}
        source={editing}
      />

      <DeleteConfirm
        name={deleteTarget?.name ?? null}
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

/** 时限输入框里存字符串，提交时再转数字，否则清空输入框会变成 NaN */
type TimingForm = Record<keyof SlaTiming, string>

function toForm(timing: SlaTiming): TimingForm {
  return {
    firstResponseMinutes: String(timing.firstResponseMinutes),
    firstHandleMinutes: String(timing.firstHandleMinutes),
    resolveMinutes: String(timing.resolveMinutes),
    closeMinutes: String(timing.closeMinutes),
  }
}

function fromForm(form: TimingForm): SlaTiming {
  return {
    firstResponseMinutes: Number(form.firstResponseMinutes),
    firstHandleMinutes: Number(form.firstHandleMinutes),
    resolveMinutes: Number(form.resolveMinutes),
    closeMinutes: Number(form.closeMinutes),
  }
}

function isPositiveInt(value: string): boolean {
  return /^\d+$/.test(value) && Number(value) >= 1
}

function SlaRuleEditorSheet({
  open,
  onOpenChange,
  source,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  source: SlaRule | null
}) {
  const { t } = useLanguage()
  const save = useSaveSlaRule()
  const isEdit = source !== null

  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [priority, setPriority] = useState<TicketPriority>("P3")
  const [business, setBusiness] = useState<TimingForm>(toForm(DEFAULT_BUSINESS))
  const [nonBusiness, setNonBusiness] = useState<TimingForm>(toForm(DEFAULT_NON_BUSINESS))
  const [notifyOnBreach, setNotifyOnBreach] = useState(true)
  const [notifyBeforeBreach, setNotifyBeforeBreach] = useState(true)
  const [notifyBeforeMinutes, setNotifyBeforeMinutes] = useState("15")
  const [clockMode, setClockMode] = useState<ClockMode>(() => initialClockMode(source))
  const [workDays, setWorkDays] = useState<number[]>([1, 2, 3, 4, 5])
  const [startTime, setStartTime] = useState("09:00")
  const [endTime, setEndTime] = useState("18:00")
  const [timezone, setTimezone] = useState(DISPLAY_TIMEZONE)
  // 节假日界面上暂不编辑，原样带回，避免保存时把库里已有的节假日抹掉
  const [holidays, setHolidays] = useState<string[]>([])
  const [escalationSteps, setEscalationSteps] = useState<StepForm[]>([])
  const { errors, validate, clearError, resetErrors } = useFormErrors()

  // 同 AnnouncementEditorSheet：打开时按 source 灌一次表单
  const [loadedId, setLoadedId] = useState<string | null>(null)
  const targetId = source?.id ?? "__new__"
  if (open && loadedId !== targetId) {
    setLoadedId(targetId)
    setName(source?.name ?? "")
    setDescription(source?.description ?? "")
    setPriority(source?.ticketPriority ?? "P3")
    setBusiness(toForm(source?.businessHoursConfig ?? DEFAULT_BUSINESS))
    setNonBusiness(toForm(source?.nonBusinessHoursConfig ?? DEFAULT_NON_BUSINESS))
    setNotifyOnBreach(source?.notifyOnBreach ?? true)
    setNotifyBeforeBreach(source?.notifyBeforeBreach ?? true)
    setNotifyBeforeMinutes(String(source?.notifyBeforeBreachMinutes ?? 15))
    // 老规则 businessHours 缺键时用后端同款默认值（周一至周五 09:00-18:00）
    const bh = source?.businessHours
    setClockMode(initialClockMode(source))
    setWorkDays(bh?.workDays ?? [1, 2, 3, 4, 5])
    setStartTime(bh?.startTime ?? "09:00")
    setEndTime(bh?.endTime ?? "18:00")
    setTimezone(bh?.timezone ?? DISPLAY_TIMEZONE)
    setHolidays(bh?.holidays ?? [])
    setEscalationSteps(stepsToForm(policyStepsOf(source?.escalations)))
    resetErrors()
  }

  const isBusiness = clockMode === "business"

  const rules: Record<string, () => string | undefined> = {
    "sla-name": () => (name.trim() ? undefined : t("validation.nameRequired")),
    "sla-workdays": () =>
      !isBusiness || workDays.length > 0 ? undefined : t("sla.workDaysRequired"),
    "sla-start-time": () =>
      !isBusiness || /^\d{2}:\d{2}$/.test(startTime) ? undefined : t("validation.required"),
    // HH:MM 字符串可以直接比大小；工作时段不许跨午夜（后端同样拒绝），夜间也要计时请选 7x24
    "sla-end-time": () =>
      !isBusiness || (/^\d{2}:\d{2}$/.test(endTime) && endTime > startTime)
        ? undefined
        : t("sla.hoursOrder"),
    "sla-timezone": () => (!isBusiness || timezone.trim() ? undefined : t("validation.required")),
    "sla-notify-minutes": () =>
      !notifyBeforeBreach || isPositiveInt(notifyBeforeMinutes) ? undefined : t("validation.required"),
  }
  Object.assign(rules, escalationRules(escalationSteps, t))
  for (const key of SLA_TIMING_KEYS) {
    rules[`sla-bh-${key}`] = () => (isPositiveInt(business[key]) ? undefined : t("validation.required"))
    // 7x24 时这组输入框收起了，不校验，免得报一个看不见的错
    rules[`sla-nbh-${key}`] = () =>
      !isBusiness || isPositiveInt(nonBusiness[key]) ? undefined : t("validation.required")
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || save.isPending) return
    // 后端 nonBusinessHoursConfig 必填；7x24 下若那组被清空过，拿第一组顶上（反正用不到）
    const nonBusinessValid = SLA_TIMING_KEYS.every((key) => isPositiveInt(nonBusiness[key]))
    save.mutate(
      {
        id: source?.id,
        name: name.trim(),
        // 编辑时发空串才能清掉旧值（PATCH 缺省 = 不改），新建留空则不发
        description: isEdit ? description.trim() : description.trim() || undefined,
        ticketPriority: priority,
        businessHours: {
          mode: clockMode,
          workDays,
          startTime,
          endTime,
          timezone: timezone.trim() || DISPLAY_TIMEZONE,
          holidays,
        },
        businessHoursConfig: fromForm(business),
        nonBusinessHoursConfig: fromForm(nonBusinessValid ? nonBusiness : business),
        notifyOnBreach,
        notifyBeforeBreach,
        notifyBeforeBreachMinutes: Number(notifyBeforeMinutes) || 15,
        escalations: formToSteps(escalationSteps),
      },
      {
        onSuccess: () => {
          toast.success(isEdit ? t("common.updated") : t("common.created"))
          setLoadedId(null)
          onOpenChange(false)
        },
        onError: (e) => toast.error(e instanceof Error ? e.message : t("common.saveFailed")),
      }
    )
  }

  function renderTiming(
    prefix: "bh" | "nbh",
    legend: string,
    form: TimingForm,
    setForm: (next: TimingForm) => void
  ) {
    return (
      <FieldSet className="gap-2">
        <FieldLegend variant="label">{legend}</FieldLegend>
        <div className="grid gap-3 sm:grid-cols-2">
          {SLA_TIMING_KEYS.map((key) => {
            const id = `sla-${prefix}-${key}`
            return (
              <Field key={key} className="gap-1.5">
                <FieldLabel htmlFor={id}>{timingLabel(key, t)}</FieldLabel>
                <Input
                  id={id}
                  type="number"
                  min={1}
                  step={1}
                  inputMode="numeric"
                  value={form[key]}
                  aria-invalid={Boolean(errors[id])}
                  onChange={(e) => {
                    setForm({ ...form, [key]: e.target.value })
                    clearError(id)
                  }}
                />
                <FieldError>{errors[id]}</FieldError>
              </Field>
            )
          })}
        </div>
      </FieldSet>
    )
  }

  return (
    <EditorSheet
      open={open}
      onOpenChange={(next) => {
        if (!next) setLoadedId(null)
        onOpenChange(next)
      }}
      title={isEdit ? t("sla.dialogEdit") : t("sla.dialogCreate")}
      description={t("sla.dialogDesc")}
      formId="sla-rule-form"
      onSubmit={handleSubmit}
      pending={save.isPending}
    >
      <Field className="gap-1.5">
        <FieldLabel htmlFor="sla-name">{t("sla.name")}</FieldLabel>
        <Input
          id="sla-name"
          value={name}
          maxLength={100}
          placeholder={t("sla.namePlaceholder")}
          aria-invalid={Boolean(errors["sla-name"])}
          onChange={(e) => {
            setName(e.target.value)
            clearError("sla-name")
          }}
        />
        <FieldError>{errors["sla-name"]}</FieldError>
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="sla-description">{t("sla.description")}</FieldLabel>
        <Textarea
          id="sla-description"
          value={description}
          rows={2}
          maxLength={500}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="sla-priority">{t("sla.priority")}</FieldLabel>
        <Select value={priority} onValueChange={(next) => next && setPriority(next as TicketPriority)}>
          <SelectTrigger id="sla-priority">
            <SelectValue>{t(`priority.${priority}`, priority)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {SLA_PRIORITIES.map((value) => (
              <SelectItem key={value} value={value}>
                {t(`priority.${value}`, value)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <FieldSet className="gap-3">
        <FieldLegend variant="label">{t("sla.clockMode")}</FieldLegend>
        <ToggleGroup
          multiple={false}
          value={[clockMode]}
          onValueChange={(value) => {
            if (value.length > 0) setClockMode(value[0] as ClockMode)
          }}
          variant="outline"
          aria-label={t("sla.clockMode")}
        >
          <ToggleGroupItem value="24x7">{t("sla.mode24x7")}</ToggleGroupItem>
          <ToggleGroupItem value="business">{t("sla.modeBusiness")}</ToggleGroupItem>
        </ToggleGroup>
        <FieldDescription className="m-0">
          {isBusiness ? t("sla.modeBusinessHint") : t("sla.mode24x7Hint")}
        </FieldDescription>

        {isBusiness ? (
          <>
            <Field className="gap-1.5">
              <FieldLabel htmlFor="sla-workdays">{t("sla.workDays")}</FieldLabel>
              <ToggleGroup
                id="sla-workdays"
                multiple
                value={workDays.map(String)}
                onValueChange={(value) => {
                  setWorkDays(value.map(Number))
                  clearError("sla-workdays")
                }}
                variant="outline"
                size="sm"
                className="flex-wrap"
                aria-invalid={Boolean(errors["sla-workdays"])}
              >
                {WEEK_DAYS.map((d) => (
                  <ToggleGroupItem key={d} value={String(d)}>
                    {t(`sla.dayShort${d}`)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              <FieldError>{errors["sla-workdays"]}</FieldError>
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field className="gap-1.5">
                <FieldLabel htmlFor="sla-start-time">{t("sla.startTime")}</FieldLabel>
                <Input
                  id="sla-start-time"
                  type="time"
                  value={startTime}
                  aria-invalid={Boolean(errors["sla-start-time"])}
                  onChange={(e) => {
                    setStartTime(e.target.value)
                    clearError("sla-start-time")
                    clearError("sla-end-time")
                  }}
                />
                <FieldError>{errors["sla-start-time"]}</FieldError>
              </Field>
              <Field className="gap-1.5">
                <FieldLabel htmlFor="sla-end-time">{t("sla.endTime")}</FieldLabel>
                <Input
                  id="sla-end-time"
                  type="time"
                  value={endTime}
                  aria-invalid={Boolean(errors["sla-end-time"])}
                  onChange={(e) => {
                    setEndTime(e.target.value)
                    clearError("sla-end-time")
                  }}
                />
                <FieldError>{errors["sla-end-time"]}</FieldError>
              </Field>
            </div>
            <Field className="gap-1.5">
              <FieldLabel htmlFor="sla-timezone">{t("sla.timezone")}</FieldLabel>
              <Input
                id="sla-timezone"
                value={timezone}
                maxLength={64}
                placeholder="Asia/Shanghai"
                aria-invalid={Boolean(errors["sla-timezone"])}
                onChange={(e) => {
                  setTimezone(e.target.value)
                  clearError("sla-timezone")
                }}
              />
              <FieldDescription className="m-0">{t("sla.timezoneHint")}</FieldDescription>
              <FieldError>{errors["sla-timezone"]}</FieldError>
            </Field>
          </>
        ) : null}
      </FieldSet>

      {isBusiness ? (
        <>
          {renderTiming("bh", t("sla.businessHours"), business, setBusiness)}
          {renderTiming("nbh", t("sla.nonBusinessHours"), nonBusiness, setNonBusiness)}
        </>
      ) : (
        renderTiming("bh", t("sla.timeLimits"), business, setBusiness)
      )}

      <FieldSet className="gap-3">
        <FieldLegend variant="label">{t("sla.notifications")}</FieldLegend>
        <Field orientation="horizontal" className="items-center gap-2">
          <Switch
            id="sla-notify-breach"
            checked={notifyOnBreach}
            onCheckedChange={(checked) => setNotifyOnBreach(checked === true)}
          />
          <FieldLabel htmlFor="sla-notify-breach" className="font-normal">
            {t("sla.notifyBreach")}
          </FieldLabel>
        </Field>
        <Field orientation="horizontal" className="items-center gap-2">
          <Switch
            id="sla-notify-before"
            checked={notifyBeforeBreach}
            onCheckedChange={(checked) => {
              setNotifyBeforeBreach(checked === true)
              clearError("sla-notify-minutes")
            }}
          />
          <FieldLabel htmlFor="sla-notify-before" className="font-normal">
            {t("sla.notifyBefore")}
          </FieldLabel>
        </Field>
        <Field className="gap-1.5">
          <div className="flex items-center gap-2">
            <FieldLabel htmlFor="sla-notify-minutes" className="shrink-0 font-normal">
              {t("sla.notifyBeforePrefix")}
            </FieldLabel>
            <Input
              id="sla-notify-minutes"
              type="number"
              min={1}
              step={1}
              inputMode="numeric"
              className="w-24"
              value={notifyBeforeMinutes}
              disabled={!notifyBeforeBreach}
              aria-invalid={Boolean(errors["sla-notify-minutes"])}
              onChange={(e) => {
                setNotifyBeforeMinutes(e.target.value)
                clearError("sla-notify-minutes")
              }}
            />
            <FieldDescription className="m-0">{t("sla.notifyBeforeSuffix")}</FieldDescription>
          </div>
          <FieldError>{errors["sla-notify-minutes"]}</FieldError>
        </Field>
      </FieldSet>

      <EscalationStepsEditor
        steps={escalationSteps}
        onChange={setEscalationSteps}
        errors={errors}
        clearError={clearError}
      />
    </EditorSheet>
  )
}
