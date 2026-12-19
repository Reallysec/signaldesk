// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Ported from app/features/exceptions/components/exception-grid.tsx
// (ReUI dashboard-1 Exception Queue grid + the `@reui/data-grid-columns-2`
// Settings control that lives in `@/features/shared/grid-settings`).
// Edits:
//   1. Rows come from GET /api/approvals through `useApprovals(params)`; the
//      route loader seeds `initialData` so the SSR pass renders real rows.
//      Paging, search and the status filter run on the server (one page at a
//      time, `useServerList` holds the state); sorting stays on the page.
//      The block's seed array, local add / edit / delete and the Escalate
//      confirmation are gone: an approval is created through the create sheet
//      and decided or withdrawn from the detail sheet, both POST endpoints.
//   2. Two views come in through `view` (mine / all) and the card header
//      carries the shared ViewToggle on its right, the same place the tickets
//      and team pages put it. The primary button moved up to the page header.
//   3. Status filter is keyed by the backend's ApprovalStatus enum; Refresh is
//      a refetch; Export CSV writes the columns this grid shows.
//   4. Copy is read through `useLanguage().t`; the block's strings were English
//      only. Column ids `id` / `actions` keep the pinned ends.
//   Toolbar, Frame, GridSettings wiring, fill-column CSS, density map and the
//   pinned column order are the block's own.
import {
  FileDownIcon,
  FilterIcon,
  MoreHorizontalIcon,
  RefreshCwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react"
import { useCallback, useMemo, useState, type ReactNode } from "react"
import { Badge } from "@/components/reui/badge"
import {
  dataGridFeatures,
  DataGrid as ReuiDataGrid,
} from "@/components/reui/data-grid/data-grid"
import { DataGridPagination } from "@/components/reui/data-grid/data-grid-pagination"
import { DataGridScrollArea } from "@/components/reui/data-grid/data-grid-scroll-area"
import { DataGridTable } from "@/components/reui/data-grid/data-grid-table"
import {
  Frame,
  FrameDescription,
  FrameFooter,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import {
  useTable,
  type ColumnVisibilityState,
  type RowSelectionState,
  type SortingState,
} from "@tanstack/react-table"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"
import { downloadCsv, toCsv } from "@/features/shared/download-csv"
import { useServerList } from "@/features/shared/server-list"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Label } from "@/components/ui/label"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Separator } from "@/components/ui/separator"
import { TooltipProvider } from "@/components/ui/tooltip"

import { ApprovalCreateSheet } from "./approval-create-sheet"
import { ApprovalDetailSheet } from "./approval-detail-sheet"
import {
  GridSettings,
  type TableDensity,
} from "@/features/shared/grid-settings"
import { usePinnedColumnOrder } from "@/features/shared/use-pinned-column-order"
import {
  DEFAULT_LIST_PARAMS,
  useApprovals,
  type Approval,
  type ApprovalListResult,
  type ApprovalStatus,
  type ApprovalView,
} from "../api"
import {
  STATUS_LABEL_KEY,
  STATUS_ORDER,
  TYPE_LABEL_KEY,
} from "./data"
import {
  approverLabel,
  createApprovalColumns,
  StatusBadge,
  type ApprovalAction,
} from "./approval-columns"
import { copyText } from "@/lib/clipboard"

/**
 * Scopes the fill rule below to this grid: the last CONTENT column stretches to
 * whatever the fixed columns leave over, so the table always ends flush with
 * its panel. The reasoning is in exception-grid.tsx; nothing changed here.
 */
const GRID_FILL_CLASS = "approval-queue-grid"

const GRID_FILL_CSS = [
  "@layer utilities {",
  `.${GRID_FILL_CLASS} colgroup > col:nth-last-child(3)`,
  "{ width: 100% !important }",
  `.${GRID_FILL_CLASS} col[data-slot="data-grid-table-fill-col"]`,
  "{ width: 0 !important }",
  "}",
].join(" ")

const DENSITY_BODY_ROW: Record<TableDensity, string> = {
  compact: "[&>td]:h-16",
  comfortable: "[&>td]:h-20",
}

interface ToolbarProps {
  searchQuery: string
  onSearchChange: (value: string) => void
  selectedStatuses: ApprovalStatus[]
  onStatusChange: (checked: boolean, status: ApprovalStatus) => void
  onClearFilters: () => void
  hasActiveFilters: boolean
  /** 后端按状态的总数；mine 视图全是 PENDING，不给就不显示状态筛选 */
  statusCounts?: Record<string, number>
  /** Built by the parent, where the table instance has its exact type. */
  settingsControl: ReactNode
  onExport: () => void
  onRefresh: () => void
}

function Toolbar({
  searchQuery,
  onSearchChange,
  selectedStatuses,
  onStatusChange,
  onClearFilters,
  hasActiveFilters,
  statusCounts,
  settingsControl,
  onExport,
  onRefresh,
}: ToolbarProps) {
  const { t } = useLanguage()
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <InputGroup className="w-full min-w-52 sm:w-60">
          <InputGroupAddon align="inline-start">
            <SearchIcon aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            placeholder={t("approval.searchPlaceholder")}
            aria-label={t("common.search")}
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
          />
          {searchQuery.length > 0 && (
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                aria-label={t("common.clear")}
                size="icon-xs"
                onClick={() => onSearchChange("")}
              >
                <XIcon aria-hidden="true" />
              </InputGroupButton>
            </InputGroupAddon>
          )}
        </InputGroup>

        {statusCounts && <Popover>
          <PopoverTrigger
            render={
              <Button variant="outline" aria-label={t("users.filterStatus")}>
                <FilterIcon aria-hidden="true" />
                {t("users.filterStatus")}
                {selectedStatuses.length > 0 && (
                  <Badge variant="info-outline">
                    {selectedStatuses.length}
                  </Badge>
                )}
              </Button>
            }
          />
          <PopoverContent
            align="start"
            className="flex w-48 flex-col gap-2.5 p-3"
          >
            <span className="text-xs font-medium text-muted-foreground">
              {t("users.filterStatus")}
            </span>
            {STATUS_ORDER.map((status) => (
              <div key={status} className="flex items-center gap-2.5">
                <Checkbox
                  id={`approval-status-${status.toLowerCase()}`}
                  checked={selectedStatuses.includes(status)}
                  onCheckedChange={(checked) =>
                    onStatusChange(checked === true, status)
                  }
                />
                <Label
                  htmlFor={`approval-status-${status.toLowerCase()}`}
                  className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 font-normal"
                >
                  <StatusBadge status={status} t={t} />
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {statusCounts[status] ?? 0}
                  </span>
                </Label>
              </div>
            ))}
          </PopoverContent>
        </Popover>}

        {hasActiveFilters && (
          <Button
            type="button"
            variant="ghost"
            size="default"
            className="text-muted-foreground"
            onClick={onClearFilters}
          >
            {t("tickets.clearFilters")}
          </Button>
        )}
      </div>

      <div className="flex items-center gap-2">
        {settingsControl}

        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="outline" aria-label={t("common.actions")}>
                <MoreHorizontalIcon aria-hidden="true" />
                {t("common.actions")}
              </Button>
            }
          />
          <DropdownMenuContent align="end" className="w-40">
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={onExport}>
                <FileDownIcon aria-hidden="true" />
                {t("tickets.export")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onRefresh}>
                <RefreshCwIcon aria-hidden="true" />
                {t("tickets.refresh")}
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}

export function ApprovalGrid({
  view,
  initialRows,
  me,
  viewToggle,
  addOpen: addOpenProp,
  onAddOpenChange,
}: {
  view: ApprovalView
  /** 路由 loader 预取的行，SSR 那一趟就带着数据渲染 */
  initialRows?: ApprovalListResult
  /** 当前登录用户，来自 _app 的 loader；详情抽屉靠它决定动作条 */
  me: { userId: string; role: string } | null
  /** 卡片头右侧的视图切换，跟工单页同一个位置 */
  viewToggle?: ReactNode
  /** 页头主按钮「发起审批」打开的抽屉住在这里，所以开关由外面控制 */
  addOpen?: boolean
  onAddOpenChange?: (open: boolean) => void
}) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()
  const list = useServerList(DEFAULT_LIST_PARAMS.limit)
  const [selectedStatuses, setSelectedStatuses] = useState<ApprovalStatus[]>([])
  const params = useMemo(
    () => ({
      view,
      page: list.page,
      limit: list.limit,
      search: list.search || undefined,
      status: selectedStatuses.length ? selectedStatuses : undefined,
      sortBy: list.sortBy,
      sortOrder: list.sortOrder,
    }),
    [view, list.page, list.limit, list.search, selectedStatuses, list.sortBy, list.sortOrder]
  )
  const { data, isLoading, refetch } = useApprovals(
    params,
    list.isDefault && selectedStatuses.length === 0 ? initialRows : undefined
  )
  const rows = data?.items ?? []
  const total = data?.total ?? 0

  const [detail, setDetail] = useState<Approval | null>(null)

  const handleAction = useCallback(
    (action: ApprovalAction, approval: Approval) => {
      if (action === "open") {
        setDetail(approval)
        return
      }
      void copyText(approval.resourceId)
      toast.success(t("common.copied"), { description: approval.resourceId })
    },
    [t]
  )

  const gridColumns = useMemo(
    () => createApprovalColumns({ onAction: handleAction, t }),
    [handleAction, t]
  )

  const [columnOrder, handleColumnOrderChange] = usePinnedColumnOrder(
    gridColumns,
    { first: "id", last: "actions" }
  )
  const [columnVisibility, setColumnVisibility] =
    useState<ColumnVisibilityState>({})
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({})
  const [density, setDensity] = useState<TableDensity>("compact")
  const [columnsResizable, setColumnsResizable] = useState(true)
  const [columnsMovable, setColumnsMovable] = useState(true)

  const [addOpenLocal, setAddOpenLocal] = useState(false)
  const addOpen = addOpenProp ?? addOpenLocal
  const setAddOpen = (open: boolean) => {
    setAddOpenLocal(open)
    onAddOpenChange?.(open)
  }

  // 详情抽屉打开时列表可能被决策刷新过（SSE 或本人操作），跟着最新的那一行走
  const detailRow = detail ? (rows.find((r) => r.id === detail.id) ?? detail) : null

  const hasActiveFilters =
    list.searchInput.trim().length > 0 || selectedStatuses.length > 0

  /** Exports the page the grid is currently showing. */
  const handleExport = useCallback(() => {
    downloadCsv(
      "approvals.csv",
      toCsv(rows, [
        { header: t("approval.fieldTitle"), value: (row) => row.title },
        { header: t("approval.fieldType"), value: (row) => t(TYPE_LABEL_KEY[row.type]) },
        { header: t("approval.colResource"), value: (row) => `${row.resourceType}/${row.resourceId}` },
        { header: t("approval.colRequester"), value: (row) => row.requestedByName },
        { header: t("approval.colCreatedAt"), value: (row) => formatDateTime(row.createdAt, dateLocale) },
        {
          header: t("approval.colStep"),
          value: (row) => `${row.currentStep}/${row.steps.length}`,
        },
        {
          header: t("approval.colApprover"),
          value: (row) =>
            row.status === "PENDING"
              ? approverLabel(row.steps.find((s) => s.stepIndex === row.currentStep), t)
              : "",
        },
        { header: t("users.filterStatus"), value: (row) => t(STATUS_LABEL_KEY[row.status]) },
      ])
    )
    toast.success(t("tickets.export"), {
      description: `approvals.csv · ${rows.length}`,
    })
  }, [rows, t, dateLocale])

  const handleRefresh = useCallback(() => {
    void refetch()
    list.clearSearch()
    setSelectedStatuses([])
    setRowSelection({})
  }, [refetch, list.clearSearch])

  const handleSearchChange = (value: string) => {
    if (value) list.setSearchInput(value)
    else list.clearSearch()
  }

  const handleStatusChange = (checked: boolean, status: ApprovalStatus) => {
    setSelectedStatuses((current) =>
      checked ? [...current, status] : current.filter((item) => item !== status)
    )
    list.resetToFirstPage()
  }

  const handleClearFilters = () => {
    setSelectedStatuses([])
    list.clearSearch()
  }

  const table = useTable({
    features: dataGridFeatures,
    columns: gridColumns,
    data: rows,
    getRowId: (row) => row.id,
    // 分页与排序都在后端（列 id 与 routes/approvals.ts 的 SORTABLE_COLUMNS 同名），本地只保留状态
    manualPagination: true,
    manualSorting: true,
    pageCount: data?.totalPages ?? 0,
    rowCount: total,
    state: {
      pagination: list.pagination,
      sorting: list.sorting,
      columnOrder,
      columnVisibility,
      rowSelection,
      columnPinning: { start: [], end: ["actions"] },
    },
    enableRowSelection: true,
    autoResetPageIndex: false,
    onColumnOrderChange: handleColumnOrderChange,
    onColumnVisibilityChange: setColumnVisibility,
    onPaginationChange: list.setPagination,
    onRowSelectionChange: setRowSelection,
    onSortingChange: list.setSorting,
  })

  const emptyText = hasActiveFilters
    ? t("common.noData")
    : view === "mine"
      ? t("approval.emptyMine")
      : t("approval.emptyAll")

  return (
    <TooltipProvider delay={200}>
      <ReuiDataGrid
        table={table}
        recordCount={total}
        isLoading={isLoading}
        loadingMode="skeleton"
        emptyMessage={!isLoading && rows.length === 0 ? emptyText : undefined}
        tableLayout={{
          columnsPinnable: true,
          columnsResizable,
          columnsMovable,
          columnsVisibility: true,
          dense: density === "compact",
        }}
        tableClassNames={{
          bodyRow: DENSITY_BODY_ROW[density],
        }}
      >
        <Frame dense variant="default" spacing="sm" className="w-full">
          <FrameHeader className="flex-row flex-wrap items-center justify-between gap-3 pb-[calc(var(--frame-panel-header-py)+2px)]">
            <div className="flex flex-col gap-0.5">
              <FrameTitle className="text-balance">
                {view === "mine" ? t("approval.tabMine") : t("approval.tabAll")}
              </FrameTitle>
              <FrameDescription className="text-xs text-pretty">
                {t("approval.gridCount", String(rows.length), String(total))}
              </FrameDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">{viewToggle}</div>
          </FrameHeader>
          <FramePanel className="bg-card p-0! shadow-none!">
            <div className="px-4 py-3">
              <Toolbar
                searchQuery={list.searchInput}
                onSearchChange={handleSearchChange}
                selectedStatuses={selectedStatuses}
                onStatusChange={handleStatusChange}
                onClearFilters={handleClearFilters}
                hasActiveFilters={hasActiveFilters}
                statusCounts={view === "all" ? data?.statusCounts : undefined}
                settingsControl={
                  <GridSettings
                    idPrefix="approval"
                    table={table}
                    density={density}
                    onDensityChange={setDensity}
                    columnsResizable={columnsResizable}
                    onColumnsResizableChange={setColumnsResizable}
                    columnsMovable={columnsMovable}
                    onColumnsMovableChange={setColumnsMovable}
                  />
                }
                onExport={handleExport}
                onRefresh={handleRefresh}
              />
            </div>
            <Separator />
            <DataGridScrollArea className={GRID_FILL_CLASS}>
              <DataGridTable />
            </DataGridScrollArea>
            <style>{GRID_FILL_CSS}</style>
          </FramePanel>
          <FrameFooter>
            <DataGridPagination />
          </FrameFooter>
        </Frame>
        <ApprovalDetailSheet
          approval={detailRow}
          me={me}
          onOpenChange={(open) => {
            if (!open) setDetail(null)
          }}
        />
        <ApprovalCreateSheet
          open={addOpen}
          onOpenChange={setAddOpen}
          onCreated={() => setRowSelection({})}
        />
      </ReuiDataGrid>
    </TooltipProvider>
  )
}
