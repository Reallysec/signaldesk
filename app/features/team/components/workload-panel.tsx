// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 人员负载视图。数据来自 GET /api/users/workload，所有汇总数字都是后端算好的，
 * 前端不再算一遍。
 *
 * 外壳全部是模板现成的模块，只换数据源：
 *   四张状态灯卡片 -> 仪表盘的 KPI 卡（features/dashboard/ticket-metric-cards）
 *                    同一套 Frame dense + FrameHeader + 大数字 + Separator + 两行说明；
 *   人员明细       -> 人员网格那张 ReUI DataGrid（Frame dense + DataGridScrollArea +
 *                    DataGridPagination），列头、骨架、密度、边距与 members-grid 一致。
 * 团队承载力（在手 / 上限 / 利用率）写在网格的 FrameDescription 里，跟人员网格
 * 头部「共 N 名成员」同一位置。旧页的甜甜圈不是模板模块，不保留。
 *
 * 人名链到 /tickets?view=table&assigneeId=<id> 下钻。
 */

import { useMemo, useState, type ReactNode } from "react"
import { Link } from "@tanstack/react-router"
import {
  useTable,
  type ColumnDef,
  type PaginationState,
  type Row,
  type SortingState,
} from "@tanstack/react-table"
import {
  CircleDotIcon,
  CircleIcon,
  MoonIcon,
  OctagonAlertIcon,
} from "lucide-react"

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
  FrameDescription,
  FrameFooter,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { AvatarImage } from "@/features/shared/avatar-image"
import { cn } from "@/lib/utils"

import {
  useWorkload,
  type LoadState,
  type WorkloadItem,
  type WorkloadSummary,
} from "../api"
import { initials, ROLE_LABEL_KEY } from "./data"

/** 状态灯配色：一处定义，卡片与网格共用 */
const LOAD_STATE_STYLE: Record<
  LoadState,
  { dot: string; bar: string; labelKey: string; icon: ReactNode }
> = {
  IDLE: {
    dot: "bg-sky-500",
    bar: "bg-sky-500",
    labelKey: "workload.stateIdle",
    icon: <CircleIcon />,
  },
  NORMAL: {
    dot: "bg-emerald-500",
    bar: "bg-emerald-500",
    labelKey: "workload.stateNormal",
    icon: <CircleDotIcon />,
  },
  FULL: {
    dot: "bg-amber-500",
    bar: "bg-amber-500",
    labelKey: "workload.stateFull",
    icon: <OctagonAlertIcon />,
  },
  OFF_DUTY: {
    dot: "bg-muted-foreground/50",
    bar: "bg-muted-foreground/50",
    labelKey: "workload.stateOffDuty",
    icon: <MoonIcon />,
  },
}

const STATE_ORDER: LoadState[] = ["IDLE", "NORMAL", "FULL", "OFF_DUTY"]

const REASON_KEY: Record<string, string> = {
  INACTIVE: "workload.reasonInactive",
  UNAVAILABLE: "workload.reasonUnavailable",
  OUT_OF_SCHEDULE: "workload.reasonOutOfSchedule",
}

/** 同 members-grid：Compact 是模板出厂的行高，Comfortable 加余量 */
const BODY_ROW_CLASS = "[&>td]:h-14"

export function WorkloadView({
  active,
  initialWorkload,
  viewToggle,
}: {
  /** 没切到这个视图就不打接口，负载是一次聚合查询 */
  active: boolean
  initialWorkload?: WorkloadSummary
  viewToggle?: ReactNode
}) {
  const { t } = useLanguage()
  const { data, isLoading, error } = useWorkload(active, initialWorkload)

  return (
    <div className="flex flex-col gap-5">
      <StateCards summary={data} />
      <WorkloadGrid
        summary={data}
        isLoading={isLoading}
        errorMessage={
          error ? (error instanceof Error ? error.message : t("workload.fetchError")) : null
        }
        viewToggle={viewToggle}
      />
    </div>
  )
}

/** 仪表盘 KPI 卡的同一套骨架，一盏状态灯一张 */
function StateCards({ summary }: { summary?: WorkloadSummary }) {
  const { t } = useLanguage()
  const total = summary?.totalStaff ?? 0

  return (
    <div className="grid auto-rows-fr items-stretch gap-6 @4xl:grid-cols-4">
      {STATE_ORDER.map((state) => {
        const style = LOAD_STATE_STYLE[state]
        const count = summary?.byState[state] ?? 0
        const share = total > 0 ? Math.round((count / total) * 100) : 0
        return (
          <Frame key={state} dense className="h-full min-w-0">
            <FrameHeader className="flex-row flex-wrap items-center justify-between gap-3 pb-[calc(var(--frame-panel-header-py)+2px)]">
              <FrameTitle className="flex items-center gap-2 text-sm font-medium text-foreground/70">
                <span className={cn("size-2 shrink-0 rounded-full", style.dot)} aria-hidden />
                {t(style.labelKey)}
              </FrameTitle>
              <div className="[&_svg]:size-4 [&_svg]:text-muted-foreground">{style.icon}</div>
            </FrameHeader>
            <FramePanel className="flex flex-1 flex-col gap-2.5">
              <div className="flex flex-wrap items-center gap-2.5">
                {summary ? (
                  <span className="text-2xl font-medium tracking-tight text-foreground">
                    {count}
                    <span className="font-medium text-muted-foreground/40"> / {total}</span>
                  </span>
                ) : (
                  <Skeleton className="h-8 w-20" />
                )}
                {summary && total > 0 ? <Badge variant="outline">{share}%</Badge> : null}
              </div>
              <Separator />
              <div className="text-xs text-muted-foreground">
                {t("workload.staffCount", String(count))}
              </div>
            </FramePanel>
          </Frame>
        )
      })}
    </div>
  )
}

// ── 明细网格 ──

const PersonCell = ({ row }: { row: Row<DataGridFeatures, WorkloadItem> }) => {
  const { t } = useLanguage()
  const o = row.original
  return (
    <div className="flex items-center gap-2">
      <Avatar className="size-8 shrink-0">
        <AvatarImage src={o.avatar ?? ""} alt="" />
        <AvatarFallback>{initials(o.name)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0">
        {/* 人名即下钻入口：点进去就是他名下的工单列表 */}
        <Link
          to="/tickets"
          search={{ view: "table", assigneeId: o.id }}
          title={t("workload.drillDown", o.name)}
          className="line-clamp-1 font-medium text-foreground hover:underline"
        >
          {o.name}
        </Link>
        <div className="line-clamp-1 text-xs text-muted-foreground">
          {t(ROLE_LABEL_KEY[o.role as keyof typeof ROLE_LABEL_KEY] ?? o.role, o.role)}
          {o.assignmentGroups.length > 0 ? ` · ${o.assignmentGroups.join(", ")}` : ""}
        </div>
      </div>
    </div>
  )
}

function StateCell({ row }: { row: Row<DataGridFeatures, WorkloadItem> }) {
  const { t } = useLanguage()
  const style = LOAD_STATE_STYLE[row.original.loadState]
  return (
    <div className="min-w-0">
      <Badge variant="outline">
        <span className={cn("size-1.5 shrink-0 rounded-full!", style.dot)} />
        {t(style.labelKey)}
      </Badge>
      {row.original.loadReason ? (
        <div className="mt-0.5 truncate text-xs text-muted-foreground">
          {t(REASON_KEY[row.original.loadReason])}
        </div>
      ) : null}
    </div>
  )
}

function WipCell({ row }: { row: Row<DataGridFeatures, WorkloadItem> }) {
  const { t } = useLanguage()
  const o = row.original
  const style = LOAD_STATE_STYLE[o.loadState]
  // maxWip=0 是「不限」，没有分母，进度条画成 0 会误导成「完全空闲」，不限的人不画条
  const pct = o.utilization === null ? null : Math.min(100, o.utilization)
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-foreground tabular-nums">
          {o.currentWip}
          {o.maxWip > 0 ? (
            <span className="font-normal text-muted-foreground"> / {o.maxWip}</span>
          ) : null}
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {pct === null ? t("workload.unlimited") : `${o.utilization}%`}
        </span>
      </div>
      {pct === null ? null : (
        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div className={cn("h-full rounded-full", style.bar)} style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  )
}

/**
 * 近 N 日每日处理量的热力条。深浅按全表最大值归一，不按各人自己的最大值：
 * 按行归一的话，一天结 1 张和一天结 30 张都满格深色，看不出量级差异。
 */
function Heatmap({
  values,
  dayKeys,
  max,
}: {
  values: number[]
  dayKeys: string[]
  max: number
}) {
  // ponytail: 悬浮提示用原生 title，一行 14 格 × 上百人不值得上 Tooltip 组件
  return (
    <div className="flex items-center gap-0.5">
      {values.map((v, i) => (
        <span
          key={dayKeys[i] ?? i}
          title={`${dayKeys[i] ?? ""} · ${v}`}
          className="size-3 shrink-0 rounded-[2px] bg-primary"
          style={{ opacity: max > 0 && v > 0 ? 0.25 + (v / max) * 0.75 : 0.08 }}
        />
      ))}
    </div>
  )
}

function WorkloadGrid({
  summary,
  isLoading,
  errorMessage,
  viewToggle,
}: {
  summary?: WorkloadSummary
  isLoading: boolean
  errorMessage: string | null
  viewToggle?: ReactNode
}) {
  const { t } = useLanguage()
  const items = summary?.items ?? []
  const dayKeys = summary?.dayKeys ?? []
  const max = Math.max(0, ...items.flatMap((i) => i.dailyResolved))

  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 10 })
  const [sorting, setSorting] = useState<SortingState>([{ id: "currentWip", desc: true }])

  const columns = useMemo<ColumnDef<DataGridFeatures, WorkloadItem>[]>(
    () => [
      {
        accessorKey: "name",
        id: "name",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("workload.colPerson")} column={column} />
        ),
        cell: ({ row }) => <PersonCell row={row} />,
        enableSorting: true,
        size: 260,
        minSize: 220,
        meta: {
          headerTitle: t("workload.colPerson"),
          headerClassName: "ps-(--frame-panel-header-px)",
          cellClassName: "ps-(--frame-panel-px)",
          skeleton: (
            <div className="flex min-w-0 items-center gap-2">
              <Skeleton className="size-8 shrink-0 rounded-full" />
              <div className="flex min-w-0 flex-col gap-0.5">
                <Skeleton className="h-3.5 w-32" />
                <Skeleton className="h-3 w-40" />
              </div>
            </div>
          ),
        },
      },
      {
        accessorKey: "loadState",
        id: "loadState",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("workload.colState")} column={column} />
        ),
        cell: ({ row }) => <StateCell row={row} />,
        enableSorting: true,
        size: 150,
        meta: {
          headerTitle: t("workload.colState"),
          skeleton: <Skeleton className="h-6 w-20 rounded-full" />,
        },
      },
      {
        accessorKey: "currentWip",
        id: "currentWip",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("workload.colWip")} column={column} />
        ),
        cell: ({ row }) => <WipCell row={row} />,
        enableSorting: true,
        size: 180,
        meta: {
          headerTitle: t("workload.colWip"),
          skeleton: (
            <div className="flex min-w-0 flex-col gap-1.5">
              <Skeleton className="h-4 w-16" />
              <Skeleton className="h-1.5 w-full rounded-full" />
            </div>
          ),
        },
      },
      {
        accessorKey: "slaComplianceRate",
        id: "slaComplianceRate",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("workload.colSla")} column={column} />
        ),
        // 没处理过工单的人没有达标率，显示「-」而不是 100%
        cell: ({ row }) => (
          <span className="text-sm tabular-nums">
            {row.original.slaComplianceRate === null ? "-" : `${row.original.slaComplianceRate}%`}
          </span>
        ),
        enableSorting: true,
        size: 110,
        meta: {
          headerTitle: t("workload.colSla"),
          skeleton: <Skeleton className="h-4 w-10" />,
        },
      },
      {
        accessorKey: "reassignedIn",
        id: "reassignedIn",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("workload.colReassigned")} column={column} />
        ),
        cell: ({ row }) => (
          <span className="text-sm tabular-nums">{row.original.reassignedIn}</span>
        ),
        enableSorting: true,
        size: 110,
        meta: {
          headerTitle: t("workload.colReassigned"),
          skeleton: <Skeleton className="h-4 w-8" />,
        },
      },
      {
        id: "daily",
        header: ({ column }) => (
          <DataGridColumnHeader
            title={t("workload.colDaily", String(dayKeys.length))}
            column={column}
          />
        ),
        cell: ({ row }) => (
          <Heatmap values={row.original.dailyResolved} dayKeys={dayKeys} max={max} />
        ),
        enableSorting: false,
        size: 220,
        meta: {
          headerTitle: t("workload.colDaily", String(dayKeys.length)),
          headerClassName: "pe-(--frame-panel-header-px)",
          cellClassName: "pe-(--frame-panel-px)",
          skeleton: <Skeleton className="h-3 w-40" />,
        },
      },
    ],
    [t, dayKeys, max]
  )

  const table = useTable({
    features: dataGridFeatures,
    columns,
    data: items,
    pageCount: Math.ceil(items.length / pagination.pageSize),
    getRowId: (row) => row.id,
    autoResetPageIndex: false,
    state: { pagination, sorting },
    onPaginationChange: setPagination,
    onSortingChange: setSorting,
  })

  const utilization =
    summary && summary.totalCapacity > 0
      ? Math.round((summary.totalWip / summary.totalCapacity) * 1000) / 10
      : null

  return (
    <DataGrid
      table={table}
      isLoading={isLoading}
      loadingMode="skeleton"
      recordCount={items.length}
      emptyMessage={
        errorMessage ?? (!isLoading && items.length === 0 ? t("users.noResults") : undefined)
      }
      tableLayout={{ headerSticky: true, dense: true }}
      tableClassNames={{ bodyRow: BODY_ROW_CLASS }}
    >
      <Frame dense variant="default" spacing="sm" className="w-full">
        <FrameHeader className="flex-row flex-wrap items-center justify-between gap-3 pb-[calc(var(--frame-panel-header-py)+2px)]">
          <div className="flex flex-col gap-0.5">
            <FrameTitle className="text-balance">{t("users.tabWorkload")}</FrameTitle>
            <FrameDescription className="text-xs text-pretty">
              {summary
                ? `${t("workload.capacityTitle")} ${summary.totalWip}${
                    summary.totalCapacity > 0 ? ` / ${summary.totalCapacity}` : ""
                  } · ${
                    utilization === null
                      ? t("workload.capacityUnlimited")
                      : `${utilization}%`
                  } · ${t("workload.staffCount", String(summary.totalStaff))}`
                : t("common.loading")}
            </FrameDescription>
          </div>
          {viewToggle}
        </FrameHeader>
        <FramePanel className="p-0 shadow-none">
          <DataGridScrollArea>
            <DataGridTable />
          </DataGridScrollArea>
          <Separator />
          <FrameFooter>
            <DataGridPagination sizes={[10, 25, 50]} />
          </FrameFooter>
        </FramePanel>
      </Frame>
    </DataGrid>
  )
}
