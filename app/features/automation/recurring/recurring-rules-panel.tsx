// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 周期工单：旧页 src/features/automation/components/recurring-tab.tsx 的移植。
 *
 * 能力逐项对齐：全量列表（名称、说明、工单模板、cron + 时区、上次执行、累计建单、
 * 上次失败原因、启停）、新建、编辑、立即执行、启停、删除。旧页的卡片列表不是模板
 * 模块，不保留；行菜单拆成三个图标按钮（立即执行 / 编辑 / 删除），启停改成行 Switch，
 * 删除改成 DeleteConfirm 二次确认。
 *
 * 外壳是 ReUI block settings-14 的网格（features/settings/components/settings-grid.tsx），
 * 列写法照 features/settings/announcements/announcements-panel.tsx。
 */

import { useMemo, useState, type FormEvent } from "react"
import { type ColumnDef } from "@tanstack/react-table"
import { toast } from "sonner"
import { PencilIcon, PlayIcon, PlusIcon, RepeatIcon, Trash2Icon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
import {
  DataGridTableRowSelect,
  DataGridTableRowSelectAll,
} from "@/components/reui/data-grid/data-grid-table"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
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
import { DateTimeText, DISPLAY_TIMEZONE } from "@/features/shared/date-time"
import { TileIcon } from "@/features/shared/tile-icon"
import { useFormErrors } from "@/features/shared/use-form-errors"
import { DeleteConfirm, EditorSheet } from "@/features/settings/components/settings-dialogs"
import { SettingsGrid } from "@/features/settings/components/settings-grid"

import {
  useDeleteRecurringRule,
  useRecurringRules,
  useRunRecurringRule,
  useSaveRecurringRule,
  useTemplateOptions,
  type RecurringRule,
  type RecurringRulesResult,
} from "./api"

export function RecurringRulesPanel({
  canManage,
  initialData,
}: {
  canManage: boolean
  initialData?: RecurringRulesResult
}) {
  const { t } = useLanguage()
  const { data, isLoading, error } = useRecurringRules(initialData)
  // 模板名只在列表里显示，403 时不必再打一次 /api/templates
  const templates = useTemplateOptions(canManage && !data?.forbidden)
  const save = useSaveRecurringRule()
  const run = useRunRecurringRule()
  const remove = useDeleteRecurringRule()

  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<RecurringRule | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<RecurringRule | null>(null)

  const blocked = !canManage
    ? t("recurring.managerOnly")
    : (data?.forbidden ?? (error ? (error instanceof Error ? error.message : t("recurring.fetchError")) : null))

  const items = data?.items ?? []
  const templateName = (id: string) => templates.data?.find((x) => x.id === id)?.name ?? id

  const columns = useMemo<ColumnDef<DataGridFeatures, RecurringRule>[]>(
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
        header: ({ column }) => (
          <DataGridColumnHeader title={t("recurring.fieldName")} column={column} />
        ),
        cell: ({ row }) => (
          <div className="flex min-w-0 items-center gap-3">
            <TileIcon>
              <RepeatIcon className="size-4" aria-hidden="true" />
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
        size: 260,
        minSize: 200,
        meta: {
          headerTitle: t("recurring.fieldName"),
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
        id: "template",
        accessorFn: (row) => templateName(row.templateId),
        header: ({ column }) => (
          <DataGridColumnHeader title={t("recurring.fieldTemplate")} column={column} />
        ),
        cell: ({ row }) => (
          <Badge variant="outline" className="max-w-full">
            <span className="truncate">{templateName(row.original.templateId)}</span>
          </Badge>
        ),
        enableSorting: true,
        size: 160,
        meta: {
          headerTitle: t("recurring.fieldTemplate"),
          skeleton: <Skeleton className="h-5 w-24 rounded-full" />,
        },
      },
      {
        accessorKey: "cronExpression",
        id: "cronExpression",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("recurring.fieldCron")} column={column} />
        ),
        cell: ({ row }) => (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate font-mono text-sm text-foreground">{row.original.cronExpression}</span>
            <span className="truncate text-xs text-muted-foreground">{row.original.timezone}</span>
          </div>
        ),
        enableSorting: true,
        size: 150,
        meta: {
          headerTitle: t("recurring.fieldCron"),
          skeleton: (
            <div className="flex flex-col gap-0.5">
              <Skeleton className="h-3.5 w-20" />
              <Skeleton className="h-3 w-24" />
            </div>
          ),
        },
      },
      {
        accessorKey: "lastRunAt",
        id: "lastRunAt",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("recurring.colLastRun")} column={column} />
        ),
        cell: ({ row }) => (
          <div className="flex min-w-0 flex-col gap-0.5">
            <DateTimeText
              value={row.original.lastRunAt}
              none={t("recurring.never")}
              className="text-sm tabular-nums"
            />
            {row.original.lastError ? (
              <span className="truncate text-xs text-destructive" title={row.original.lastError}>
                {row.original.lastError}
              </span>
            ) : null}
          </div>
        ),
        enableSorting: true,
        size: 170,
        meta: {
          headerTitle: t("recurring.colLastRun"),
          skeleton: <Skeleton className="h-4 w-28" />,
        },
      },
      {
        accessorKey: "totalCreated",
        id: "totalCreated",
        header: ({ column }) => (
          <DataGridColumnHeader
            title={t("recurring.colTotalCreated")}
            column={column}
            className="justify-end"
          />
        ),
        cell: ({ row }) => (
          <span className="block text-end text-sm tabular-nums">
            {t("recurring.totalCreated", String(row.original.totalCreated ?? 0))}
          </span>
        ),
        enableSorting: true,
        size: 120,
        meta: {
          headerTitle: t("recurring.colTotalCreated"),
          headerClassName: "text-end",
          cellClassName: "text-end",
          skeleton: <Skeleton className="ms-auto h-4 w-16" />,
        },
      },
      {
        accessorKey: "enabled",
        id: "enabled",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("recurring.fieldEnabled")} column={column} />
        ),
        cell: ({ row }) => {
          const item = row.original
          return (
            <Switch
              checked={item.enabled}
              disabled={save.isPending}
              aria-label={`${item.enabled ? t("common.disable") : t("common.enable")} ${item.name}`}
              onCheckedChange={(checked) =>
                save.mutate(
                  { id: item.id, enabled: checked === true },
                  {
                    onSuccess: () => toast.success(t("common.updated")),
                    onError: (e) => toast.error(e instanceof Error ? e.message : t("recurring.saveError")),
                  }
                )
              }
            />
          )
        },
        enableSorting: true,
        size: 90,
        meta: {
          headerTitle: t("recurring.fieldEnabled"),
          skeleton: <Skeleton className="h-5 w-9 rounded-full" />,
        },
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) => {
          const item = row.original
          return (
            <div className="flex justify-end gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("recurring.runNow")}
                title={t("recurring.runNow")}
                disabled={!item.enabled || run.isPending}
                onClick={() =>
                  run.mutate(item.id, {
                    onSuccess: () => toast.success(t("recurring.ran")),
                    onError: (e) => toast.error(e instanceof Error ? e.message : t("recurring.runError")),
                  })
                }
              >
                <PlayIcon aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("common.edit")}
                onClick={() => {
                  setEditing(item)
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
                onClick={() => setDeleteTarget(item)}
              >
                <Trash2Icon aria-hidden="true" />
              </Button>
            </div>
          )
        },
        enableSorting: false,
        enableHiding: false,
        enableResizing: false,
        size: 130,
        meta: {
          headerClassName: "pe-(--frame-panel-header-px)",
          cellClassName: "pe-(--frame-panel-px)",
          skeleton: <Skeleton className="ms-auto size-7 rounded" />,
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, save, run, templates.data]
  )

  return (
    <>
      <SettingsGrid
        title={t("recurring.title")}
        description={t("recurring.subtitle")}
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
              {t("recurring.new")}
            </Button>
          ) : null
        }
        columns={columns}
        rows={items}
        isLoading={isLoading}
        blocked={
          blocked ? (
            <span className="inline-flex flex-col items-center gap-2">
              <RepeatIcon className="size-8 opacity-40" aria-hidden="true" />
              {blocked}
            </span>
          ) : undefined
        }
        emptyMessage={
          <span className="inline-flex flex-col items-center gap-1">
            <span>{t("recurring.empty")}</span>
            <span className="text-xs">{t("recurring.emptyHint")}</span>
          </span>
        }
        initialSorting={[{ id: "name", desc: false }]}
        getRowId={(row) => row.id}
      />

      <RecurringRuleEditorSheet
        open={editorOpen}
        onOpenChange={(next) => {
          setEditorOpen(next)
          if (!next) setEditing(null)
        }}
        source={editing}
        templates={templates.data ?? []}
      />

      <DeleteConfirm
        name={deleteTarget?.name ?? null}
        description={deleteTarget ? t("recurring.deleteDesc", deleteTarget.name) : null}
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

function RecurringRuleEditorSheet({
  open,
  onOpenChange,
  source,
  templates,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  source: RecurringRule | null
  templates: { id: string; name: string }[]
}) {
  const { t } = useLanguage()
  const save = useSaveRecurringRule()
  const isEdit = source !== null

  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [templateId, setTemplateId] = useState("")
  const [cron, setCron] = useState("0 9 * * 1")
  // 新建默认时区跟界面显示时区走（同后端 DEFAULT_TIMEZONE），SSR 与客户端一致；
  // 旧页取浏览器时区，服务端渲染时没有浏览器可取
  const [timezone, setTimezone] = useState(DISPLAY_TIMEZONE)
  const [enabled, setEnabled] = useState(true)
  const { errors, validate, clearError, resetErrors } = useFormErrors()

  const [loadedId, setLoadedId] = useState<string | null>(null)
  const targetId = source?.id ?? "__new__"
  if (open && loadedId !== targetId) {
    setLoadedId(targetId)
    setName(source?.name ?? "")
    setDescription(source?.description ?? "")
    setTemplateId(source?.templateId ?? "")
    setCron(source?.cronExpression ?? "0 9 * * 1")
    setTimezone(source?.timezone ?? DISPLAY_TIMEZONE)
    setEnabled(source?.enabled ?? true)
    resetErrors()
  }

  const rules = {
    "rc-name": () => (name.trim() ? undefined : t("validation.nameRequired")),
    "rc-template": () => (templateId ? undefined : t("recurring.selectTemplate")),
    "rc-cron": () => (cron.trim().length >= 5 ? undefined : t("validation.required")),
    "rc-timezone": () => (timezone.trim() ? undefined : t("validation.required")),
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || save.isPending) return
    save.mutate(
      {
        id: source?.id,
        name: name.trim(),
        description: description.trim() || null,
        templateId,
        cronExpression: cron.trim(),
        timezone: timezone.trim(),
        enabled,
      },
      {
        onSuccess: () => {
          toast.success(t("recurring.saved"))
          setLoadedId(null)
          onOpenChange(false)
        },
        onError: (e) => toast.error(e instanceof Error ? e.message : t("recurring.saveError")),
      }
    )
  }

  const selectedTemplate = templates.find((x) => x.id === templateId)

  return (
    <EditorSheet
      open={open}
      onOpenChange={(next) => {
        if (!next) setLoadedId(null)
        onOpenChange(next)
      }}
      title={isEdit ? t("recurring.dialogEdit") : t("recurring.dialogCreate")}
      description={t("recurring.dialogDesc")}
      formId="recurring-rule-form"
      onSubmit={handleSubmit}
      pending={save.isPending}
    >
      <Field className="gap-1.5">
        <FieldLabel htmlFor="rc-name">{t("recurring.fieldName")}</FieldLabel>
        <Input
          id="rc-name"
          value={name}
          maxLength={120}
          aria-invalid={Boolean(errors["rc-name"])}
          onChange={(e) => {
            setName(e.target.value)
            clearError("rc-name")
          }}
        />
        <FieldError>{errors["rc-name"]}</FieldError>
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="rc-description">{t("recurring.fieldDescription")}</FieldLabel>
        <Textarea
          id="rc-description"
          value={description}
          rows={2}
          maxLength={500}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="rc-template">{t("recurring.fieldTemplate")}</FieldLabel>
        <Select
          value={templateId}
          onValueChange={(next) => {
            setTemplateId(next ?? "")
            clearError("rc-template")
          }}
        >
          <SelectTrigger id="rc-template" aria-invalid={Boolean(errors["rc-template"])}>
            <SelectValue>
              {selectedTemplate?.name ?? (
                <span className="text-muted-foreground">{t("recurring.selectTemplate")}</span>
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {templates.map((x) => (
              <SelectItem key={x.id} value={x.id}>
                {x.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FieldDescription>{t("recurring.templateHint")}</FieldDescription>
        <FieldError>{errors["rc-template"]}</FieldError>
      </Field>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field className="gap-1.5">
          <FieldLabel htmlFor="rc-cron">{t("recurring.fieldCron")}</FieldLabel>
          <Input
            id="rc-cron"
            className="font-mono"
            value={cron}
            maxLength={120}
            aria-invalid={Boolean(errors["rc-cron"])}
            onChange={(e) => {
              setCron(e.target.value)
              clearError("rc-cron")
            }}
          />
          <FieldDescription>{t("recurring.cronHint")}</FieldDescription>
          <FieldError>{errors["rc-cron"]}</FieldError>
        </Field>
        <Field className="gap-1.5">
          <FieldLabel htmlFor="rc-timezone">{t("recurring.fieldTimezone")}</FieldLabel>
          <Input
            id="rc-timezone"
            value={timezone}
            maxLength={60}
            aria-invalid={Boolean(errors["rc-timezone"])}
            onChange={(e) => {
              setTimezone(e.target.value)
              clearError("rc-timezone")
            }}
          />
          <FieldError>{errors["rc-timezone"]}</FieldError>
        </Field>
      </div>

      <Field orientation="horizontal" className="items-center gap-2">
        <Switch
          id="rc-enabled"
          checked={enabled}
          onCheckedChange={(checked) => setEnabled(checked === true)}
        />
        <FieldLabel htmlFor="rc-enabled" className="font-normal">
          {t("recurring.fieldEnabled")}
        </FieldLabel>
      </Field>
    </EditorSheet>
  )
}
