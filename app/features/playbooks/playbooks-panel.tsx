// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 处置剧本：旧页 src/features/playbooks/index.tsx 的移植。
 *
 * 能力逐项对齐：列表（标题 + 描述、状态、步骤数、预计耗时、标签、使用次数 / 上次
 * 使用）、搜索（标题 / 描述）、状态筛选、分页、从模板新建、新建、编辑、复制、删除。
 * 旧页的「应用此剧本」（POST /:id/use）与只读详情弹窗不做：套用在工单详情页做。
 *
 * 外壳是 ReUI block settings-14 的网格（features/settings/components/settings-grid.tsx），
 * 卡头右侧的 action 位放 搜索框 + 状态 Select + 「从模板新建」；「新建剧本」主按钮
 * 在页头，PageHeader 挪进这里跟知识库一样，因为它开的抽屉状态归本面板管。
 * 搜索 / 状态筛选 / 分页都在服务端（api.ts），排序只在当前页内。
 */

import { useMemo, useState } from "react"
import { getRouteApi } from "@tanstack/react-router"
import { type ColumnDef } from "@tanstack/react-table"
import { toast } from "sonner"
import {
  BookOpenCheckIcon,
  CopyIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  SparklesIcon,
  Trash2Icon,
  XIcon,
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
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { formatMinutes } from "@/features/automation/sla/sla-rules-panel"
import { DeleteConfirm } from "@/features/settings/components/settings-dialogs"
import { SettingsGrid } from "@/features/settings/components/settings-grid"
import { DateTimeText } from "@/features/shared/date-time"
import { PageHeader } from "@/features/shared/page-header"
import { useServerList } from "@/features/shared/server-list"
import { TileIcon } from "@/features/shared/tile-icon"

import {
  DEFAULT_LIST_PARAMS,
  PLAYBOOK_STATUSES,
  useDeletePlaybook,
  useDuplicatePlaybook,
  usePlaybooks,
  type Playbook,
  type PlaybookListParams,
  type PlaybookStatus,
  type PlaybooksResult,
} from "./api"
import type { PlaybookTemplate } from "./data"
import {
  EMPTY_DRAFT,
  PlaybookSheet,
  draftFromPlaybook,
  draftFromTemplate,
  type PlaybookDraft,
} from "./playbook-sheet"
import { TemplateLibraryDialog } from "./template-library-dialog"

/** 同知识库 article-sheet.tsx 的档位 */
const STATUS_BADGE: Record<PlaybookStatus, "warning-outline" | "success-outline" | "outline"> = {
  DRAFT: "warning-outline",
  PUBLISHED: "success-outline",
  ARCHIVED: "outline",
}

const MAX_TAGS = 3

const appRoute = getRouteApi("/_app")
/** 与 server/routes/playbooks.ts 的 PLAYBOOK_WRITE_ROLES 一致 */
const WRITE_ROLES = new Set(["L2_ANALYST", "L3_EXPERT", "SOC_MANAGER", "OPS_ADMIN"])

export function PlaybooksPanel({ initialData }: { initialData?: PlaybooksResult }) {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const canWrite = WRITE_ROLES.has(user?.role ?? "")
  const remove = useDeletePlaybook()
  const duplicate = useDuplicatePlaybook()

  const list = useServerList(DEFAULT_LIST_PARAMS.limit)
  const [statusFilter, setStatusFilter] = useState<PlaybookStatus | "all">("all")
  const params = useMemo<PlaybookListParams>(
    () => ({
      page: list.page,
      limit: list.limit,
      search: list.search || undefined,
      status: statusFilter === "all" ? undefined : statusFilter,
      sortBy: list.sortBy,
      sortOrder: list.sortOrder,
    }),
    [list.page, list.limit, list.search, statusFilter, list.sortBy, list.sortOrder]
  )
  // 预取的那一页只在「没动过筛选」时命中，参数要跟 loader 用的 DEFAULT_LIST_PARAMS 逐字一致
  const { data, isLoading, error } = usePlaybooks(
    params,
    list.isDefault && statusFilter === "all" ? initialData : undefined
  )
  const [templateOpen, setTemplateOpen] = useState(false)
  const [editorOpen, setEditorOpen] = useState(false)
  const [draft, setDraft] = useState<PlaybookDraft>(EMPTY_DRAFT)
  const [deleteTarget, setDeleteTarget] = useState<Playbook | null>(null)

  const blocked =
    data?.forbidden ??
    (error ? (error instanceof Error ? error.message : t("common.loadError")) : null)
  const items = data?.items ?? []

  function openEditor(next: PlaybookDraft) {
    setDraft(next)
    setTemplateOpen(false)
    setEditorOpen(true)
  }

  function applyTemplate(tpl: PlaybookTemplate) {
    openEditor(draftFromTemplate(tpl))
  }

  const columns = useMemo<ColumnDef<DataGridFeatures, Playbook>[]>(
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
        header: ({ column }) => <DataGridColumnHeader title={t("pb.titleField")} column={column} />,
        cell: ({ row }) => (
          <div className="flex min-w-0 items-center gap-3">
            <TileIcon>
              <BookOpenCheckIcon className="size-4" aria-hidden="true" />
            </TileIcon>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-sm font-medium text-foreground">{row.original.title}</span>
              <span
                className="truncate text-xs text-muted-foreground"
                title={row.original.description ?? undefined}
              >
                {row.original.description || "-"}
              </span>
            </div>
          </div>
        ),
        enableSorting: true,
        size: 300,
        minSize: 220,
        meta: {
          headerTitle: t("pb.titleField"),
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
        accessorKey: "status",
        id: "status",
        header: ({ column }) => <DataGridColumnHeader title={t("pb.statusField")} column={column} />,
        cell: ({ row }) => (
          <Badge variant={STATUS_BADGE[row.original.status] ?? "outline"}>
            {t(`common.status.${row.original.status}`)}
          </Badge>
        ),
        enableSorting: true,
        size: 100,
        meta: {
          headerTitle: t("pb.statusField"),
          skeleton: <Skeleton className="h-6 w-14 rounded-full" />,
        },
      },
      {
        id: "steps",
        accessorFn: (row) => row.steps.length,
        header: ({ column }) => <DataGridColumnHeader title={t("pb.steps")} column={column} />,
        cell: ({ row }) => (
          <span className="text-sm tabular-nums">
            {row.original.steps.length} {t("pb.stepsUnit")}
          </span>
        ),
        enableSorting: false,
        size: 90,
        meta: {
          headerTitle: t("pb.steps"),
          skeleton: <Skeleton className="h-4 w-10" />,
        },
      },
      {
        accessorKey: "estimatedDuration",
        id: "estimatedDuration",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("pb.colDuration")} column={column} />
        ),
        cell: ({ row }) =>
          row.original.estimatedDuration > 0 ? (
            <span className="text-sm tabular-nums">
              {formatMinutes(row.original.estimatedDuration, t)}
            </span>
          ) : (
            <span className="text-sm text-muted-foreground">-</span>
          ),
        enableSorting: true,
        size: 110,
        meta: {
          headerTitle: t("pb.colDuration"),
          skeleton: <Skeleton className="h-4 w-14" />,
        },
      },
      {
        accessorKey: "tags",
        id: "tags",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("pb.colTags")} column={column} />
        ),
        cell: ({ row }) => {
          const tags = row.original.tags
          if (!tags.length) return <span className="text-sm text-muted-foreground">-</span>
          return (
            <div className="flex flex-wrap items-center gap-1">
              {tags.slice(0, MAX_TAGS).map((tag) => (
                <Badge key={tag} variant="outline">
                  {tag}
                </Badge>
              ))}
              {tags.length > MAX_TAGS ? (
                <Badge variant="outline" title={tags.slice(MAX_TAGS).join(", ")}>
                  +{tags.length - MAX_TAGS}
                </Badge>
              ) : null}
            </div>
          )
        },
        enableSorting: false,
        size: 200,
        meta: {
          headerTitle: t("pb.colTags"),
          skeleton: (
            <div className="flex flex-wrap items-center gap-1">
              <Skeleton className="h-5 w-14 rounded-full" />
              <Skeleton className="h-5 w-12 rounded-full" />
            </div>
          ),
        },
      },
      {
        accessorKey: "usageCount",
        id: "usageCount",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("pb.colUsage")} column={column} />
        ),
        cell: ({ row }) => (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm tabular-nums">
              {t("pb.usageTimes", String(row.original.usageCount))}
            </span>
            {row.original.lastUsedAt ? (
              <DateTimeText
                value={row.original.lastUsedAt}
                className="text-xs tabular-nums text-muted-foreground"
              />
            ) : (
              <span className="text-xs text-muted-foreground">{t("pb.neverUsed")}</span>
            )}
          </div>
        ),
        enableSorting: true,
        size: 150,
        meta: {
          headerTitle: t("pb.colUsage"),
          skeleton: (
            <div className="flex flex-col gap-0.5">
              <Skeleton className="h-3.5 w-10" />
              <Skeleton className="h-3 w-24" />
            </div>
          ),
        },
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) => canWrite ? (
          <div className="flex justify-end gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("common.edit")}
              onClick={() => openEditor(draftFromPlaybook(row.original))}
            >
              <PencilIcon aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("pb.duplicate")}
              disabled={duplicate.isPending}
              onClick={() =>
                duplicate.mutate(
                  { source: row.original, suffix: t("pb.copySuffix") },
                  {
                    onSuccess: () => toast.success(t("common.created")),
                    onError: (e) =>
                      toast.error(e instanceof Error ? e.message : t("common.loadError")),
                  }
                )
              }
            >
              <CopyIcon aria-hidden="true" />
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
        size: 120,
        meta: {
          headerClassName: "pe-(--frame-panel-header-px)",
          cellClassName: "pe-(--frame-panel-px)",
          skeleton: <Skeleton className="ms-auto size-7 rounded" />,
        },
      },
    ],
    [t, duplicate.isPending, canWrite]
  )

  return (
    <>
      <PageHeader
        page={t("pb.title")}
        action={
          !blocked && canWrite ? (
            <Button type="button" size="default" onClick={() => openEditor({ ...EMPTY_DRAFT })}>
              <PlusIcon aria-hidden="true" />
              {t("pb.create")}
            </Button>
          ) : undefined
        }
      />

      <SettingsGrid
        title={t("pb.listTitle")}
        action={
          <>
            <InputGroup className="w-full min-w-52 sm:w-60">
              <InputGroupAddon align="inline-start">
                <SearchIcon aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                placeholder={t("pb.searchPlaceholder")}
                aria-label={t("common.search")}
                value={list.searchInput}
                onChange={(event) => list.setSearchInput(event.target.value)}
              />
              {list.searchInput.length > 0 && (
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    aria-label={t("common.clear")}
                    size="icon-xs"
                    onClick={list.clearSearch}
                  >
                    <XIcon aria-hidden="true" />
                  </InputGroupButton>
                </InputGroupAddon>
              )}
            </InputGroup>
            <Select
              value={statusFilter}
              onValueChange={(next) => {
                if (!next) return
                setStatusFilter(next as PlaybookStatus | "all")
                list.resetToFirstPage()
              }}
            >
              <SelectTrigger className="w-32" aria-label={t("pb.statusField")}>
                <SelectValue>
                  {statusFilter === "all" ? t("pb.filterAll") : t(`common.status.${statusFilter}`)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("pb.filterAll")}</SelectItem>
                {PLAYBOOK_STATUSES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {t(`common.status.${value}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!blocked && canWrite ? (
              <Button
                type="button"
                variant="outline"
                size="default"
                onClick={() => setTemplateOpen(true)}
              >
                <SparklesIcon aria-hidden="true" />
                {t("pb.fromTemplate")}
              </Button>
            ) : null}
          </>
        }
        columns={columns}
        rows={items}
        isLoading={isLoading}
        blocked={
          blocked ? (
            <span className="inline-flex flex-col items-center gap-2">
              <BookOpenCheckIcon className="size-8 opacity-40" aria-hidden="true" />
              {blocked}
            </span>
          ) : undefined
        }
        emptyMessage={
          <span className="inline-flex flex-col items-center gap-1">
            <span>{t("pb.empty")}</span>
            <span className="text-xs text-muted-foreground">{t("pb.emptyHint")}</span>
          </span>
        }
        initialSorting={[]}
        getRowId={(row) => row.id}
        server={{
          pagination: list.pagination,
          onPaginationChange: list.setPagination,
          total: data?.total ?? 0,
          totalPages: data?.totalPages ?? 1,
          sorting: list.sorting,
          onSortingChange: list.setSorting,
        }}
      />

      <TemplateLibraryDialog
        open={templateOpen}
        onOpenChange={setTemplateOpen}
        onUseTemplate={applyTemplate}
        onBlank={() => openEditor({ ...EMPTY_DRAFT })}
      />

      <PlaybookSheet open={editorOpen} onOpenChange={setEditorOpen} draft={draft} />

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
            onError: (e) => toast.error(e instanceof Error ? e.message : t("common.loadError")),
          })
        }}
      />
    </>
  )
}
