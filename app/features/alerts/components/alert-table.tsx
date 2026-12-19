// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 告警表格视图。
 *
 * 结构照工单表格（features/tickets/components/ticket-table.tsx）：
 * DataGrid + Frame + Toolbar + DataGridScrollArea + DataGridPagination + GridSettings，
 * 同一套骨架屏、空状态、选中条与间距尺度，筛选、排序、分页全部交给后端，
 * 本地只负责把状态拼成 query。
 *
 * why manualPagination / manualSorting：后端一次只给一页（默认 25 条），
 * 让 TanStack 在这一页上再排一次序，用户会看到只在当前页内成立的假排序。
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { getRouteApi } from "@tanstack/react-router"
import {
  useTable,
  type ColumnVisibilityState,
  type PaginationState,
  type RowSelectionState,
  type SortingState,
} from "@tanstack/react-table"
import { FilterIcon, RefreshCwIcon, SearchIcon, XIcon } from "lucide-react"
import { toast } from "sonner"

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
  FrameFooter,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { TooltipProvider } from "@/components/ui/tooltip"
import { useLanguage } from "@/context/language-provider"
import {
  GridSettings,
  type TableDensity,
} from "@/features/shared/grid-settings"
import { usePinnedColumnOrder } from "@/features/shared/use-pinned-column-order"
import { useScope } from "@/features/shared/use-scope"
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard"
import { isManager } from "@/lib/roles"
import { canSilence } from "@/features/automation/alert-policies/api"

import {
  ALERT_SEVERITIES,
  ALERT_SOURCE_PLATFORMS,
  ALERT_STATUSES,
  ALERT_SUPPRESS_REASONS,
  canTransitionAlert,
  useAlerts,
  useBulkUpdateAlerts,
  useDeleteAlert,
  type Alert,
  type AlertListParams,
  type AlertListResult,
  type AlertSeverity,
  type AlertStatus,
} from "../api"
import {
  ALERT_SORTABLE_COLUMNS,
  AlertSeverityBadge,
  AlertStatusBadge,
  createAlertColumns,
  type AlertRowAction,
} from "./alert-columns"
import { AlertDetailSheet } from "./alert-detail-sheet"

const appRoute = getRouteApi("/_app")

const DENSITY_BODY_ROW: Record<TableDensity, string> = {
  compact: "[&>td]:h-14",
  comfortable: "[&>td]:h-18",
}

export function AlertTable({
  initialAlerts,
  initialScope,
}: {
  /** 路由 loader 在 SSR 那一趟取好的首页数据 */
  initialAlerts?: AlertListResult
  /** loader 取数时的作用域，跟当前不一致就不能拿来当初值 */
  initialScope?: string
}) {
  const { t } = useLanguage()
  const scope = useScope()
  const { copyToClipboard } = useCopyToClipboard()

  // ── 筛选 / 排序 / 分页状态 ──

  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: 25,
  })
  const [sorting, setSorting] = useState<SortingState>([
    { id: "alertTime", desc: true },
  ])
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({})
  const [searchInput, setSearchInput] = useState("")
  const [search, setSearch] = useState("")
  const [statuses, setStatuses] = useState<AlertStatus[]>([])
  const [severities, setSeverities] = useState<AlertSeverity[]>([])
  const [sourcePlatform, setSourcePlatform] = useState("")
  // 压制筛选："" 全部、"suppressed" 只看没建单的、"notSuppressed" 只看正常的，或某一个压制原因
  const [suppressFilter, setSuppressFilter] = useState("")

  const resetToFirstPage = useCallback(() => {
    setPagination((current) =>
      current.pageIndex === 0 ? current : { ...current, pageIndex: 0 }
    )
    // 换了筛选条件，上一页选中的那些告警已经不在眼前了，还留着选中态
    // 会让「批量改状态」作用在用户看不见的行上
    setRowSelection({})
  }, [])

  // 搜索防抖：每敲一个字符打一次后端，几十条看不出来，几万条就是每次击键一次全表扫描
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim())
      resetToFirstPage()
    }, 300)
    return () => clearTimeout(timer)
  }, [searchInput, resetToFirstPage])

  // 顶栏切作用域等于换了筛选条件，但它不经过本组件的 setter，得单独归零（同工单表）
  useEffect(() => {
    resetToFirstPage()
  }, [scope, resetToFirstPage])

  const sortBy = useMemo(() => {
    const active = sorting[0]?.id
    // sortBy 在后端直接进 Prisma orderBy，列 id 不是真实字段会打出 500
    return active &&
      (ALERT_SORTABLE_COLUMNS as readonly string[]).includes(active)
      ? active
      : "alertTime"
  }, [sorting])

  const params: AlertListParams = useMemo(
    () => ({
      page: pagination.pageIndex + 1,
      limit: pagination.pageSize,
      search: search || undefined,
      status: statuses.length ? statuses.join(",") : undefined,
      severity: severities.length ? severities.join(",") : undefined,
      sourcePlatform: sourcePlatform || undefined,
      suppressed:
        suppressFilter === "suppressed" ? "true" : suppressFilter === "notSuppressed" ? "false" : undefined,
      suppressReason: (ALERT_SUPPRESS_REASONS as readonly string[]).includes(suppressFilter)
        ? suppressFilter
        : undefined,
      // 跟随顶栏的全局作用域，写法与工单表格一致。
      // ponytail: GET /api/alerts 的 listQuerySchema 目前没有 category 这一项，
      // zod 会把它当未知键剥掉，所以这个参数眼下不生效。留着是因为它已经进了
      // queryKey，后端补上过滤那天前端一行都不用改；补之前请勿在界面上宣称
      // 告警页受作用域约束。
      category: scope || undefined,
      sortBy,
      sortOrder: sorting[0]?.desc === false ? "asc" : "desc",
    }),
    [
      pagination,
      search,
      statuses,
      severities,
      sourcePlatform,
      suppressFilter,
      scope,
      sortBy,
      sorting,
    ]
  )

  // 只有「还停在默认那一页」时才用得上预取的数据：用户一改筛选或翻页，
  // queryKey 就变了，initialData 自然不再命中，交给 React Query 正常去拉
  const isInitialParams =
    scope === initialScope &&
    pagination.pageIndex === 0 &&
    pagination.pageSize === 25 &&
    !search &&
    statuses.length === 0 &&
    severities.length === 0 &&
    !sourcePlatform &&
    !suppressFilter &&
    sortBy === "alertTime" &&
    sorting[0]?.desc !== false

  const { data, isLoading, isFetching, isError, refetch } = useAlerts(
    params,
    isInitialParams ? initialAlerts : undefined
  )

  // 后端返回的任何字段都当不可信：items 不是数组就当空列表，一条脏数据不该把整页打崩
  const items = useMemo(
    () => (Array.isArray(data?.items) ? data.items : []),
    [data]
  )
  const total = typeof data?.total === "number" ? data.total : items.length
  const totalPages = typeof data?.totalPages === "number" ? data.totalPages : 1

  // ── 行操作与详情 ──

  // 只存 id、从当前 items 派生：存行快照的话抽屉里改一次状态后列表刷了、抽屉还是旧
  // status，第二次转换按旧 from 发请求被后端 400（同工单表）
  const [detailId, setDetailId] = useState<string | null>(null)
  const detailAlert = items.find((alert) => alert.id === detailId) ?? null
  const [pendingDelete, setPendingDelete] = useState<Alert | null>(null)
  const deleteAlert = useDeleteAlert()
  const { user } = appRoute.useLoaderData()
  const canDelete = isManager(user?.role)
  const canSilenceAlerts = canSilence(user?.role)

  const handleRowAction = useCallback(
    (action: AlertRowAction, alert: Alert) => {
      if (action === "copy") {
        copyToClipboard(alert.alertId ?? "")
        toast.success(t("common.copied", "已复制"), {
          description: alert.alertId ?? "",
        })
        return
      }
      setPendingDelete(alert)
    },
    [copyToClipboard, t]
  )

  const columns = useMemo(
    () => createAlertColumns({ t, onAction: handleRowAction, canDelete }),
    [t, handleRowAction, canDelete]
  )

  // ── 表格外形（Settings 弹层写这几个）──

  const [columnOrder, handleColumnOrderChange] = usePinnedColumnOrder(columns, {
    first: "select",
    last: "actions",
  })
  const [columnVisibility, setColumnVisibility] =
    useState<ColumnVisibilityState>({})
  const [density, setDensity] = useState<TableDensity>("compact")
  const [columnsResizable, setColumnsResizable] = useState(true)
  const [columnsMovable, setColumnsMovable] = useState(true)

  const table = useTable({
    features: dataGridFeatures,
    columns,
    data: items,
    getRowId: (row) => row.id,
    // 分页与排序都在后端，本地只保留状态与高亮
    manualPagination: true,
    manualSorting: true,
    pageCount: totalPages,
    rowCount: total,
    autoResetPageIndex: false,
    state: {
      pagination,
      sorting,
      columnOrder,
      columnVisibility,
      rowSelection,
    },
    enableRowSelection: true,
    onColumnOrderChange: handleColumnOrderChange,
    onColumnVisibilityChange: setColumnVisibility,
    onPaginationChange: setPagination,
    onSortingChange: (updater) => {
      setSorting(updater)
      resetToFirstPage()
    },
    onRowSelectionChange: setRowSelection,
  })

  const selectedAlerts = table
    .getSelectedRowModel()
    .rows.map((row) => row.original)
  const selectedCount = selectedAlerts.length

  // ── 批量改状态 ──

  const [bulkStatus, setBulkStatus] = useState("")
  const bulkMutation = useBulkUpdateAlerts()

  /**
   * 只列「所有选中告警都能合法跳到」的目标状态。
   *
   * why 不固定列全部六个：后端 /bulk 会把非法流转静默跳过，用户点完只看到
   * 「已更新 3 条」而选了 10 条，既不知道为什么也不知道下一步该做什么。
   * 详情抽屉的状态菜单也按同一张转移表过滤，两处规则不一致就是 bug 的温床。
   */
  const bulkStatusOptions = useMemo(() => {
    if (selectedAlerts.length === 0) return []
    return ALERT_STATUSES.filter((target) =>
      selectedAlerts.every((alert) => canTransitionAlert(alert.status, target))
    )
  }, [selectedAlerts])

  const runBulk = (status: AlertStatus) => {
    setBulkStatus(status)
    bulkMutation.mutate(
      { ids: selectedAlerts.map((alert) => alert.id), status },
      {
        onSuccess: (result) => {
          const updated = result?.updated ?? 0
          const requested = result?.requested ?? selectedAlerts.length
          if (updated < requested) {
            // requested 与 updated 不等有两种原因：状态机拦下、或 id 不在本租户。
            // 只报成功数会让用户以为全都改了
            toast.warning(
              t("alerts.bulkPartial", String(updated), String(requested))
            )
          } else {
            toast.success(t("alerts.bulkUpdated", String(updated)))
          }
          setRowSelection({})
          setBulkStatus("")
        },
        onError: (error: Error) =>
          toast.error(t("alerts.updateFailed"), {
            description: error.message,
          }),
      }
    )
  }

  // ── 筛选控件的回调 ──

  const toggleStatus = (checked: boolean, status: AlertStatus) => {
    setStatuses((current) =>
      checked ? [...current, status] : current.filter((s) => s !== status)
    )
    resetToFirstPage()
  }

  const toggleSeverity = (checked: boolean, severity: AlertSeverity) => {
    setSeverities((current) =>
      checked ? [...current, severity] : current.filter((s) => s !== severity)
    )
    resetToFirstPage()
  }

  const hasActiveFilters =
    searchInput.trim().length > 0 ||
    statuses.length > 0 ||
    severities.length > 0 ||
    sourcePlatform !== "" ||
    suppressFilter !== ""

  const handleClearFilters = () => {
    setSearchInput("")
    setSearch("")
    setStatuses([])
    setSeverities([])
    setSourcePlatform("")
    setSuppressFilter("")
    resetToFirstPage()
  }

  const emptyMessage: ReactNode = isError
    ? t("common.loadError")
    : hasActiveFilters
      ? t("alerts.emptyFiltered")
      : t("alerts.empty")

  return (
    <TooltipProvider delay={200}>
      <ReuiDataGrid
        table={table}
        recordCount={total}
        isLoading={isLoading}
        loadingMode="skeleton"
        emptyMessage={items.length === 0 ? emptyMessage : undefined}
        onRowClick={(row) => setDetailId(row.id)}
        tableLayout={{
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
              <FrameTitle className="flex items-center gap-2 text-balance">
                {t("alerts.title")}
              </FrameTitle>
            </div>
          </FrameHeader>
          <FramePanel className="bg-card p-0! shadow-none!">
            <div className="px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <InputGroup className="w-full min-w-52 sm:w-64">
                    <InputGroupAddon align="inline-start">
                      <SearchIcon aria-hidden="true" />
                    </InputGroupAddon>
                    <InputGroupInput
                      placeholder={t("alerts.searchPlaceholder")}
                      aria-label={t("common.search")}
                      value={searchInput}
                      onChange={(event) => setSearchInput(event.target.value)}
                    />
                    {searchInput.length > 0 && (
                      <InputGroupAddon align="inline-end">
                        <InputGroupButton
                          aria-label={t("alerts.clearFilters")}
                          size="icon-xs"
                          onClick={() => setSearchInput("")}
                        >
                          <XIcon aria-hidden="true" />
                        </InputGroupButton>
                      </InputGroupAddon>
                    )}
                  </InputGroup>

                  <Popover>
                    <PopoverTrigger
                      render={
                        <Button
                          variant="outline"
                          aria-label={t("alerts.allStatus")}
                        >
                          <FilterIcon aria-hidden="true" />
                          {t("alerts.allStatus")}
                          {statuses.length > 0 && (
                            <Badge variant="info-outline">
                              {statuses.length}
                            </Badge>
                          )}
                        </Button>
                      }
                    />
                    <PopoverContent
                      align="start"
                      className="flex w-48 flex-col gap-2.5 p-3"
                    >
                      {ALERT_STATUSES.map((status) => (
                        <div key={status} className="flex items-center gap-2.5">
                          <Checkbox
                            id={`alert-status-${status}`}
                            checked={statuses.includes(status)}
                            onCheckedChange={(checked) =>
                              toggleStatus(checked === true, status)
                            }
                          />
                          <Label
                            htmlFor={`alert-status-${status}`}
                            className="flex min-w-0 flex-1 cursor-pointer items-center font-normal"
                          >
                            <AlertStatusBadge status={status} t={t} />
                          </Label>
                        </div>
                      ))}
                    </PopoverContent>
                  </Popover>

                  <Popover>
                    <PopoverTrigger
                      render={
                        <Button
                          variant="outline"
                          aria-label={t("alerts.allSeverity")}
                        >
                          <FilterIcon aria-hidden="true" />
                          {t("alerts.allSeverity")}
                          {severities.length > 0 && (
                            <Badge variant="info-outline">
                              {severities.length}
                            </Badge>
                          )}
                        </Button>
                      }
                    />
                    <PopoverContent
                      align="start"
                      className="flex w-44 flex-col gap-2.5 p-3"
                    >
                      {ALERT_SEVERITIES.map((severity) => (
                        <div
                          key={severity}
                          className="flex items-center gap-2.5"
                        >
                          <Checkbox
                            id={`alert-severity-${severity}`}
                            checked={severities.includes(severity)}
                            onCheckedChange={(checked) =>
                              toggleSeverity(checked === true, severity)
                            }
                          />
                          <Label
                            htmlFor={`alert-severity-${severity}`}
                            className="flex min-w-0 flex-1 cursor-pointer items-center font-normal"
                          >
                            <AlertSeverityBadge severity={severity} t={t} />
                          </Label>
                        </div>
                      ))}
                    </PopoverContent>
                  </Popover>

                  {/* 来源平台是后端枚举的闭集，不需要 facets 接口：五个值全都合法，
                      选中一个查不到数据本身就是有用的信息（这个平台没接进来） */}
                  <Select
                    value={sourcePlatform}
                    onValueChange={(value) => {
                      setSourcePlatform(value === "__all__" ? "" : String(value))
                      resetToFirstPage()
                    }}
                  >
                    <SelectTrigger
                      className="w-40"
                      aria-label={t("alerts.colSource", "来源平台")}
                    >
                      <SelectValue
                        placeholder={t("alerts.colSource", "来源平台")}
                      />
                    </SelectTrigger>
                    <SelectContent align="start">
                      <SelectGroup>
                        <SelectItem value="__all__">
                          {t("alerts.allSource", "全部来源")}
                        </SelectItem>
                        {ALERT_SOURCE_PLATFORMS.map((platform) => (
                          <SelectItem key={platform} value={platform}>
                            {platform}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>

                  <Select
                    value={suppressFilter}
                    onValueChange={(value) => {
                      setSuppressFilter(value === "__all__" ? "" : String(value))
                      resetToFirstPage()
                    }}
                  >
                    <SelectTrigger className="w-40" aria-label={t("alertSuppress.filter")}>
                      <SelectValue placeholder={t("alertSuppress.filter")}>
                        {suppressFilter === "suppressed" || suppressFilter === "notSuppressed"
                          ? t(`alertSuppress.filter.${suppressFilter}`)
                          : suppressFilter
                            ? t(`alertSuppress.${suppressFilter}`)
                            : t("alertSuppress.filter")}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent align="start">
                      <SelectGroup>
                        <SelectItem value="__all__">{t("alertSuppress.filter.all")}</SelectItem>
                        <SelectItem value="suppressed">{t("alertSuppress.filter.suppressed")}</SelectItem>
                        <SelectItem value="notSuppressed">{t("alertSuppress.filter.notSuppressed")}</SelectItem>
                        {ALERT_SUPPRESS_REASONS.map((reason) => (
                          <SelectItem key={reason} value={reason}>
                            {t(`alertSuppress.${reason}`)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>

                  {hasActiveFilters && (
                    <Button
                      type="button"
                      variant="ghost"
                      className="text-muted-foreground"
                      onClick={handleClearFilters}
                    >
                      {t("alerts.clearFilters")}
                    </Button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <GridSettings
                    idPrefix="alerts"
                    table={table}
                    density={density}
                    onDensityChange={setDensity}
                    columnsResizable={columnsResizable}
                    onColumnsResizableChange={setColumnsResizable}
                    columnsMovable={columnsMovable}
                    onColumnsMovableChange={setColumnsMovable}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => refetch()}
                    disabled={isFetching}
                    aria-label={t("alerts.refresh", "刷新")}
                  >
                    <RefreshCwIcon aria-hidden="true" />
                    {t("alerts.refresh", "刷新")}
                  </Button>
                </div>
              </div>
            </div>

            {selectedCount > 0 ? (
              <div className="flex flex-col gap-3 border-y bg-muted/30 px-(--frame-panel-header-px) py-(--frame-panel-header-py) lg:flex-row lg:items-center lg:justify-between">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <Badge variant="outline">
                    {t("alerts.selectedCount", String(selectedCount))}
                  </Badge>
                  {bulkStatusOptions.length === 0 && (
                    <span className="text-sm text-muted-foreground">
                      {t("alerts.bulkStatusNone", "选中的告警没有共同的合法目标状态")}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                  <Select
                    value={bulkStatus}
                    onValueChange={(value) => runBulk(String(value) as AlertStatus)}
                    disabled={
                      bulkStatusOptions.length === 0 || bulkMutation.isPending
                    }
                  >
                    <SelectTrigger
                      className="w-[150px]"
                      aria-label={t("alerts.bulkStatus", "批量改状态")}
                    >
                      <SelectValue
                        placeholder={t("alerts.bulkStatus", "批量改状态")}
                      />
                    </SelectTrigger>
                    <SelectContent align="end">
                      <SelectGroup>
                        {bulkStatusOptions.map((status) => (
                          <SelectItem key={status} value={status}>
                            {t(`alertStatus.${status}`, status)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>

                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setRowSelection({})}
                  >
                    {t("alerts.clearSelection")}
                  </Button>
                </div>
              </div>
            ) : (
              <Separator />
            )}

            <DataGridScrollArea>
              <DataGridTable />
            </DataGridScrollArea>
          </FramePanel>
          <FrameFooter>
            <DataGridPagination
              sizes={[10, 25, 50, 100]}
              rowsPerPageLabel={t("alerts.rowsPerPage")}
              previousPageLabel={t("alerts.prevPage")}
              nextPageLabel={t("alerts.nextPage")}
              info={t("alerts.totalCount", String(total))}
            />
          </FrameFooter>
        </Frame>

        <AlertDetailSheet
          alert={detailAlert}
          canDelete={canDelete}
          canSilence={canSilenceAlerts}
          onOpenChange={(open) => {
            if (!open) setDetailId(null)
          }}
          onDelete={(alert) => {
            setDetailId(null)
            setPendingDelete(alert)
          }}
        />

        <AlertDialog
          open={pendingDelete !== null}
          onOpenChange={(open) => {
            if (!open) setPendingDelete(null)
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("common.deleteTitle")}</AlertDialogTitle>
              <AlertDialogDescription>
                {pendingDelete
                  ? t(
                      "common.deleteConfirmName",
                      pendingDelete.alertId || pendingDelete.title || ""
                    )
                  : ""}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  const target = pendingDelete
                  setPendingDelete(null)
                  if (!target) return
                  deleteAlert.mutate(target.id, {
                    onSuccess: () => toast.success(t("common.deleteSuccess")),
                    onError: (error: Error) =>
                      toast.error(t("common.deleteFailed"), {
                        description: error.message,
                      }),
                  })
                }}
              >
                {t("common.delete")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </ReuiDataGrid>
    </TooltipProvider>
  )
}
