// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 知识库表格视图（?view=table）。卡片视图（knowledge-base-grid.tsx）原样保留。
 *
 * 旧页 src/features/knowledge/ 的搜索框与状态筛选在卡片视图里没有位置，落到这里。
 * 外壳是 ReUI block settings-14 的网格（features/settings/components/settings-grid.tsx），
 * 写法照 features/playbooks/playbooks-panel.tsx：卡头右侧放 搜索 + 状态 Select +
 * 分类 Select + 视图切换；新建主按钮留在页头，抽屉状态归 KnowledgeBaseGrid 管，
 * 这里只把「打开哪篇」「编辑哪篇」往上报。
 *
 * 列表走服务端分页 + 搜索 + 状态 / 分类筛选（useKnowledgeTable），网格只端当前页；
 * 页码与防抖搜索的状态归 features/shared/server-list.ts。排序全关：后端没有排序参数，
 * 页内排序只排当前页，会误导。列表按 updatedAt desc 由后端固定。
 * 分类是自由文本，选项要全集，由父级从卡片视图那份全量列表里收好传下来。
 */

import { useMemo, useState } from "react"
import { Link, getRouteApi } from "@tanstack/react-router"
import { type ColumnDef } from "@tanstack/react-table"
import { toast } from "sonner"
import {
  BookOpenIcon,
  PencilIcon,
  SearchIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { isManager } from "@/lib/roles"
import { Badge } from "@/components/reui/badge"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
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
import { DeleteConfirm } from "@/features/settings/components/settings-dialogs"
import { SettingsGrid } from "@/features/settings/components/settings-grid"
import { DateTimeText } from "@/features/shared/date-time"
import { useServerList } from "@/features/shared/server-list"
import { TileIcon } from "@/features/shared/tile-icon"

import { ArticleStatusBadge } from "./article-sheet"
import {
  DEFAULT_TABLE_PARAMS,
  useDeleteArticle,
  useKnowledgeTable,
  type KnowledgeArticleSummary,
  type KnowledgeListParams,
  type KnowledgeListResult,
  type KnowledgeStatus,
} from "../api"

const STATUSES: KnowledgeStatus[] = ["DRAFT", "PUBLISHED", "ARCHIVED"]
const MAX_TAGS = 3
const appRoute = getRouteApi("/_app")

/** 与后端 assertCanEditArticle 同一条规则：作者本人或 SOC_MANAGER / OPS_ADMIN */
export function canEditArticle(
  user: { userId: string; role: string } | null | undefined,
  article: { createdById: string | null }
): boolean {
  return !!user && (article.createdById === user.userId || isManager(user.role))
}

export function KnowledgeTable({
  initialPage,
  categories,
  viewToggle,
  onEdit,
  onDeleted,
}: {
  /** 路由 loader 按 DEFAULT_TABLE_PARAMS 预取的第一页 */
  initialPage?: KnowledgeListResult
  /** 分类筛选的选项全集（当前页凑不齐） */
  categories: string[]
  viewToggle: React.ReactNode
  onEdit: (id: string) => void
  /** 删除成功后由父级清掉 URL 里的 ?article（如果删的正是打开的那篇） */
  onDeleted: (id: string) => void
}) {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const remove = useDeleteArticle()

  const list = useServerList(DEFAULT_TABLE_PARAMS.limit)
  const [statusFilter, setStatusFilter] = useState<KnowledgeStatus | "all">("all")
  const [categoryFilter, setCategoryFilter] = useState("all")
  const [deleteTarget, setDeleteTarget] = useState<KnowledgeArticleSummary | null>(null)

  const params = useMemo<KnowledgeListParams>(
    () => ({
      page: list.page,
      limit: list.limit,
      search: list.search || undefined,
      status: statusFilter === "all" ? undefined : statusFilter,
      category: categoryFilter === "all" ? undefined : categoryFilter,
      sortBy: list.sortBy,
      sortOrder: list.sortOrder,
    }),
    [list.page, list.limit, list.search, statusFilter, categoryFilter, list.sortBy, list.sortOrder]
  )
  // 预取的那一页只在「没动过筛选」时命中，参数要跟 loader 用的 DEFAULT_TABLE_PARAMS 逐字一致
  const { data, isLoading } = useKnowledgeTable(
    params,
    list.isDefault && statusFilter === "all" && categoryFilter === "all" ? initialPage : undefined
  )
  const rows = data?.items ?? []

  const filtered = list.search !== "" || statusFilter !== "all" || categoryFilter !== "all"

  const columns = useMemo<ColumnDef<DataGridFeatures, KnowledgeArticleSummary>[]>(
    () => [
      {
        accessorKey: "title",
        id: "title",
        header: ({ column }) => <DataGridColumnHeader title={t("kb.titleField")} column={column} />,
        cell: ({ row }) => (
          <div className="flex min-w-0 items-center gap-3">
            <TileIcon>
              <BookOpenIcon className="size-4" aria-hidden="true" />
            </TileIcon>
            <div className="flex min-w-0 flex-col gap-0.5">
              {/* 点标题开文章抽屉，走现有 ?article= 参数，跟卡片视图的文章行同一条路 */}
              <Link
                from="/knowledge-base"
                to="."
                search={(prev) => ({ ...prev, article: row.original.id })}
                className="truncate text-sm font-medium text-foreground hover:text-primary"
              >
                {row.original.title}
              </Link>
              <span
                className="truncate text-xs text-muted-foreground"
                title={row.original.summary ?? undefined}
              >
                {row.original.summary || "-"}
              </span>
            </div>
          </div>
        ),
        enableSorting: true,
        size: 300,
        minSize: 220,
        meta: {
          headerTitle: t("kb.titleField"),
          headerClassName: "ps-(--frame-panel-header-px)",
          cellClassName: "ps-(--frame-panel-px)",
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
        accessorKey: "category",
        id: "category",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("kb.categoryField")} column={column} />
        ),
        cell: ({ row }) => <Badge variant="outline">{row.original.category}</Badge>,
        enableSorting: true,
        size: 120,
        meta: {
          headerTitle: t("kb.categoryField"),
          skeleton: <Skeleton className="h-6 w-16 rounded-full" />,
        },
      },
      {
        accessorKey: "status",
        id: "status",
        header: ({ column }) => <DataGridColumnHeader title={t("kb.statusField")} column={column} />,
        cell: ({ row }) => <ArticleStatusBadge status={row.original.status} />,
        enableSorting: true,
        size: 100,
        meta: {
          headerTitle: t("kb.statusField"),
          skeleton: <Skeleton className="h-6 w-14 rounded-full" />,
        },
      },
      {
        accessorKey: "tags",
        id: "tags",
        header: ({ column }) => <DataGridColumnHeader title={t("kb.tags")} column={column} />,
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
        size: 180,
        meta: {
          headerTitle: t("kb.tags"),
          skeleton: (
            <div className="flex flex-wrap items-center gap-1">
              <Skeleton className="h-5 w-14 rounded-full" />
              <Skeleton className="h-5 w-12 rounded-full" />
            </div>
          ),
        },
      },
      {
        id: "helpfulCount",
        accessorFn: (row) => row.helpfulCount - row.notHelpfulCount,
        header: ({ column }) => (
          <DataGridColumnHeader title={t("kb.feedback")} column={column} />
        ),
        cell: ({ row }) => (
          <div className="flex items-center gap-3 text-sm tabular-nums text-muted-foreground">
            <span className="inline-flex items-center gap-1" title={t("kb.helpful")}>
              <ThumbsUpIcon className="size-3.5" aria-hidden="true" />
              {row.original.helpfulCount}
            </span>
            <span className="inline-flex items-center gap-1" title={t("kb.notHelpful")}>
              <ThumbsDownIcon className="size-3.5" aria-hidden="true" />
              {row.original.notHelpfulCount}
            </span>
          </div>
        ),
        enableSorting: true,
        size: 110,
        meta: {
          headerTitle: t("kb.feedback"),
          skeleton: <Skeleton className="h-4 w-16" />,
        },
      },
      {
        accessorKey: "updatedAt",
        id: "updatedAt",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("kb.updatedAt")} column={column} />
        ),
        cell: ({ row }) => (
          <DateTimeText value={row.original.updatedAt} className="text-sm tabular-nums" />
        ),
        enableSorting: true,
        size: 160,
        meta: {
          headerTitle: t("kb.updatedAt"),
          skeleton: <Skeleton className="h-4 w-28" />,
        },
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) =>
          canEditArticle(user, row.original) ? (
            <div className="flex justify-end gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("kb.edit")}
                onClick={() => onEdit(row.original.id)}
              >
                <PencilIcon aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("kb.delete")}
                onClick={() => setDeleteTarget(row.original)}
              >
                <Trash2Icon aria-hidden="true" />
              </Button>
            </div>
          ) : null,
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
    [t, onEdit, user]
  )

  return (
    <>
      <SettingsGrid
        title={t("kb.listTitle")}
        action={
          <>
            <InputGroup className="w-full min-w-52 sm:w-60">
              <InputGroupAddon align="inline-start">
                <SearchIcon aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                placeholder={t("kb.searchPlaceholder")}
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
                setStatusFilter(next as KnowledgeStatus | "all")
                list.resetToFirstPage()
              }}
            >
              <SelectTrigger className="w-32" aria-label={t("kb.statusField")}>
                <SelectValue>
                  {statusFilter === "all"
                    ? t("kb.filterAll")
                    : t(`common.status.${statusFilter}`)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("kb.filterAll")}</SelectItem>
                {STATUSES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {t(`common.status.${value}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={categoryFilter}
              onValueChange={(next) => {
                if (!next) return
                setCategoryFilter(next)
                list.resetToFirstPage()
              }}
            >
              <SelectTrigger className="w-36" aria-label={t("kb.categoryField")}>
                <SelectValue>
                  {categoryFilter === "all" ? t("kb.allCategories") : categoryFilter}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("kb.allCategories")}</SelectItem>
                {categories.map((value) => (
                  <SelectItem key={value} value={value}>
                    {value}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {viewToggle}
          </>
        }
        columns={columns}
        rows={rows}
        isLoading={isLoading}
        emptyMessage={
          filtered ? (
            <span>{t("kb.emptyFiltered")}</span>
          ) : (
            <span className="inline-flex flex-col items-center gap-1">
              <span>{t("kb.empty")}</span>
              <span className="text-xs text-muted-foreground">{t("kb.emptyHint")}</span>
            </span>
          )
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

      <DeleteConfirm
        name={deleteTarget?.title ?? null}
        pending={remove.isPending}
        onOpenChange={(next) => {
          if (!next) setDeleteTarget(null)
        }}
        onConfirm={() => {
          if (!deleteTarget) return
          const id = deleteTarget.id
          remove.mutate(id, {
            onSuccess: () => {
              toast.success(t("kb.deleted"), { description: deleteTarget.title })
              setDeleteTarget(null)
              onDeleted(id)
            },
            onError: (e) => toast.error(e instanceof Error ? e.message : t("common.loadError")),
          })
        }}
      />
    </>
  )
}
