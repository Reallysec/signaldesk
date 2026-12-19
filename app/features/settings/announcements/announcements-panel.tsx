// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 站内公告：旧页 src/features/settings/announcements/index.tsx 的移植。
 *
 * 能力逐项对齐：管理端全量列表（标题、正文、级别、发布 / 过期时间、可见角色）、
 * 发布、编辑、删除；发布时间默认「现在」；过期留空即长期有效；可见角色空即全员。
 *
 * 外壳是 ReUI block settings-14 的网格（../components/settings-grid.tsx），列的
 * 单元格写法取自 block 的 columns.tsx：勾选列、名称 + 副行 + 图标列、编辑图标列。
 * block 的行 Switch 去掉：Announcement 没有 isActive 一类字段。旧页的卡片列表
 * 不是模板模块，不保留；删除从直接执行改成 DeleteConfirm 二次确认。
 *
 * 时间用原生 datetime-local：它吃本地时间不带时区，所以进出都要按显示时区换算，
 * 见 shared/date-time.tsx 的 toLocalInput / fromLocalInput。
 */

import { useMemo, useState, type FormEvent } from "react"
import { type ColumnDef } from "@tanstack/react-table"
import { toast } from "sonner"
import {
  InfoIcon,
  MegaphoneIcon,
  OctagonAlertIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
import {
  DataGridTableRowSelect,
  DataGridTableRowSelectAll,
} from "@/components/reui/data-grid/data-grid-table"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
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
import { Textarea } from "@/components/ui/textarea"
import { DateTimeText, fromLocalInput, toLocalInput } from "@/features/shared/date-time"
import { TileIcon } from "@/features/shared/tile-icon"
import { useFormErrors } from "@/features/shared/use-form-errors"
import { ROLE_LABEL_KEY, ROLE_ORDER } from "@/features/team/components/data"
import type { UserRole } from "@/features/team/api"

import { DeleteConfirm, EditorSheet } from "../components/settings-dialogs"
import { SettingsGrid } from "../components/settings-grid"
import {
  ANNOUNCEMENT_LEVELS,
  useAnnouncements,
  useDeleteAnnouncement,
  useSaveAnnouncement,
  type Announcement,
  type AnnouncementLevel,
  type AnnouncementsResult,
} from "./api"

const LEVEL_BADGE: Record<AnnouncementLevel, "info-light" | "warning-light" | "destructive-light"> = {
  INFO: "info-light",
  WARNING: "warning-light",
  CRITICAL: "destructive-light",
}

const LEVEL_ICON = {
  INFO: InfoIcon,
  WARNING: TriangleAlertIcon,
  CRITICAL: OctagonAlertIcon,
} as const

export function AnnouncementsPanel({
  canManage,
  initialData,
}: {
  canManage: boolean
  initialData?: AnnouncementsResult
}) {
  const { t } = useLanguage()
  const { data, isLoading, error } = useAnnouncements(initialData)
  const remove = useDeleteAnnouncement()

  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<Announcement | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Announcement | null>(null)

  const blocked = !canManage
    ? t("announcement.managerOnly")
    : (data?.forbidden ?? (error ? (error instanceof Error ? error.message : t("announcement.loadError")) : null))

  const items = data?.items ?? []

  const columns = useMemo<ColumnDef<DataGridFeatures, Announcement>[]>(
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
        accessorKey: "title",
        id: "title",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("announcement.fieldTitle")} column={column} />
        ),
        cell: ({ row }) => {
          const Icon = LEVEL_ICON[row.original.level]
          return (
            <div className="flex min-w-0 items-center gap-3">
              <TileIcon>
                <Icon className="size-4" aria-hidden="true" />
              </TileIcon>
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate text-sm font-medium text-foreground">
                  {row.original.title}
                </span>
                <span className="truncate text-xs text-muted-foreground" title={row.original.content}>
                  {row.original.content}
                </span>
              </div>
            </div>
          )
        },
        enableSorting: true,
        size: 320,
        minSize: 220,
        meta: {
          headerTitle: t("announcement.fieldTitle"),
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
        accessorKey: "level",
        id: "level",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("announcement.fieldLevel")} column={column} />
        ),
        cell: ({ row }) => (
          <Badge variant={LEVEL_BADGE[row.original.level]}>
            {t(`announcement.level.${row.original.level}`)}
          </Badge>
        ),
        enableSorting: true,
        size: 100,
        meta: {
          headerTitle: t("announcement.fieldLevel"),
          skeleton: <Skeleton className="h-6 w-14 rounded-full" />,
        },
      },
      {
        accessorKey: "publishAt",
        id: "publishAt",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("announcement.fieldPublishAt")} column={column} />
        ),
        cell: ({ row }) => <DateTimeText value={row.original.publishAt} className="text-sm tabular-nums" />,
        enableSorting: true,
        size: 150,
        meta: {
          headerTitle: t("announcement.fieldPublishAt"),
          skeleton: <Skeleton className="h-4 w-28" />,
        },
      },
      {
        accessorKey: "expireAt",
        id: "expireAt",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("announcement.fieldExpireAt")} column={column} />
        ),
        cell: ({ row }) =>
          row.original.expireAt ? (
            <DateTimeText value={row.original.expireAt} className="text-sm tabular-nums" />
          ) : (
            <span className="text-sm text-muted-foreground">{t("announcement.noExpiry")}</span>
          ),
        enableSorting: true,
        size: 150,
        meta: {
          headerTitle: t("announcement.fieldExpireAt"),
          skeleton: <Skeleton className="h-4 w-28" />,
        },
      },
      {
        accessorKey: "audienceRoles",
        id: "audienceRoles",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("announcement.fieldAudience")} column={column} />
        ),
        cell: ({ row }) =>
          row.original.audienceRoles.length ? (
            <div className="flex flex-wrap items-center gap-1">
              {row.original.audienceRoles.map((role) => (
                <Badge key={role} variant="outline">
                  {t(ROLE_LABEL_KEY[role] ?? role, role)}
                </Badge>
              ))}
            </div>
          ) : (
            <span className="text-sm text-muted-foreground">{t("announcement.audienceAll")}</span>
          ),
        enableSorting: false,
        size: 220,
        meta: {
          headerTitle: t("announcement.fieldAudience"),
          skeleton: (
            <div className="flex flex-wrap items-center gap-1">
              <Skeleton className="h-5 w-16 rounded-full" />
              <Skeleton className="h-5 w-20 rounded-full" />
            </div>
          ),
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
    [t]
  )

  return (
    <>
      <SettingsGrid
        title={t("announcement.title")}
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
              {t("announcement.create")}
            </Button>
          ) : null
        }
        columns={columns}
        rows={items}
        isLoading={isLoading}
        blocked={
          blocked ? (
            <span className="inline-flex flex-col items-center gap-2">
              <MegaphoneIcon className="size-8 opacity-40" aria-hidden="true" />
              {blocked}
            </span>
          ) : undefined
        }
        emptyMessage={t("announcement.empty")}
        initialSorting={[{ id: "publishAt", desc: true }]}
        getRowId={(row) => row.id}
      />

      <AnnouncementEditorSheet
        open={editorOpen}
        onOpenChange={(next) => {
          setEditorOpen(next)
          if (!next) setEditing(null)
        }}
        source={editing}
      />

      <DeleteConfirm
        name={deleteTarget?.title ?? null}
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
            onError: (e) =>
              toast.error(e instanceof Error ? e.message : t("announcement.deleteError")),
          })
        }}
      />
    </>
  )
}

function AnnouncementEditorSheet({
  open,
  onOpenChange,
  source,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  source: Announcement | null
}) {
  const { t } = useLanguage()
  const save = useSaveAnnouncement()
  const isEdit = source !== null

  const [title, setTitle] = useState("")
  const [content, setContent] = useState("")
  const [level, setLevel] = useState<AnnouncementLevel>("INFO")
  const [publishAt, setPublishAt] = useState("")
  const [expireAt, setExpireAt] = useState("")
  const [audience, setAudience] = useState<UserRole[]>([])
  const { errors, validate, clearError, resetErrors } = useFormErrors()

  // 同 GroupEditorSheet：打开时按 source 灌一次表单。新建时发布时间默认「现在」，
  // 要在打开那一刻算，模块加载时算会随标签页久开而变旧。
  const [loadedId, setLoadedId] = useState<string | null>(null)
  const targetId = source?.id ?? "__new__"
  if (open && loadedId !== targetId) {
    setLoadedId(targetId)
    setTitle(source?.title ?? "")
    setContent(source?.content ?? "")
    setLevel(source?.level ?? "INFO")
    setPublishAt(toLocalInput(source?.publishAt ?? new Date().toISOString()))
    setExpireAt(toLocalInput(source?.expireAt))
    setAudience(source ? [...source.audienceRoles] : [])
    resetErrors()
  }

  const rules = {
    "an-title": () => (title.trim() ? undefined : t("announcement.titleRequired")),
    "an-content": () => (content.trim() ? undefined : t("announcement.contentRequired")),
    "an-publish": () => (publishAt ? undefined : t("announcement.publishAtRequired")),
    "an-expire": () =>
      expireAt && publishAt && expireAt <= publishAt
        ? t("announcement.expireAfterPublish")
        : undefined,
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || save.isPending) return
    save.mutate(
      {
        id: source?.id,
        title: title.trim(),
        content: content.trim(),
        level,
        audienceRoles: audience,
        publishAt: fromLocalInput(publishAt),
        expireAt: expireAt ? fromLocalInput(expireAt) : null,
      },
      {
        onSuccess: () => {
          toast.success(isEdit ? t("common.updated") : t("common.created"))
          setLoadedId(null)
          onOpenChange(false)
        },
        onError: (e) => toast.error(e instanceof Error ? e.message : t("announcement.saveError")),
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
      title={isEdit ? t("announcement.dialogEdit") : t("announcement.dialogCreate")}
      description={t("announcement.dialogDesc")}
      formId="announcement-form"
      onSubmit={handleSubmit}
      pending={save.isPending}
    >
      <Field className="gap-1.5">
        <FieldLabel htmlFor="an-title">{t("announcement.fieldTitle")}</FieldLabel>
        <Input
          id="an-title"
          value={title}
          maxLength={200}
          aria-invalid={Boolean(errors["an-title"])}
          onChange={(e) => {
            setTitle(e.target.value)
            clearError("an-title")
          }}
        />
        <FieldError>{errors["an-title"]}</FieldError>
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="an-content">{t("announcement.fieldContent")}</FieldLabel>
        <Textarea
          id="an-content"
          className="min-h-60"
          value={content}
          rows={5}
          maxLength={5000}
          aria-invalid={Boolean(errors["an-content"])}
          onChange={(e) => {
            setContent(e.target.value)
            clearError("an-content")
          }}
        />
        <FieldError>{errors["an-content"]}</FieldError>
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="an-level">{t("announcement.fieldLevel")}</FieldLabel>
        <Select value={level} onValueChange={(next) => next && setLevel(next as AnnouncementLevel)}>
          <SelectTrigger id="an-level">
            <SelectValue>{t(`announcement.level.${level}`)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {ANNOUNCEMENT_LEVELS.map((value) => (
              <SelectItem key={value} value={value}>
                {t(`announcement.level.${value}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field className="gap-1.5">
          <FieldLabel htmlFor="an-publish">{t("announcement.fieldPublishAt")}</FieldLabel>
          <Input
            id="an-publish"
            type="datetime-local"
            value={publishAt}
            aria-invalid={Boolean(errors["an-publish"])}
            onChange={(e) => {
              setPublishAt(e.target.value)
              clearError("an-publish")
            }}
          />
          <FieldError>{errors["an-publish"]}</FieldError>
        </Field>
        <Field className="gap-1.5">
          <FieldLabel htmlFor="an-expire">{t("announcement.fieldExpireAt")}</FieldLabel>
          <Input
            id="an-expire"
            type="datetime-local"
            value={expireAt}
            aria-invalid={Boolean(errors["an-expire"])}
            onChange={(e) => {
              setExpireAt(e.target.value)
              clearError("an-expire")
            }}
          />
          <FieldDescription>{t("announcement.expireHint")}</FieldDescription>
          <FieldError>{errors["an-expire"]}</FieldError>
        </Field>
      </div>

      <Field className="gap-1.5">
        <FieldLabel>{t("announcement.fieldAudience")}</FieldLabel>
        <FieldDescription>{t("announcement.audienceHint")}</FieldDescription>
        <div className="grid grid-cols-2 gap-2">
          {ROLE_ORDER.map((role) => (
            <label key={role} className="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox
                checked={audience.includes(role)}
                onCheckedChange={(checked) =>
                  setAudience((prev) =>
                    checked === true ? [...prev, role] : prev.filter((r) => r !== role)
                  )
                }
              />
              {t(ROLE_LABEL_KEY[role])}
            </label>
          ))}
        </div>
      </Field>
    </EditorSheet>
  )
}
