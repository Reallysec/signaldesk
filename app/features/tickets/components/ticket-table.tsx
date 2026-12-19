// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 工单表格视图。
 *
 * 结构照抄 Escalation Queue（features/exceptions/components/exception-grid.tsx）：
 * DataGrid + Frame + Toolbar + DataGridScrollArea + DataGridPagination + GridSettings，
 * 同一套骨架屏、空状态、选中条与间距尺度，唯一的不同是数据不在本地：
 * 筛选、排序、分页全部交给后端，本地只负责把状态拼成 query。
 *
 * why manualPagination / manualSorting：后端一次只给一页（默认 25 条），
 * 让 TanStack 在这一页上再排一次序，用户会看到「第 2 页的 P1 排在第 1 页的 P4 前面」
 * 这种只在当前页内成立的假排序。排序键交给后端，本地只留高亮。
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import {
  useTable,
  type ColumnVisibilityState,
  type PaginationState,
  type RowSelectionState,
  type SortingState,
} from "@tanstack/react-table"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { getRouteApi } from "@tanstack/react-router"
import {
  FileDownIcon,
  FilterIcon,
  RefreshCwIcon,
  SearchIcon,
  StarIcon,
  XIcon,
} from "lucide-react"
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
  FrameDescription,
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
import { useScope } from "@/features/shared/use-scope"
import { TicketDetailSheet } from "./ticket-detail-sheet"
import { useClosureGate } from "./close-ticket-dialog"
import { downloadCsv } from "@/features/shared/download-csv"
import {
  GridSettings,
  type TableDensity,
} from "@/features/shared/grid-settings"
import { usePinnedColumnOrder } from "@/features/shared/use-pinned-column-order"
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard"
import { apiFetch, apiJson } from "@/lib/api"
import { isManager } from "@/lib/roles"

import {
  canTransition,
  needsClosure,
  TICKET_STATUSES,
  ticketSearchParams,
  useAssignableUsers,
  useDeleteTicket,
  useTicketFacets,
  useTickets,
  type HumanClosureCode,
  type Ticket,
  type TicketListParams,
  type TicketListResult,
  type TicketPriority,
  type TicketStatus,
} from "../api"
import {
  createTicketColumns,
  TICKET_PRIORITY_BADGE_VARIANT,
  TICKET_SORTABLE_COLUMNS,
  TicketPriorityBadge,
  TicketStatusBadge,
  type TicketRowAction,
} from "./ticket-columns"

const TICKET_PRIORITIES = Object.keys(
  TICKET_PRIORITY_BADGE_VARIANT
) as TicketPriority[]

const DENSITY_BODY_ROW: Record<TableDensity, string> = {
  compact: "[&>td]:h-14",
  comfortable: "[&>td]:h-18",
}

const FAVORITES_KEY = ["favorites", "TICKET"] as const

interface BulkResult {
  updated: number
  skipped: { id: string; reason: string }[]
}

interface BulkPayload {
  ids: string[]
  action: "status" | "assign" | "priority"
  status?: TicketStatus
  assigneeId?: string | null
  priority?: TicketPriority
  reason?: string
  closureCode?: HumanClosureCode
  closureNote?: string
}

/**
 * 批量操作 / 收藏 / 可指派用户三处接口 api.ts 里还没有，就地写在这里。
 * 收编进 api.ts 后这三段可以整块删掉，调用点签名不变。
 */
async function postJson<T>(path: string, body: unknown): Promise<T> {
  const { ok, data, raw } = await apiJson<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!ok) throw new Error(raw?.error?.message || raw?.message || path)
  return data as T
}

// 删除入口按角色隐藏；取 _app 的 loader，SSR 期间 auth store 是空的
const appRoute = getRouteApi("/_app")

export function TicketTable({
  viewToggle,
  initialTickets,
  initialScope,
  followScope = true,
  baseParams,
  title,
  description,
  pageSize = 25,
}: {
  viewToggle?: ReactNode
  /** 路由 loader 在 SSR 那一趟取好的首页数据 */
  initialTickets?: TicketListResult
  /** loader 取数时的作用域，跟当前不一致就不能拿来当初值 */
  initialScope?: string
  /**
   * 是否跟随顶栏的全局作用域（?scope=）。仪表盘传 false：它的 KPI、队列负载、
   * 趋势图接口都不收分类参数，整页明确不接作用域，这张表也不能单独跟着切，
   * 否则同一页上数字和表格说的是两批工单。
   */
  followScope?: boolean
  /**
   * 锁死的查询条件，页内筛选在它之上叠加。
   *
   * why 需要这个：仪表盘的升级队列跟工单页是同一张表，只是永远只看「未结案且
   * SLA 违约」那一批。同一套列、同一套排序筛选分页、同一套批量操作，差别只有
   * 一组固定条件，另做一份等于把这张表维护两遍。
   */
  baseParams?: Partial<TicketListParams>
  /** 卡片标题与副标题。不传就是工单页那套 */
  title?: string
  description?: string
  pageSize?: number
}) {
  const { t } = useLanguage()
  const urlScope = useScope()
  const scope = followScope ? urlScope : undefined
  const queryClient = useQueryClient()
  const { copyToClipboard } = useCopyToClipboard()

  // ── 筛选 / 排序 / 分页状态 ──

  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize,
  })
  // 初始排序跟着锁定条件走：升级队列锁的是「按优先级升序」，写死 createdAt
  // 会让 loader 预取的那一页跟表格第一次要的那一页排序不同，预取白取
  const [sorting, setSorting] = useState<SortingState>([
    baseParams?.sortBy
      ? { id: baseParams.sortBy, desc: baseParams.sortOrder !== "asc" }
      : { id: "createdAt", desc: true },
  ])
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({})
  const [searchInput, setSearchInput] = useState("")
  const [search, setSearch] = useState("")
  const [statuses, setStatuses] = useState<TicketStatus[]>([])
  const [priorities, setPriorities] = useState<TicketPriority[]>([])
  const [category, setCategory] = useState("")
  const [starredOnly, setStarredOnly] = useState(false)

  const resetToFirstPage = useCallback(() => {
    setPagination((current) =>
      current.pageIndex === 0 ? current : { ...current, pageIndex: 0 }
    )
    // 换了筛选条件，上一页选中的那些工单已经不在眼前了，还留着选中态
    // 会让「批量改状态」作用在用户看不见的行上
    setRowSelection({})
  }, [])

  // 搜索防抖：每敲一个字符打一次后端，39 张单子看不出来，几千张就是每次击键一次全表扫描
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim())
      resetToFirstPage()
    }, 300)
    return () => clearTimeout(timer)
  }, [searchInput, resetToFirstPage])

  // 顶栏切作用域等于换了筛选条件，但它不经过本组件的 setter，得单独归零：
  // 否则翻到第 3 页再切分类，新分类只有 1 页时显示空表且分页写「第 3/1 页」
  useEffect(() => {
    resetToFirstPage()
  }, [scope, resetToFirstPage])

  const sortBy = useMemo(() => {
    const active = sorting[0]?.id
    // sortBy 在后端直接进 Prisma orderBy，列 id 不是真实字段会打出 500
    return active &&
      (TICKET_SORTABLE_COLUMNS as readonly string[]).includes(active)
      ? active
      : "createdAt"
  }, [sorting])

  const params: TicketListParams = useMemo(
    () => ({
      // 固定条件放在最前面，页内选择覆盖它同名的项：升级队列锁的是 slaBreached
      // 与状态，用户仍然可以在这张表里再按优先级或分类往下筛
      ...baseParams,
      page: pagination.pageIndex + 1,
      limit: pagination.pageSize,
      search: search || undefined,
      status: statuses.length ? statuses.join(",") : baseParams?.status,
      priority: priorities.length ? priorities.join(",") : undefined,
      // 页内选了分类就按页内的来，没选就跟随顶栏的全局作用域。
      // 反过来让作用域压过页内选择的话，用户在表格里选了个分类却没反应，
      // 而那个不生效的原因还藏在顶栏另一个控件上。
      category: category || scope || undefined,
      favorited: starredOnly || undefined,
      sortBy,
      sortOrder: sorting[0]?.desc === false ? "asc" : "desc",
    }),
    [
      baseParams,
      pagination,
      search,
      statuses,
      priorities,
      category,
      scope,
      starredOnly,
      sortBy,
      sorting,
    ]
  )

  // 只有「还停在默认那一页」时才用得上预取的数据：用户一改筛选或翻页，
  // queryKey 就变了，initialData 自然不再命中，交给 React Query 正常去拉
  /**
   * 预取的那一页只有在「用户还没动过任何筛选」时才用得上。
   *
   * 比的是页内状态是不是还停在初值，而不是最终参数长什么样：baseParams 是锁死的
   * 固定条件，loader 取数时用的就是它，不该算进「用户动过没有」。pageSize 也跟着
   * prop 走，写死 25 会让仪表盘那张每页 10 的表永远命不中预取，SSR 出一张空表。
   */
  const isInitialParams =
    scope === initialScope &&
    pagination.pageIndex === 0 &&
    pagination.pageSize === pageSize &&
    !search &&
    statuses.length === 0 &&
    priorities.length === 0 &&
    !category &&
    !starredOnly &&
    sortBy === (baseParams?.sortBy ?? "createdAt") &&
    sorting[0]?.desc === (baseParams?.sortOrder ? baseParams.sortOrder !== "asc" : true)

  const { data, isLoading, isFetching, isError, refetch } = useTickets(
    params,
    isInitialParams ? initialTickets : undefined
  )
  const { data: facets } = useTicketFacets()

  // 后端返回的任何字段都当不可信：items 不是数组就当空列表，一张脏数据不该把整页打崩
  const items = useMemo(
    () => (Array.isArray(data?.items) ? data.items : []),
    [data]
  )
  const total = typeof data?.total === "number" ? data.total : items.length
  const totalPages = typeof data?.totalPages === "number" ? data.totalPages : 1

  // ── 收藏 ──

  const { data: favorites } = useQuery({
    queryKey: FAVORITES_KEY,
    queryFn: async () => {
      const { data: favData } = await apiJson<{ targetIds?: string[] }>(
        "/api/favorites?type=TICKET"
      )
      return { targetIds: favData?.targetIds ?? [] }
    },
  })
  const starredIds = useMemo(
    () => new Set(favorites?.targetIds ?? []),
    [favorites]
  )

  const starMutation = useMutation({
    mutationFn: async ({ ticket, star }: { ticket: Ticket; star: boolean }) => {
      if (star) {
        await postJson("/api/favorites", {
          type: "TICKET",
          targetId: ticket.id,
          title: ticket.title,
        })
        return
      }
      await apiFetch(`/api/favorites/TICKET/${ticket.id}`, { method: "DELETE" })
    },
    // 星标要即时反馈：先改本地收藏集合，失败再回滚
    onMutate: async ({ ticket, star }) => {
      await queryClient.cancelQueries({ queryKey: FAVORITES_KEY })
      const previous = queryClient.getQueryData(FAVORITES_KEY)
      queryClient.setQueryData(
        FAVORITES_KEY,
        (old: { targetIds?: string[] } | undefined) => {
          const ids = old?.targetIds ?? []
          return {
            targetIds: star
              ? [...new Set([...ids, ticket.id])]
              : ids.filter((id) => id !== ticket.id),
          }
        }
      )
      return { previous }
    },
    onError: (_error, _variables, context) => {
      if (context?.previous)
        queryClient.setQueryData(FAVORITES_KEY, context.previous)
      toast.error(t("common.saveFailed"))
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: FAVORITES_KEY })
      // 「我的收藏」视图下列表本身随星标变化，要一起刷
      if (starredOnly) refetch()
    },
  })

  const handleToggleStar = useCallback(
    (ticket: Ticket, star: boolean) => starMutation.mutate({ ticket, star }),
    [starMutation]
  )

  // ── 行操作 ──

  const [pendingDelete, setPendingDelete] = useState<Ticket | null>(null)
  // 行菜单「查看详情」开的是看板同一个抽屉，两个视图不各养一份。
  // 只存 id、从当前 items 派生：存行快照的话，抽屉里改一次状态后列表刷了、
  // 抽屉还拿着旧 status / nextStates，第二次转换按旧 from 发请求被后端 400
  const [detailId, setDetailId] = useState<string | null>(null)
  const detailTicket = items.find((ticket) => ticket.id === detailId) ?? null
  const deleteTicket = useDeleteTicket()
  const { user } = appRoute.useLoaderData()
  const canDelete = isManager(user?.role)

  const handleRowAction = useCallback(
    (action: TicketRowAction, ticket: Ticket) => {
      if (action === "view") {
        setDetailId(ticket.id)
        return
      }
      if (action === "copy") {
        copyToClipboard(ticket.ticketNumber ?? "")
        toast.success(t("common.copied", "已复制"), {
          description: ticket.ticketNumber ?? "",
        })
        return
      }
      setPendingDelete(ticket)
    },
    [copyToClipboard, t]
  )

  const columns = useMemo(
    () =>
      createTicketColumns({
        t,
        starredIds,
        onToggleStar: handleToggleStar,
        onAction: handleRowAction,
        canDelete,
      }),
    [t, starredIds, handleToggleStar, handleRowAction, canDelete]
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

  const selectedTickets = table
    .getSelectedRowModel()
    .rows.map((row) => row.original)
  const selectedCount = selectedTickets.length

  // ── 批量操作 ──

  const [bulkStatus, setBulkStatus] = useState("")
  const closureGate = useClosureGate()
  const [bulkAssignee, setBulkAssignee] = useState("")
  const [bulkPriority, setBulkPriority] = useState("")

  // 可指派用户列表在 api.ts 里已经有一份，两处各写一遍必然在 queryKey 或
  // staleTime 上分叉，然后同一份数据在两个地方新旧不一
  const { data: assignableUsers } = useAssignableUsers()

  /**
   * 批量改状态只列「所有选中工单都能合法跳到」的目标状态。
   *
   * why 不固定列全部 7 个：用户选了非法目标，要等 toast 里的「跳过 N 个」才知道不行，
   * 而详情页的状态对话框早就按状态机过滤过 —— 两处规则不一致就是 bug 的温床。
   */
  const bulkStatusOptions = useMemo(() => {
    if (selectedTickets.length === 0) return []
    return TICKET_STATUSES.filter((target) =>
      selectedTickets.every((ticket) => canTransition(ticket.status, target))
    )
  }, [selectedTickets])

  const bulkMutation = useMutation({
    mutationFn: (payload: Omit<BulkPayload, "ids">) =>
      postJson<BulkResult>("/api/tickets/bulk", {
        ids: selectedTickets.map((ticket) => ticket.id),
        ...payload,
      }),
    onSuccess: (result) => {
      const updated = result?.updated ?? 0
      const skipped = Array.isArray(result?.skipped) ? result.skipped : []
      if (skipped.length) {
        // 后端每条 skipped 都带 reason（状态机不允许 / 已被他人改过 / 没变化）。
        // 只报数量的话用户既不知道为什么跳过，也不知道下一步该做什么。
        const reasons = [...new Set(skipped.map((s) => s.reason).filter(Boolean))]
        toast.warning(
          t("tickets.bulkPartial", String(updated), String(skipped.length)),
          reasons.length ? { description: reasons.join("；") } : undefined
        )
      } else {
        toast.success(t("tickets.bulkSuccess", String(updated)))
      }
      setRowSelection({})
      setBulkStatus("")
      setBulkAssignee("")
      setBulkPriority("")
      queryClient.invalidateQueries({ queryKey: ["tickets"] })
    },
    onError: (error: Error) =>
      toast.error(t("tickets.bulkError"), { description: error.message }),
  })

  // ── 导出 ──

  const handleExport = useCallback(async () => {
    // 导出走后端同一套筛选（不分页，上限 5000 行），不是把当前这一页拼成 CSV
    const { page: _page, limit: _limit, ...exportParams } = params
    try {
      const res = await apiFetch(
        `/api/tickets/export?${ticketSearchParams(exportParams)}`
      )
      if (!res.ok) throw new Error(String(res.status))
      const csv = await res.text()
      // 后端自己加了 BOM，downloadCsv 也会加，两个 BOM 会被 Excel 当成第一列的内容。
      // res.text() 按规范通常已经吃掉了 BOM，这里再兜一次，两种实现下结果都只有一个
      downloadCsv("tickets.csv", csv.replace(/^﻿/, ""))
      toast.success(t("tickets.export"))
    } catch {
      toast.error(t("common.loadError"))
    }
  }, [params, t])

  // ── 筛选控件的回调 ──

  const toggleStatus = (checked: boolean, status: TicketStatus) => {
    setStatuses((current) =>
      checked ? [...current, status] : current.filter((s) => s !== status)
    )
    resetToFirstPage()
  }

  const togglePriority = (checked: boolean, priority: TicketPriority) => {
    setPriorities((current) =>
      checked
        ? [...current, priority]
        : current.filter((p) => p !== priority)
    )
    resetToFirstPage()
  }

  const hasActiveFilters =
    searchInput.trim().length > 0 ||
    statuses.length > 0 ||
    priorities.length > 0 ||
    category !== "" ||
    starredOnly

  const handleClearFilters = () => {
    setSearchInput("")
    setSearch("")
    setStatuses([])
    setPriorities([])
    setCategory("")
    setStarredOnly(false)
    resetToFirstPage()
  }

  const emptyMessage: ReactNode = isError
    ? t("common.loadError")
    : hasActiveFilters
      ? t("tickets.emptyFiltered")
      : t("tickets.empty")

  return (
    <TooltipProvider delay={200}>
      <ReuiDataGrid
        table={table}
        recordCount={total}
        isLoading={isLoading}
        loadingMode="skeleton"
        emptyMessage={items.length === 0 ? emptyMessage : undefined}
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
              <FrameTitle className="text-balance">
                {title ?? t("tickets.title")}
              </FrameTitle>
              <FrameDescription className="text-xs text-pretty">
                {description ??
                  t(
                    "tickets.pageInfo",
                    String(pagination.pageIndex + 1),
                    String(totalPages),
                    String(total)
                  )}
              </FrameDescription>
            </div>
            {viewToggle}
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
                      placeholder={t("tickets.searchPlaceholder")}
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

                  <Popover>
                    <PopoverTrigger
                      render={
                        <Button
                          variant="outline"
                          aria-label={t("tickets.allStatus")}
                        >
                          <FilterIcon aria-hidden="true" />
                          {t("tickets.allStatus")}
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
                      {TICKET_STATUSES.map((status) => (
                        <div key={status} className="flex items-center gap-2.5">
                          <Checkbox
                            id={`ticket-status-${status}`}
                            checked={statuses.includes(status)}
                            onCheckedChange={(checked) =>
                              toggleStatus(checked === true, status)
                            }
                          />
                          <Label
                            htmlFor={`ticket-status-${status}`}
                            className="flex min-w-0 flex-1 cursor-pointer items-center font-normal"
                          >
                            <TicketStatusBadge status={status} t={t} />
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
                          aria-label={t("tickets.allPriority")}
                        >
                          <FilterIcon aria-hidden="true" />
                          {t("tickets.allPriority")}
                          {priorities.length > 0 && (
                            <Badge variant="info-outline">
                              {priorities.length}
                            </Badge>
                          )}
                        </Button>
                      }
                    />
                    <PopoverContent
                      align="start"
                      className="flex w-44 flex-col gap-2.5 p-3"
                    >
                      {TICKET_PRIORITIES.map((priority) => (
                        <div
                          key={priority}
                          className="flex items-center gap-2.5"
                        >
                          <Checkbox
                            id={`ticket-priority-${priority}`}
                            checked={priorities.includes(priority)}
                            onCheckedChange={(checked) =>
                              togglePriority(checked === true, priority)
                            }
                          />
                          <Label
                            htmlFor={`ticket-priority-${priority}`}
                            className="flex min-w-0 flex-1 cursor-pointer items-center font-normal"
                          >
                            <TicketPriorityBadge priority={priority} t={t} />
                          </Label>
                        </div>
                      ))}
                    </PopoverContent>
                  </Popover>

                  {/* 分类来自 facets：只列出当前用户看得见的工单里真出现过的分类，
                      避免给出一个选了必定空手而归的选项 */}
                  {facets?.categories?.length ? (
                    <Select
                      value={category}
                      onValueChange={(value) => {
                        setCategory(value === "__all__" ? "" : String(value))
                        resetToFirstPage()
                      }}
                    >
                      <SelectTrigger
                        className="w-40"
                        aria-label={t("tickets.colCategory", "分类")}
                      >
                        <SelectValue
                          placeholder={t("tickets.colCategory", "分类")}
                        />
                      </SelectTrigger>
                      <SelectContent align="start">
                        <SelectGroup>
                          <SelectItem value="__all__">
                            {t("tickets.allCategory", "全部分类")}
                          </SelectItem>
                          {facets.categories.map((item) => (
                            <SelectItem key={item.name} value={item.name}>
                              {item.name}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  ) : null}

                  <Button
                    type="button"
                    variant={starredOnly ? "default" : "outline"}
                    aria-pressed={starredOnly}
                    onClick={() => {
                      setStarredOnly((current) => !current)
                      resetToFirstPage()
                    }}
                  >
                    <StarIcon aria-hidden="true" />
                    {t("tickets.viewStarred")}
                  </Button>

                  {hasActiveFilters && (
                    <Button
                      type="button"
                      variant="ghost"
                      className="text-muted-foreground"
                      onClick={handleClearFilters}
                    >
                      {t("tickets.clearFilters")}
                    </Button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <GridSettings
                    idPrefix="tickets"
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
                    aria-label={t("tickets.refresh", "刷新")}
                  >
                    <RefreshCwIcon aria-hidden="true" />
                    {t("tickets.refresh", "刷新")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleExport}
                  >
                    <FileDownIcon aria-hidden="true" />
                    {t("tickets.export")}
                  </Button>
                </div>
              </div>
            </div>

            {selectedCount > 0 ? (
              <div className="flex flex-col gap-3 border-y bg-muted/30 px-(--frame-panel-header-px) py-(--frame-panel-header-py) lg:flex-row lg:items-center lg:justify-between">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <Badge variant="outline">
                    {t("tickets.selectedCount", String(selectedCount))}
                  </Badge>
                  {bulkStatusOptions.length === 0 && (
                    <span className="text-sm text-muted-foreground">
                      {t("tickets.bulkStatusNone")}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                  <Select
                    value={bulkStatus}
                    onValueChange={(value) => {
                      const status = String(value) as TicketStatus
                      setBulkStatus(status)
                      // 批量关单同样先选结案码，一个码作用于整批；取消弹框把下拉复位
                      closureGate.request(
                        {
                          status,
                          subject: t("closure.bulkSubject", String(selectedCount)),
                        },
                        (closure) => bulkMutation.mutate({ action: "status", status, ...(closure ?? {}) })
                      )
                      if (needsClosure(status)) setBulkStatus("")
                    }}
                    disabled={
                      bulkStatusOptions.length === 0 || bulkMutation.isPending
                    }
                  >
                    <SelectTrigger
                      className="w-[150px]"
                      aria-label={t("tickets.bulkStatus")}
                    >
                      <SelectValue placeholder={t("tickets.bulkStatus")} />
                    </SelectTrigger>
                    <SelectContent align="end">
                      <SelectGroup>
                        {bulkStatusOptions.map((status) => (
                          <SelectItem key={status} value={status}>
                            {t(`status.${status}`, status)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>

                  <Select
                    value={bulkPriority}
                    onValueChange={(value) => {
                      const priority = String(value) as TicketPriority
                      setBulkPriority(priority)
                      bulkMutation.mutate({ action: "priority", priority })
                    }}
                    disabled={bulkMutation.isPending}
                  >
                    <SelectTrigger
                      className="w-[150px]"
                      aria-label={t("tickets.bulkPriority")}
                    >
                      <SelectValue placeholder={t("tickets.bulkPriority")} />
                    </SelectTrigger>
                    <SelectContent align="end">
                      <SelectGroup>
                        {TICKET_PRIORITIES.map((priority) => (
                          <SelectItem key={priority} value={priority}>
                            {t(`priority.${priority}`, priority)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>

                  <Select
                    value={bulkAssignee}
                    onValueChange={(value) => {
                      const assigneeId = String(value)
                      setBulkAssignee(assigneeId)
                      bulkMutation.mutate({ action: "assign", assigneeId })
                    }}
                    disabled={bulkMutation.isPending}
                  >
                    <SelectTrigger
                      className="w-[170px]"
                      aria-label={t("tickets.bulkAssign")}
                    >
                      <SelectValue placeholder={t("tickets.bulkAssign")} />
                    </SelectTrigger>
                    <SelectContent align="end">
                      <SelectGroup>
                        {(assignableUsers ?? []).map((user) => (
                          <SelectItem key={user.id} value={user.id}>
                            {user.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>

                  <Button
                    type="button"
                    variant="outline"
                    disabled={bulkMutation.isPending}
                    onClick={() =>
                      bulkMutation.mutate({ action: "assign", assigneeId: null })
                    }
                  >
                    {t("tickets.bulkUnassign")}
                  </Button>

                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setRowSelection({})}
                  >
                    {t("tickets.clearSelection")}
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
              rowsPerPageLabel={t("tickets.rowsPerPage")}
              previousPageLabel={t("tickets.prevPage")}
              nextPageLabel={t("tickets.nextPage")}
              info={t(
                "tickets.pageInfo",
                String(pagination.pageIndex + 1),
                String(totalPages),
                String(total)
              )}
            />
          </FrameFooter>
        </Frame>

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
                      pendingDelete.ticketNumber || pendingDelete.title || ""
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
                  deleteTicket.mutate(target.id, {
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

        <TicketDetailSheet
          ticket={detailTicket}
          onOpenChange={(open) => {
            if (!open) setDetailId(null)
          }}
          // 抽屉里已经确认过一次，这里直接删，不再弹第二个确认框
          onDelete={(ticket) => {
            setDetailId(null)
            deleteTicket.mutate(ticket.id, {
              onSuccess: () => toast.success(t("common.deleteSuccess")),
              onError: (error: Error) =>
                toast.error(t("common.deleteFailed"), { description: error.message }),
            })
          }}
        />
        {closureGate.dialog}
      </ReuiDataGrid>
    </TooltipProvider>
  )
}
