// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 通知模板：旧页 src/features/integrations/components/notification-template-panel.tsx 的移植。
 *
 * 能力逐项对齐：列表（名称、渠道、事件、内置 / 停用徽章、主题副行、用到的变量）、
 * 新建、编辑、删除、启用开关、变量点击插入、示例数据预览（iframe sandbox 隔离）、
 * 空态两行文案、回落说明。
 *
 * 外壳是 ReUI block settings-14 的网格（features/settings/components/settings-grid.tsx），
 * 列的单元格写法取自 block 的 columns.tsx：勾选列、名称 + 副行 + 图标列、行 Switch
 * 列、编辑图标列。旧页的卡片列表与「更多」下拉不是模板模块，不保留；删除改成
 * DeleteConfirm 二次确认。
 *
 * 内置模板（isSystem）后端只放行 isActive 开关，内容 PATCH 与 DELETE 一律 400，
 * 所以行 Switch 可用，编辑 / 删除按钮禁用，不让用户点了才看到报错。
 */

import { useMemo, useState, type FormEvent } from "react"
import { type ColumnDef } from "@tanstack/react-table"
import { toast } from "sonner"
import { EyeIcon, FileTextIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
import {
  DataGridTableRowSelect,
  DataGridTableRowSelectAll,
} from "@/components/reui/data-grid/data-grid-table"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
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
import { TileIcon } from "@/features/shared/tile-icon"
import { useFormErrors } from "@/features/shared/use-form-errors"
import { DeleteConfirm, EditorSheet } from "@/features/settings/components/settings-dialogs"
import { SettingsGrid } from "@/features/settings/components/settings-grid"

import {
  NOTIFICATION_EVENTS,
  NOTIFICATION_TEMPLATE_CHANNELS,
  TEMPLATE_VARIABLES,
  useDeleteTemplate,
  usePreviewTemplate,
  useSaveTemplate,
  useTemplates,
  type NotificationEvent,
  type NotificationTemplate,
  type TemplateChannel,
  type TemplatePreview,
  type TemplatesResult,
} from "./api"

/** 渠道是级别一类的分类信息，用 *-light；七个渠道分到七个色 */
const CHANNEL_BADGE: Record<
  TemplateChannel,
  "primary-light" | "info-light" | "success-light" | "warning-light" | "focus-light" | "invert-light" | "destructive-light"
> = {
  EMAIL: "primary-light",
  TEAMS: "info-light",
  FEISHU: "success-light",
  DINGTALK: "focus-light",
  WECOM: "warning-light",
  SLACK: "destructive-light",
  WEBHOOK: "invert-light",
}

export function TemplatesPanel({
  canManage,
  initialData,
}: {
  canManage: boolean
  initialData?: TemplatesResult
}) {
  const { t } = useLanguage()
  const { data, isLoading, error } = useTemplates(initialData)
  const save = useSaveTemplate()
  const remove = useDeleteTemplate()

  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<NotificationTemplate | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<NotificationTemplate | null>(null)

  const blocked = !canManage
    ? t("tpl.managerOnly")
    : (data?.forbidden ?? (error ? (error instanceof Error ? error.message : t("tpl.fetchError")) : null))

  const items = data?.items ?? []

  const columns = useMemo<ColumnDef<DataGridFeatures, NotificationTemplate>[]>(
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
        header: ({ column }) => <DataGridColumnHeader title={t("tpl.name")} column={column} />,
        cell: ({ row }) => (
          <div className="flex min-w-0 items-center gap-3">
            <TileIcon>
              <FileTextIcon className="size-4" aria-hidden="true" />
            </TileIcon>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-sm font-medium text-foreground">{row.original.name}</span>
              <span
                className="truncate text-xs text-muted-foreground"
                title={row.original.content?.subject ?? undefined}
              >
                {t(`email.event.${row.original.eventType}`)}
                {row.original.content?.subject ? ` · ${row.original.content.subject}` : ""}
              </span>
            </div>
          </div>
        ),
        enableSorting: true,
        size: 320,
        minSize: 220,
        meta: {
          headerTitle: t("tpl.name"),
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
        accessorKey: "channel",
        id: "channel",
        header: ({ column }) => <DataGridColumnHeader title={t("tpl.channel")} column={column} />,
        cell: ({ row }) => (
          <Badge variant={CHANNEL_BADGE[row.original.channel]}>{row.original.channel}</Badge>
        ),
        enableSorting: true,
        size: 110,
        meta: {
          headerTitle: t("tpl.channel"),
          skeleton: <Skeleton className="h-6 w-14 rounded-full" />,
        },
      },
      {
        accessorKey: "isSystem",
        id: "isSystem",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("tpl.source")} column={column} />
        ),
        cell: ({ row }) => (
          <Badge variant="outline">
            {row.original.isSystem ? t("tpl.system") : t("tpl.custom")}
          </Badge>
        ),
        enableSorting: true,
        size: 100,
        meta: {
          headerTitle: t("tpl.source"),
          skeleton: <Skeleton className="h-6 w-14 rounded-full" />,
        },
      },
      {
        accessorKey: "variables",
        id: "variables",
        header: ({ column }) => <DataGridColumnHeader title={t("tpl.variables")} column={column} />,
        cell: ({ row }) =>
          row.original.variables.length ? (
            <div className="flex flex-wrap items-center gap-1">
              {row.original.variables.map((v) => (
                <Badge key={v} variant="secondary" className="font-mono">
                  {v}
                </Badge>
              ))}
            </div>
          ) : (
            <span className="text-sm text-muted-foreground">-</span>
          ),
        enableSorting: false,
        size: 220,
        meta: {
          headerTitle: t("tpl.variables"),
          skeleton: (
            <div className="flex flex-wrap items-center gap-1">
              <Skeleton className="h-5 w-16 rounded-full" />
              <Skeleton className="h-5 w-20 rounded-full" />
            </div>
          ),
        },
      },
      {
        accessorKey: "isActive",
        id: "isActive",
        header: ({ column }) => <DataGridColumnHeader title={t("tpl.active")} column={column} />,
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
                    onError: (e) => toast.error(e instanceof Error ? e.message : t("tpl.saveError")),
                  }
                )
              }
            />
          )
        },
        enableSorting: true,
        size: 90,
        meta: {
          headerTitle: t("tpl.active"),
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
              disabled={row.original.isSystem}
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
              disabled={row.original.isSystem}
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
        title={t("tpl.title")}
        description={t("tpl.fallbackHint")}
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
              {t("tpl.create")}
            </Button>
          ) : null
        }
        columns={columns}
        rows={items}
        isLoading={isLoading}
        blocked={
          blocked ? (
            <span className="inline-flex flex-col items-center gap-2">
              <FileTextIcon className="size-8 opacity-40" aria-hidden="true" />
              {blocked}
            </span>
          ) : undefined
        }
        emptyMessage={
          <span className="inline-flex flex-col items-center gap-1">
            <span>{t("tpl.empty")}</span>
            <span className="text-xs">{t("tpl.emptyHint")}</span>
          </span>
        }
        initialSorting={[{ id: "name", desc: false }]}
        getRowId={(row) => row.id}
      />

      <TemplateEditorSheet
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
              toast.success(t("tpl.deleted"))
              setDeleteTarget(null)
            },
            onError: (e) => toast.error(e instanceof Error ? e.message : t("tpl.deleteError")),
          })
        }}
      />
    </>
  )
}

function TemplateEditorSheet({
  open,
  onOpenChange,
  source,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  source: NotificationTemplate | null
}) {
  const { t } = useLanguage()
  const save = useSaveTemplate()
  const preview = usePreviewTemplate()
  const isEdit = source !== null

  const [name, setName] = useState("")
  const [eventType, setEventType] = useState<NotificationEvent>("TICKET_CREATED")
  const [channel, setChannel] = useState<TemplateChannel>("EMAIL")
  const [subject, setSubject] = useState("")
  const [body, setBody] = useState("")
  const [isActive, setIsActive] = useState(true)
  const [previewResult, setPreviewResult] = useState<TemplatePreview | null>(null)
  const { errors, validate, clearError, resetErrors } = useFormErrors()

  // 同 AnnouncementEditorSheet：打开时按 source 灌一次表单
  const [loadedId, setLoadedId] = useState<string | null>(null)
  const targetId = source?.id ?? "__new__"
  if (open && loadedId !== targetId) {
    setLoadedId(targetId)
    setName(source?.name ?? "")
    setEventType(source?.eventType ?? "TICKET_CREATED")
    setChannel(source?.channel ?? "EMAIL")
    setSubject(source?.content?.subject ?? "")
    setBody(source?.content?.body ?? "")
    setIsActive(source?.isActive ?? true)
    resetErrors()
  }

  // 同后端 contentSchema：空字段不发，标题正文不能同时为空
  const content = {
    subject: subject.trim() || undefined,
    body: body.trim() || undefined,
  }

  const rules = {
    "tpl-name": () => (name.trim() ? undefined : t("tpl.nameRequired")),
    "tpl-body": () =>
      content.subject || content.body
        ? undefined
        : t("tpl.contentRequired"),
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || save.isPending) return
    save.mutate(
      { id: source?.id, name: name.trim(), eventType, channel, content, isActive },
      {
        onSuccess: () => {
          toast.success(t("tpl.saved"))
          setLoadedId(null)
          onOpenChange(false)
        },
        onError: (e) => toast.error(e instanceof Error ? e.message : t("tpl.saveError")),
      }
    )
  }

  function handlePreview() {
    if (!validate({ "tpl-body": rules["tpl-body"] }) || preview.isPending) return
    preview.mutate(content, {
      onSuccess: (result) => result && setPreviewResult(result),
      onError: (e) => toast.error(e instanceof Error ? e.message : t("tpl.previewError")),
    })
  }

  return (
    <>
      <EditorSheet
        open={open}
        onOpenChange={(next) => {
          if (!next) setLoadedId(null)
          onOpenChange(next)
        }}
        title={isEdit ? t("tpl.editTitle") : t("tpl.createTitle")}
        description={t("tpl.dialogHint")}
        formId="notification-template-form"
        onSubmit={handleSubmit}
        pending={save.isPending}
        extraAction={
          <Button
            type="button"
            variant="outline"
            className="w-full"
            disabled={preview.isPending}
            onClick={handlePreview}
          >
            <EyeIcon aria-hidden="true" />
            {t("tpl.preview")}
          </Button>
        }
      >
        <Field className="gap-1.5">
          <FieldLabel htmlFor="tpl-name">{t("tpl.name")}</FieldLabel>
          <Input
            id="tpl-name"
            value={name}
            maxLength={100}
            aria-invalid={Boolean(errors["tpl-name"])}
            onChange={(e) => {
              setName(e.target.value)
              clearError("tpl-name")
            }}
          />
          <FieldError>{errors["tpl-name"]}</FieldError>
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field className="gap-1.5">
            <FieldLabel htmlFor="tpl-event">{t("tpl.event")}</FieldLabel>
            <Select value={eventType} onValueChange={(next) => next && setEventType(next as NotificationEvent)}>
              <SelectTrigger id="tpl-event">
                <SelectValue>{t(`email.event.${eventType}`)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {NOTIFICATION_EVENTS.map((value) => (
                  <SelectItem key={value} value={value}>
                    {t(`email.event.${value}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field className="gap-1.5">
            <FieldLabel htmlFor="tpl-channel">{t("tpl.channel")}</FieldLabel>
            <Select value={channel} onValueChange={(next) => next && setChannel(next as TemplateChannel)}>
              <SelectTrigger id="tpl-channel">
                <SelectValue>{channel}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {NOTIFICATION_TEMPLATE_CHANNELS.map((value) => (
                  <SelectItem key={value} value={value}>
                    {value}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>

        <Field className="gap-1.5">
          <FieldLabel htmlFor="tpl-subject">{t("tpl.subject")}</FieldLabel>
          <Input
            id="tpl-subject"
            className="font-mono text-xs"
            placeholder="[{{ticketNumber}}] {{title}}"
            value={subject}
            maxLength={200}
            onChange={(e) => {
              setSubject(e.target.value)
              clearError("tpl-body")
            }}
          />
        </Field>

        <Field className="gap-1.5">
          <FieldLabel htmlFor="tpl-body">{t("tpl.body")}</FieldLabel>
          <Textarea
            id="tpl-body"
            className="min-h-72 font-mono text-xs"
            rows={8}
            maxLength={20000}
            placeholder={t("tpl.bodyPlaceholder")}
            value={body}
            aria-invalid={Boolean(errors["tpl-body"])}
            onChange={(e) => {
              setBody(e.target.value)
              clearError("tpl-body")
            }}
          />
          <FieldDescription>{t("tpl.bodyHint")}</FieldDescription>
          <FieldError>{errors["tpl-body"]}</FieldError>
        </Field>

        <Field className="gap-1.5">
          <FieldLabel>{t("tpl.variables")}</FieldLabel>
          {/* 同旧页：点一下追加到正文末尾 */}
          <div className="flex flex-wrap gap-1">
            {TEMPLATE_VARIABLES.map((v) => (
              <Badge
                key={v}
                variant="secondary"
                className="cursor-pointer font-mono hover:bg-accent"
                render={<button type="button" />}
                onClick={() => {
                  setBody((prev) => `${prev}{{${v}}}`)
                  clearError("tpl-body")
                }}
              >
                {`{{${v}}}`}
              </Badge>
            ))}
          </div>
        </Field>

        <Field orientation="horizontal" className="items-center gap-2">
          <Switch
            id="tpl-active"
            checked={isActive}
            onCheckedChange={(checked) => setIsActive(checked === true)}
          />
          <FieldLabel htmlFor="tpl-active" className="font-normal">
            {t("tpl.active")}
          </FieldLabel>
        </Field>
      </EditorSheet>

      <Dialog open={previewResult !== null} onOpenChange={(next) => !next && setPreviewResult(null)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("tpl.previewTitle")}</DialogTitle>
            <DialogDescription>{previewResult?.subject || "-"}</DialogDescription>
          </DialogHeader>
          {/*
            模板本体是管理员自己写的 HTML，后端只转义变量值。iframe sandbox 隔离，
            模板里的样式 / 脚本碰不到管理台本身。
          */}
          <iframe
            title={t("tpl.previewTitle")}
            className="h-80 w-full rounded-md border bg-white"
            sandbox=""
            srcDoc={previewResult?.html ?? ""}
          />
        </DialogContent>
      </Dialog>
    </>
  )
}
