// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `solution-inventory-2` (components/stock-ledger-grid.tsx).
 * Preview: https://reui.io/preview/base/solution-inventory-2
 *
 * 改了什么：
 *   1. 数据源换成 GET /api/assets（../api.ts）：搜索 / 筛选 / 分页在后端，网格只端
 *      当前页（manualPagination，同 tickets/ticket-table.tsx）；路由 loader 预取的那份
 *      作 initialData，只在默认页且没筛没搜时用得上。排序留在页内（后端没有排序参数）。
 *   2. block 的四个 Select（分类 / 供应商 / 位置 / 状态）换成旧页的三个：类型 /
 *      重要度 / 状态，值直接映射到后端 type / criticality / status；搜索走后端
 *      search（名称、主机名、FQDN、IP、序列号）。
 *   3. 工具栏右侧 Create PO 换成「刷新」（refetch）+「新建资产」（管理员）。
 *   4. 行菜单：查看开详情 Sheet，编辑先取整条详情再开表单抽屉，删除走
 *      DeleteConfirm；批量选择条只剩删除，逐条打 DELETE /api/assets/:id。
 *   5. IconPlaceholder 换 lucide 直引；`size="sm"` / `icon-xs` 改 `default` / `icon`。
 *   6. 402 / 403（fetchAssets 吞成 forbidden）整卡降级成 Alert。
 */
import { useCallback, useMemo, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useTable, type RowSelectionState } from "@tanstack/react-table"
import { PlusIcon, RefreshCwIcon, SearchIcon, ShieldAlertIcon, XIcon } from "lucide-react"
import { toast } from "sonner"

import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { DataGrid, dataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridPagination } from "@/components/reui/data-grid/data-grid-pagination"
import { DataGridScrollArea } from "@/components/reui/data-grid/data-grid-scroll-area"
import { DataGridTable } from "@/components/reui/data-grid/data-grid-table"
import { Frame, FrameFooter, FramePanel } from "@/components/reui/frame"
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
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { TooltipProvider } from "@/components/ui/tooltip"
import { useLanguage } from "@/context/language-provider"
import { DeleteConfirm } from "@/features/settings/components/settings-dialogs"
import { useServerList } from "@/features/shared/server-list"

import {
  ASSET_CRITICALITIES,
  ASSET_STATUSES,
  ASSET_TYPES,
  assetKeys,
  DEFAULT_LIST_PARAMS,
  fetchAsset,
  useAssets,
  useDeleteAsset,
  useSaveAsset,
  type AssetDetail,
  type AssetCriticality,
  type AssetInput,
  type AssetListParams,
  type AssetListResult,
  type AssetRow,
  type AssetStatus,
  type AssetType,
} from "../api"
import { critLabelKey, statusLabelKey, typeLabelKey } from "../data"
import { AssetDetailSheet } from "./asset-detail-sheet"
import { AssetFormSheet } from "./asset-form-sheet"
import { createLedgerColumns, type AssetRowAction } from "./ledger-columns"
import { LedgerSelectionBar } from "./ledger-selection-bar"

const ALL = "all"

// One filter dropdown, shared grammar for the three toolbar Selects.
function FilterSelect({
  value,
  onChange,
  options,
  width,
}: {
  value: string
  onChange: (value: string) => void
  options: { value: string; label: string }[]
  width: string
}) {
  const label = options.find((o) => o.value === value)?.label ?? value
  return (
    <Select value={value} onValueChange={(next) => onChange(next ?? ALL)} items={options}>
      <SelectTrigger className={width}>
        {/* Base UI 的 SelectValue 默认渲染原始 value，不给 children 会显示枚举值 */}
        <SelectValue>{label}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

export function AssetLedgerGrid({
  initialAssets,
  canManage,
}: {
  initialAssets?: AssetListResult
  canManage: boolean
}) {
  const { t } = useLanguage()
  const queryClient = useQueryClient()

  const list = useServerList(DEFAULT_LIST_PARAMS.limit)
  const [typeFilter, setTypeFilter] = useState(ALL)
  const [critFilter, setCritFilter] = useState(ALL)
  const [statusFilter, setStatusFilter] = useState(ALL)
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({})

  const noFilters = typeFilter === ALL && critFilter === ALL && statusFilter === ALL
  const params = useMemo<AssetListParams>(
    () => ({
      page: list.page,
      limit: list.limit,
      search: list.search,
      type: typeFilter === ALL ? "" : (typeFilter as AssetType),
      criticality: critFilter === ALL ? "" : (critFilter as AssetCriticality),
      status: statusFilter === ALL ? "" : (statusFilter as AssetStatus),
      sortBy: list.sortBy,
      sortOrder: list.sortOrder,
    }),
    [list.page, list.limit, list.search, typeFilter, critFilter, statusFilter, list.sortBy, list.sortOrder]
  )
  // loader 预取的是 DEFAULT_LIST_PARAMS 那一页，翻过页或筛过就对不上 key，不再喂
  const { data, isLoading, isFetching, refetch } = useAssets(
    params,
    list.isDefault && noFilters ? initialAssets : undefined
  )
  const rows = data?.items ?? []
  const total = data?.total ?? 0
  const totalPages = data?.totalPages ?? 0
  const forbidden = data?.forbidden ?? null

  const save = useSaveAsset()
  const remove = useDeleteAsset()

  const [detailId, setDetailId] = useState<string | null>(null)
  const [detailOpen, setDetailOpen] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [editSource, setEditSource] = useState<AssetDetail | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null)
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false)
  const [bulkPending, setBulkPending] = useState(false)

  const openEdit = useCallback(
    async (id: string) => {
      try {
        // 行只有列表字段，编辑要整条：先取详情再开表单
        const detail = await queryClient.fetchQuery({
          queryKey: assetKeys.detail(id),
          queryFn: () => fetchAsset(id),
        })
        setEditSource(detail)
        setFormOpen(true)
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("asset.fetchError"))
      }
    },
    [queryClient, t]
  )

  const handleAction = useCallback(
    (action: AssetRowAction, item: AssetRow) => {
      if (action === "view") {
        setDetailId(item.id)
        setDetailOpen(true)
      } else if (action === "edit") {
        void openEdit(item.id)
      } else {
        setDeleteTarget({ id: item.id, name: item.name })
      }
    },
    [openEdit]
  )

  const columns = useMemo(
    () => createLedgerColumns({ canManage, onAction: handleAction, t }),
    [canManage, handleAction, t]
  )

  const table = useTable({
    features: dataGridFeatures,
    data: rows,
    columns,
    getRowId: (row) => row.id,
    // 分页与排序都在后端（列 id 与 routes/assets.ts 的 SORTABLE_COLUMNS 同名），本地只保留状态
    manualPagination: true,
    manualSorting: true,
    pageCount: totalPages,
    rowCount: total,
    autoResetPageIndex: false,
    state: { sorting: list.sorting, pagination: list.pagination, rowSelection },
    enableRowSelection: canManage,
    onSortingChange: list.setSorting,
    onPaginationChange: list.setPagination,
    onRowSelectionChange: setRowSelection,
  })

  const selectedIds = table.getSelectedRowModel().rows.map((row) => row.original.id)
  const selectedCount = selectedIds.length

  const handleSave = async (input: { id?: string } & AssetInput) => {
    try {
      await save.mutateAsync(input)
      toast.success(input.id ? t("common.updated") : t("common.created"))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("asset.fetchError"))
      throw err
    }
  }

  const handleDelete = () => {
    if (!deleteTarget) return
    remove.mutate(deleteTarget.id, {
      onSuccess: () => {
        toast.success(t("common.deleted"))
        setDeleteTarget(null)
        if (detailId === deleteTarget.id) setDetailOpen(false)
      },
      onError: (err) => toast.error(err.message),
    })
  }

  // 后端只有单条 DELETE，批量就是逐条打；一条失败不中断，最后汇总
  const handleBulkDelete = async () => {
    setBulkPending(true)
    let failed = 0
    for (const id of selectedIds) {
      try {
        await remove.mutateAsync(id)
      } catch {
        failed += 1
      }
    }
    setBulkPending(false)
    setBulkDeleteOpen(false)
    setRowSelection({})
    if (failed === 0) toast.success(t("common.deleted"))
    else toast.warning(`${t("asset.bulkDeleteFailed")}: ${failed}`)
  }

  const hasActiveFilters = list.searchInput.trim().length > 0 || !noFilters

  // 换筛选条件回第一页：留在第 5 页而结果只有 2 页会端出空表
  const changeFilter = (set: (value: string) => void) => (value: string) => {
    set(value)
    list.resetToFirstPage()
  }

  const handleClearFilters = () => {
    list.clearSearch()
    setTypeFilter(ALL)
    setCritFilter(ALL)
    setStatusFilter(ALL)
  }

  const withAll = (allLabel: string, values: readonly string[], labelKey: (v: string) => string) => [
    { value: ALL, label: allLabel },
    ...values.map((v) => ({ value: v, label: t(labelKey(v), v) })),
  ]

  // 402（社区版）/ 403 整卡降级成一句说明，不打崩页面
  if (forbidden) {
    return (
      <Alert variant="warning">
        <ShieldAlertIcon aria-hidden="true" />
        <AlertTitle>{t("asset.title")}</AlertTitle>
        <AlertDescription>{forbidden}</AlertDescription>
      </Alert>
    )
  }

  return (
    <TooltipProvider delay={200}>
      <DataGrid
        table={table}
        isLoading={isLoading}
        loadingMode="skeleton"
        recordCount={total}
        emptyMessage={
          !isLoading && rows.length === 0
            ? hasActiveFilters
              ? t("asset.emptyFiltered")
              : t("asset.empty")
            : undefined
        }
        tableLayout={{ headerSticky: false, dense: false }}
      >
        <Frame dense className="w-full">
          <FramePanel className="p-0 shadow-none!">
            {/* Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-(--frame-panel-header-px) py-(--frame-panel-header-py)">
              <div className="flex flex-wrap items-center gap-2">
                <InputGroup className="w-full min-w-52 sm:w-[220px]">
                  <InputGroupAddon align="inline-start">
                    <SearchIcon className="text-muted-foreground size-4" aria-hidden="true" />
                  </InputGroupAddon>
                  <InputGroupInput
                    value={list.searchInput}
                    onChange={(e) => list.setSearchInput(e.target.value)}
                    placeholder={t("asset.searchPlaceholder")}
                    aria-label={t("common.search")}
                  />
                  {list.searchInput ? (
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton
                        aria-label={t("common.clear")}
                        size="icon-xs"
                        onClick={list.clearSearch}
                      >
                        <XIcon aria-hidden="true" />
                      </InputGroupButton>
                    </InputGroupAddon>
                  ) : null}
                </InputGroup>

                <FilterSelect
                  value={typeFilter}
                  onChange={changeFilter(setTypeFilter)}
                  options={withAll(t("asset.allTypes"), ASSET_TYPES, typeLabelKey)}
                  width="w-[140px]"
                />

                <FilterSelect
                  value={critFilter}
                  onChange={changeFilter(setCritFilter)}
                  options={withAll(t("asset.allCriticalities"), ASSET_CRITICALITIES, critLabelKey)}
                  width="w-[140px]"
                />

                <FilterSelect
                  value={statusFilter}
                  onChange={changeFilter(setStatusFilter)}
                  options={withAll(t("asset.allStatuses"), ASSET_STATUSES, statusLabelKey)}
                  width="w-[140px]"
                />

                {hasActiveFilters ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="default"
                    className="text-muted-foreground"
                    onClick={handleClearFilters}
                  >
                    {t("common.clear")}
                  </Button>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => refetch()}
                  disabled={isFetching}
                >
                  <RefreshCwIcon
                    data-icon="inline-start"
                    className={isFetching ? "animate-spin" : undefined}
                    aria-hidden="true"
                  />
                  {t("asset.refresh")}
                </Button>
                {/* 增删改是管理员的事，低权账号不给入口 */}
                {canManage ? (
                  <Button
                    type="button"
                    onClick={() => {
                      setEditSource(null)
                      setFormOpen(true)
                    }}
                  >
                    <PlusIcon data-icon="inline-start" aria-hidden="true" />
                    {t("asset.create")}
                  </Button>
                ) : null}
              </div>
            </div>

            <Separator />

            {selectedCount > 0 ? (
              <>
                <LedgerSelectionBar
                  selectedCount={selectedCount}
                  onDelete={() => setBulkDeleteOpen(true)}
                  onClear={() => setRowSelection({})}
                  pending={bulkPending}
                />
                <Separator />
              </>
            ) : null}

            <DataGridScrollArea>
              <DataGridTable />
            </DataGridScrollArea>

            <Separator />

            <FrameFooter>
              <DataGridPagination />
            </FrameFooter>
          </FramePanel>
        </Frame>
      </DataGrid>

      <AssetDetailSheet
        id={detailId}
        open={detailOpen}
        onOpenChange={setDetailOpen}
        canManage={canManage}
        onEdit={(asset) => {
          setDetailOpen(false)
          setEditSource(asset)
          setFormOpen(true)
        }}
        onDelete={(asset) => {
          setDetailOpen(false)
          setDeleteTarget({ id: asset.id, name: asset.name })
        }}
      />

      <AssetFormSheet
        open={formOpen}
        onOpenChange={(next) => {
          setFormOpen(next)
          if (!next) setEditSource(null)
        }}
        onSave={handleSave}
        source={editSource}
      />

      <DeleteConfirm
        name={deleteTarget?.name ?? null}
        onOpenChange={(next) => {
          if (!next) setDeleteTarget(null)
        }}
        onConfirm={handleDelete}
        pending={remove.isPending}
      />

      <DeleteConfirm
        name={bulkDeleteOpen ? String(selectedCount) : null}
        description={`${t("asset.selected")}: ${selectedCount}. ${t("asset.selectedHint")}`}
        onOpenChange={(next) => {
          if (!next) setBulkDeleteOpen(false)
        }}
        onConfirm={handleBulkDelete}
        pending={bulkPending}
      />
    </TooltipProvider>
  )
}
