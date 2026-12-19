// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 审计日志：旧页 src/features/reports/components/audit-tab.tsx 的移植。
 *
 * 能力逐项对齐：服务端分页列表（时间、用户、类型、操作 + 描述、资源、严重度、IP）、
 * 搜索（防抖）、类型筛选。旧页把筛选与页码写进 URL，这里留在组件状态：报表页的 URL
 * 已经被 ?view= 占着，再塞 q / type / page 会让视图切换器要额外保留三个参数。
 * ponytail: 需要可分享的筛选链接时再进 URL。
 *
 * 外壳照 features/tickets/components/ticket-table.tsx：Frame + DataGrid + 工具条 +
 * DataGridPagination，manualPagination 由后端翻页；卡头右侧放视图切换器。
 */

import { useEffect, useMemo, useState, type ReactNode } from "react"
import { useTable, type ColumnDef, type PaginationState } from "@tanstack/react-table"
import { ScrollTextIcon, SearchIcon, XIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import {
  DataGrid,
  dataGridFeatures,
  type DataGridFeatures,
} from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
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
import { Skeleton } from "@/components/ui/skeleton"
import { DateTimeText } from "@/features/shared/date-time"

import {
  AUDIT_TYPES,
  useAuditLogs,
  type AuditListParams,
  type AuditListResult,
  type AuditLog,
  type AuditSeverity,
} from "./api"
import { AuditIntegrityActions } from "./audit-integrity"

/** 同 settings-grid：模板出厂的行高 */
const BODY_ROW_CLASS = "[&>td]:h-14"
const PAGE_SIZE = 25

/** loader 预取用的就是这一组参数，跟组件第一次 useQuery 的参数逐字一致 */
export const AUDIT_INITIAL_PARAMS: AuditListParams = { page: 1, limit: PAGE_SIZE }

/** 字典里还没有译文的两种常见类型；其余未知类型直接显示原值 */
const SEVERITY_BADGE: Record<AuditSeverity, "secondary" | "warning-light" | "destructive"> = {
  INFO: "secondary",
  WARNING: "warning-light",
  CRITICAL: "destructive",
}

export function AuditPanel({
  canManage,
  canEditRetention = false,
  initialData,
  viewToggle,
}: {
  canManage: boolean
  /** 改审计保留期只开放给运维管理员（后端 PUT /retention 同样只认 OPS_ADMIN） */
  canEditRetention?: boolean
  initialData?: AuditListResult
  viewToggle: ReactNode
}) {
  const { t } = useLanguage()

  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: PAGE_SIZE })
  const [searchInput, setSearchInput] = useState("")
  const [search, setSearch] = useState("")
  const [type, setType] = useState("")

  // 搜索防抖：审计表是全租户最大的一张表，每敲一个字符打一次 ILIKE 不划算
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim())
      setPagination((current) => (current.pageIndex === 0 ? current : { ...current, pageIndex: 0 }))
    }, 300)
    return () => clearTimeout(timer)
  }, [searchInput])

  const params = useMemo<AuditListParams>(
    () => ({
      page: pagination.pageIndex + 1,
      limit: pagination.pageSize,
      type: type || undefined,
      search: search || undefined,
    }),
    [pagination, type, search]
  )
  const isInitialParams =
    pagination.pageIndex === 0 && pagination.pageSize === PAGE_SIZE && !type && !search

  const { data, isLoading, error } = useAuditLogs(
    params,
    isInitialParams ? initialData : undefined
  )

  const blocked = !canManage
    ? t("audit.managerOnly")
    : (data?.forbidden ?? (error ? (error instanceof Error ? error.message : t("audit.fetchError")) : null))

  const items = data?.items ?? []
  const total = data?.total ?? 0
  const totalPages = data?.totalPages ?? 0

  const columns = useMemo<ColumnDef<DataGridFeatures, AuditLog>[]>(
    () => [
      {
        accessorKey: "createdAt",
        id: "createdAt",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("audit.colTime")} column={column} />
        ),
        cell: ({ row }) => (
          <DateTimeText value={row.original.createdAt} className="text-sm tabular-nums" />
        ),
        enableSorting: false,
        size: 160,
        meta: {
          headerClassName: "ps-(--frame-panel-header-px)",
          cellClassName: "ps-(--frame-panel-px)",
          headerTitle: t("audit.colTime"),
          skeleton: <Skeleton className="h-4 w-28" />,
        },
      },
      {
        accessorKey: "userName",
        id: "userName",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("audit.colUser")} column={column} />
        ),
        cell: ({ row }) =>
          row.original.userName ? (
            <span className="truncate text-sm font-medium text-foreground">{row.original.userName}</span>
          ) : (
            <span className="text-sm text-muted-foreground">{t("audit.system")}</span>
          ),
        enableSorting: false,
        size: 120,
        meta: {
          headerTitle: t("audit.colUser"),
          skeleton: <Skeleton className="h-4 w-16" />,
        },
      },
      {
        accessorKey: "type",
        id: "type",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("audit.colType")} column={column} />
        ),
        cell: ({ row }) => (
          <Badge variant="info-light">{t(`audit.type.${row.original.type}`, row.original.type)}</Badge>
        ),
        enableSorting: false,
        size: 130,
        meta: {
          headerTitle: t("audit.colType"),
          skeleton: <Skeleton className="h-5 w-16 rounded-full" />,
        },
      },
      {
        accessorKey: "action",
        id: "action",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("audit.colAction")} column={column} />
        ),
        cell: ({ row }) => (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-sm text-foreground">{row.original.action}</span>
            {row.original.description ? (
              <span className="truncate text-xs text-muted-foreground" title={row.original.description}>
                {row.original.description}
              </span>
            ) : null}
          </div>
        ),
        enableSorting: false,
        size: 260,
        minSize: 180,
        meta: {
          headerTitle: t("audit.colAction"),
          skeleton: (
            <div className="flex flex-col gap-0.5">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-3 w-40" />
            </div>
          ),
        },
      },
      {
        id: "resource",
        accessorFn: (row) => row.resourceName ?? "",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("audit.colResource")} column={column} />
        ),
        cell: ({ row }) =>
          row.original.resourceType || row.original.resourceName ? (
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-sm text-foreground">{row.original.resourceName ?? "-"}</span>
              {row.original.resourceType ? (
                <span className="truncate text-xs text-muted-foreground">{row.original.resourceType}</span>
              ) : null}
            </div>
          ) : (
            <span className="text-sm text-muted-foreground">-</span>
          ),
        enableSorting: false,
        size: 180,
        meta: {
          headerTitle: t("audit.colResource"),
          skeleton: (
            <div className="flex flex-col gap-0.5">
              <Skeleton className="h-3.5 w-28" />
              <Skeleton className="h-3 w-16" />
            </div>
          ),
        },
      },
      {
        accessorKey: "severity",
        id: "severity",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("audit.colSeverity")} column={column} />
        ),
        cell: ({ row }) => (
          <Badge variant={SEVERITY_BADGE[row.original.severity] ?? "secondary"}>
            {t(`audit.severity.${row.original.severity}`, row.original.severity)}
          </Badge>
        ),
        enableSorting: false,
        size: 100,
        meta: {
          headerTitle: t("audit.colSeverity"),
          skeleton: <Skeleton className="h-5 w-12 rounded-full" />,
        },
      },
      {
        accessorKey: "ipAddress",
        id: "ipAddress",
        header: ({ column }) => <DataGridColumnHeader title="IP" column={column} />,
        cell: ({ row }) => (
          <span className="font-mono text-xs text-muted-foreground">{row.original.ipAddress ?? "-"}</span>
        ),
        enableSorting: false,
        size: 130,
        meta: {
          headerClassName: "pe-(--frame-panel-header-px)",
          cellClassName: "pe-(--frame-panel-px)",
          headerTitle: "IP",
          skeleton: <Skeleton className="h-4 w-24" />,
        },
      },
    ],
    [t]
  )

  const table = useTable({
    features: dataGridFeatures,
    columns,
    data: items,
    getRowId: (row) => row.id,
    manualPagination: true,
    pageCount: totalPages,
    rowCount: total,
    autoResetPageIndex: false,
    state: { pagination },
    onPaginationChange: setPagination,
  })

  const hasFilters = Boolean(search || type)

  return (
    <DataGrid
      table={table}
      isLoading={!blocked && isLoading}
      loadingMode="skeleton"
      recordCount={total}
      emptyMessage={
        blocked ? (
          <span className="inline-flex flex-col items-center gap-2">
            <ScrollTextIcon className="size-8 opacity-40" aria-hidden="true" />
            {blocked}
          </span>
        ) : !isLoading && items.length === 0 ? (
          hasFilters ? (
            t("tickets.emptyFiltered")
          ) : (
            <span className="inline-flex flex-col items-center gap-1">
              <span>{t("audit.empty")}</span>
              <span className="text-xs">{t("audit.emptyHint")}</span>
            </span>
          )
        ) : undefined
      }
      tableLayout={{ headerSticky: true, dense: true }}
      tableClassNames={{ bodyRow: BODY_ROW_CLASS }}
    >
      <Frame dense variant="default" spacing="sm" className="w-full">
        <FrameHeader className="flex-row flex-wrap items-center justify-between gap-3 pb-[calc(var(--frame-panel-header-py)+2px)]">
          <div className="flex flex-col gap-0.5">
            <FrameTitle className="flex items-center gap-2 text-balance">
              {t("audit.title")}
            </FrameTitle>
          </div>
          <div className="flex flex-wrap items-center gap-2">{viewToggle}</div>
        </FrameHeader>
        <FramePanel className="p-0 shadow-none">
          {!blocked ? (
            <>
              <div className="flex flex-wrap items-center gap-2 px-4 py-3">
                <InputGroup className="w-full min-w-52 sm:w-64">
                  <InputGroupAddon align="inline-start">
                    <SearchIcon aria-hidden="true" />
                  </InputGroupAddon>
                  <InputGroupInput
                    placeholder={t("audit.searchPlaceholder")}
                    aria-label={t("common.search")}
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                  />
                  {searchInput.length > 0 && (
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton
                        aria-label={t("tickets.clearFilters")}
                        size="icon-xs"
                        onClick={() => setSearchInput("")}
                      >
                        <XIcon aria-hidden="true" />
                      </InputGroupButton>
                    </InputGroupAddon>
                  )}
                </InputGroup>

                <Select
                  value={type || "__all__"}
                  onValueChange={(value) => {
                    setType(value === "__all__" || !value ? "" : String(value))
                    setPagination((current) =>
                      current.pageIndex === 0 ? current : { ...current, pageIndex: 0 }
                    )
                  }}
                >
                  <SelectTrigger className="w-40" aria-label={t("audit.colType")}>
                    <SelectValue>
                      {type ? t(`audit.type.${type}`, type) : t("audit.allTypes")}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent align="start">
                    <SelectGroup>
                      <SelectItem value="__all__">{t("audit.allTypes")}</SelectItem>
                      {AUDIT_TYPES.map((value) => (
                        <SelectItem key={value} value={value}>
                          {t(`audit.type.${value}`, value)}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>

                <div className="ms-auto flex flex-wrap items-center gap-2">
                  <AuditIntegrityActions
                    filter={{ type: type || undefined, search: search || undefined }}
                    canEditRetention={canEditRetention}
                  />
                </div>
              </div>
              <Separator />
            </>
          ) : null}
          <DataGridScrollArea>
            <DataGridTable />
          </DataGridScrollArea>
          <Separator />
          <FrameFooter>
            <DataGridPagination
              sizes={[10, 25, 50, 100]}
              rowsPerPageLabel={t("tickets.rowsPerPage")}
              previousPageLabel={t("tickets.prevPage")}
              nextPageLabel={t("tickets.nextPage")}
              info={t(
                "tickets.pageInfo",
                String(pagination.pageIndex + 1),
                String(Math.max(totalPages, 1)),
                String(total)
              )}
            />
          </FrameFooter>
        </FramePanel>
      </Frame>
    </DataGrid>
  )
}
