// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 表格视图：settings-14 的壳（features/settings/components/settings-grid.tsx），
 * 列：编号 / 标题 + 描述副行 / 状态 / 优先级或风险 / 类型（变更）/ 关联工单数 /
 * 创建人 + 时间 / 速览。点标题或速览按钮打开详情抽屉。
 *
 * 服务端分页 + 搜索 + 状态筛选（页码状态归 itsm-page 的 useServerList，抽屉要从同一份
 * 列表里找记录）。排序全关：后端没有排序参数，只排当前页会误导。
 */

import { useMemo, type ReactNode } from "react"
import { type ColumnDef } from "@tanstack/react-table"
import { LinkIcon, PanelRightOpenIcon, SearchIcon, XIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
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
import { DateTimeText } from "@/features/shared/date-time"
import { SettingsGrid } from "@/features/settings/components/settings-grid"
import { type useServerList } from "@/features/shared/server-list"

import { CHANGE_STATUSES, PROBLEM_STATUSES, isChange, itemNumber, type ItsmItem, type ItsmKind } from "../api"
import { ChangeTypeBadge, ItsmStatusBadge, PriorityBadge, RiskBadge } from "./badges"
import { statusKey } from "./data"

export function ItsmTable({
  kind,
  items,
  total,
  totalPages,
  isLoading,
  blocked,
  action,
  list,
  statusFilter,
  onStatusFilterChange,
  onOpen,
}: {
  kind: ItsmKind
  /** 当前页 */
  items: ItsmItem[]
  total: number
  totalPages: number
  isLoading: boolean
  blocked?: ReactNode
  /** 卡头右侧：种类切换 + 视图切换 */
  action?: ReactNode
  list: ReturnType<typeof useServerList>
  /** "all" 或某个状态值 */
  statusFilter: string
  onStatusFilterChange: (next: string) => void
  onOpen: (item: ItsmItem) => void
}) {
  const { t } = useLanguage()
  const isProblem = kind === "problems"
  const statuses: readonly string[] = isProblem ? PROBLEM_STATUSES : CHANGE_STATUSES

  const columns = useMemo<ColumnDef<DataGridFeatures, ItsmItem>[]>(
    () => [
      {
        id: "number",
        accessorFn: (row) => itemNumber(row),
        header: ({ column }) => <DataGridColumnHeader title={t("itsm.fieldNumber")} column={column} />,
        cell: ({ row }) => (
          <span className="text-muted-foreground font-mono text-xs">{itemNumber(row.original)}</span>
        ),
        enableSorting: false,
        size: 120,
        meta: {
          headerTitle: t("itsm.fieldNumber"),
          headerClassName: "ps-(--frame-panel-header-px)",
          cellClassName: "ps-(--frame-panel-px)",
          skeleton: <Skeleton className="h-3.5 w-16" />,
        },
      },
      {
        accessorKey: "title",
        id: "title",
        header: ({ column }) => <DataGridColumnHeader title={t("itsm.fieldTitle")} column={column} />,
        cell: ({ row }) => (
          <button
            type="button"
            className="flex min-w-0 flex-col gap-0.5 text-left"
            onClick={() => onOpen(row.original)}
          >
            <span className="text-foreground truncate text-sm font-medium hover:underline">{row.original.title}</span>
            <span className="text-muted-foreground truncate text-xs" title={row.original.description}>
              {row.original.description}
            </span>
          </button>
        ),
        enableSorting: true,
        size: 320,
        minSize: 220,
        meta: {
          headerTitle: t("itsm.fieldTitle"),
          skeleton: (
            <div className="flex min-w-0 flex-col gap-0.5">
              <Skeleton className="h-3.5 w-40" />
              <Skeleton className="h-3 w-56" />
            </div>
          ),
        },
      },
      {
        accessorKey: "status",
        id: "status",
        header: ({ column }) => <DataGridColumnHeader title={t("itsm.fieldStatus")} column={column} />,
        cell: ({ row }) => <ItsmStatusBadge kind={kind} status={row.original.status} />,
        enableSorting: true,
        size: 120,
        meta: { headerTitle: t("itsm.fieldStatus"), skeleton: <Skeleton className="h-5 w-16 rounded-full" /> },
      },
      isProblem
        ? {
            accessorKey: "priority",
            id: "priority",
            header: ({ column }) => <DataGridColumnHeader title={t("itsm.fieldPriority")} column={column} />,
            cell: ({ row }) =>
              isChange(row.original) ? null : <PriorityBadge priority={row.original.priority} t={t} />,
            enableSorting: true,
            size: 110,
            meta: { headerTitle: t("itsm.fieldPriority"), skeleton: <Skeleton className="h-5 w-14 rounded-full" /> },
          }
        : {
            accessorKey: "risk",
            id: "risk",
            header: ({ column }) => <DataGridColumnHeader title={t("itsm.fieldRisk")} column={column} />,
            cell: ({ row }) => (isChange(row.original) ? <RiskBadge risk={row.original.risk} /> : null),
            enableSorting: true,
            size: 110,
            meta: { headerTitle: t("itsm.fieldRisk"), skeleton: <Skeleton className="h-5 w-14 rounded-full" /> },
          },
      ...(isProblem
        ? []
        : [
            {
              accessorKey: "type",
              id: "type",
              header: ({ column }) => <DataGridColumnHeader title={t("itsm.fieldType")} column={column} />,
              cell: ({ row }) => (isChange(row.original) ? <ChangeTypeBadge type={row.original.type} /> : null),
              enableSorting: true,
              size: 120,
              meta: { headerTitle: t("itsm.fieldType"), skeleton: <Skeleton className="h-5 w-16 rounded-full" /> },
            } satisfies ColumnDef<DataGridFeatures, ItsmItem>,
          ]),
      {
        id: "tickets",
        accessorFn: (row) => row.ticketIds.length,
        header: ({ column }) => <DataGridColumnHeader title={t("itsm.relatedTickets")} column={column} />,
        cell: ({ row }) => (
          <span className="text-muted-foreground inline-flex items-center gap-1 text-sm tabular-nums">
            <LinkIcon className="size-3.5" aria-hidden="true" />
            {row.original.ticketIds.length}
          </span>
        ),
        enableSorting: false,
        size: 100,
        meta: { headerTitle: t("itsm.relatedTickets"), skeleton: <Skeleton className="h-4 w-8" /> },
      },
      {
        accessorKey: "createdAt",
        id: "createdAt",
        header: ({ column }) => <DataGridColumnHeader title={t("detail.creator")} column={column} />,
        cell: ({ row }) => (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-sm">{row.original.createdByName ?? t("detail.system")}</span>
            <DateTimeText value={row.original.createdAt} className="text-muted-foreground text-xs tabular-nums" />
          </div>
        ),
        enableSorting: true,
        size: 170,
        meta: {
          headerTitle: t("detail.creator"),
          skeleton: (
            <div className="flex flex-col gap-0.5">
              <Skeleton className="h-3.5 w-16" />
              <Skeleton className="h-3 w-24" />
            </div>
          ),
        },
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) => (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={t("tickets.quickView")}
            title={t("tickets.quickView")}
            onClick={() => onOpen(row.original)}
          >
            <PanelRightOpenIcon aria-hidden="true" />
          </Button>
        ),
        enableSorting: false,
        enableResizing: false,
        size: 56,
        meta: {
          cellClassName: "pe-(--frame-panel-px) text-end",
          skeleton: <Skeleton className="size-6 rounded" />,
        },
      },
    ],
    [t, kind, isProblem, onOpen]
  )

  return (
    <SettingsGrid
      title={isProblem ? t("itsm.tabProblems") : t("itsm.tabChanges")}
      description={isProblem ? t("itsm.problemHint") : t("itsm.changeHint")}
      action={
        <>
          <InputGroup className="w-full min-w-52 sm:w-60">
            <InputGroupAddon align="inline-start">
              <SearchIcon aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              placeholder={t("itsm.searchPlaceholder")}
              aria-label={t("common.search")}
              value={list.searchInput}
              onChange={(event) => list.setSearchInput(event.target.value)}
            />
            {list.searchInput.length > 0 && (
              <InputGroupAddon align="inline-end">
                <InputGroupButton aria-label={t("common.clear")} size="icon-xs" onClick={list.clearSearch}>
                  <XIcon aria-hidden="true" />
                </InputGroupButton>
              </InputGroupAddon>
            )}
          </InputGroup>
          <Select
            value={statusFilter}
            onValueChange={(next) => {
              if (next) onStatusFilterChange(next)
            }}
          >
            <SelectTrigger className="w-36" aria-label={t("itsm.fieldStatus")}>
              <SelectValue>
                {statusFilter === "all" ? t("tickets.allStatus") : t(statusKey(kind, statusFilter), statusFilter)}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("tickets.allStatus")}</SelectItem>
              {statuses.map((value) => (
                <SelectItem key={value} value={value}>
                  {t(statusKey(kind, value), value)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {action}
        </>
      }
      columns={columns}
      rows={items}
      isLoading={isLoading}
      blocked={blocked}
      emptyMessage={t("itsm.empty")}
      initialSorting={[]}
      getRowId={(row) => row.id}
      server={{
        pagination: list.pagination,
        onPaginationChange: list.setPagination,
        total,
        totalPages,
        sorting: list.sorting,
        onSortingChange: list.setSorting,
      }}
    />
  )
}
