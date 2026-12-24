// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 公告页、租户页等列表页共用的壳：Frame 卡头（标题 + 说明 + 右侧动作按钮）、
 * DataGrid、底部分页。各页自己只配列与抽屉。
 *
 *   - 数据是 props 传入的真实行；分页 / 排序状态留在这里。
 *   - DataGrid 的 Frame dense、边距、骨架屏、空态与 402 / 403 降级写法照
 *     features/team/components/user-groups-panel.tsx，跟团队页保持同一套外观。
 *   - 按钮一律 default（全站控件 32px）。
 */

import { useState, type ReactNode } from "react"
import {
  useTable,
  type ColumnDef,
  type PaginationState,
  type RowData,
  type SortingState,
} from "@tanstack/react-table"

import {
  DataGrid,
  dataGridFeatures,
  type DataGridFeatures,
} from "@/components/reui/data-grid/data-grid"
import { DataGridPagination } from "@/components/reui/data-grid/data-grid-pagination"
import { DataGridScrollArea } from "@/components/reui/data-grid/data-grid-scroll-area"
import { DataGridTable } from "@/components/reui/data-grid/data-grid-table"
import { HelpTip } from "@/features/shared/help-tip"
import {
  Frame,
  FrameFooter,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { Separator } from "@/components/ui/separator"

/** 同 members-grid：默认行高 */
const BODY_ROW_CLASS = "[&>td]:h-14"

export function SettingsGrid<T extends RowData>({
  title,
  description,
  badge,
  action,
  columns,
  rows,
  isLoading,
  blocked,
  emptyMessage,
  initialSorting,
  getRowId,
  server,
}: {
  title: ReactNode
  /** 这块是干什么的：只进标题旁问号的悬停提示 */
  description?: string
  /** 企业版特征标签，放在标题右侧 */
  badge?: ReactNode
  /** 卡头右侧的按钮；没权限时传 null */
  action?: ReactNode
  columns: ColumnDef<DataGridFeatures, T>[]
  rows: T[]
  isLoading: boolean
  /** 402 / 403 或低权账号的说明，占据空态位置，不算报错 */
  blocked?: ReactNode
  emptyMessage: ReactNode
  initialSorting: SortingState
  getRowId: (row: T) => string
  /**
   * 服务端分页：rows 只是当前页，页码状态归调用方（features/shared/server-list.ts
   * 的 useServerList），总数与总页数来自后端。不传则整份 rows 在本地翻页。
   * 排序同理：传了 sorting / onSortingChange 就交给后端（manualSorting），
   * 列头能不能排由各表 enableSorting 对齐后端白名单；不传则只在当前页内排。
   */
  server?: {
    pagination: PaginationState
    onPaginationChange: (updater: PaginationState | ((old: PaginationState) => PaginationState)) => void
    total: number
    totalPages: number
    sorting?: SortingState
    onSortingChange?: (updater: SortingState | ((old: SortingState) => SortingState)) => void
  }
}) {
  const [localPagination, setLocalPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 10 })
  const [localSorting, setLocalSorting] = useState<SortingState>(initialSorting)
  const pagination = server?.pagination ?? localPagination
  const sorting = server?.sorting ?? localSorting

  const table = useTable({
    features: dataGridFeatures,
    columns,
    data: rows,
    manualPagination: Boolean(server),
    manualSorting: Boolean(server?.onSortingChange),
    pageCount: server ? server.totalPages : Math.ceil(rows.length / pagination.pageSize),
    rowCount: server?.total,
    getRowId,
    autoResetPageIndex: false,
    state: { pagination, sorting },
    onPaginationChange: server?.onPaginationChange ?? setLocalPagination,
    onSortingChange: server?.onSortingChange ?? setLocalSorting,
  })

  return (
    <DataGrid
      table={table}
      isLoading={!blocked && isLoading}
      loadingMode="skeleton"
      recordCount={server?.total ?? rows.length}
      emptyMessage={
        blocked ? blocked : !isLoading && rows.length === 0 ? emptyMessage : undefined
      }
      tableLayout={{ headerSticky: true, dense: true }}
      tableClassNames={{ bodyRow: BODY_ROW_CLASS }}
    >
      <Frame dense variant="default" spacing="sm" className="w-full">
        <FrameHeader className="flex-row flex-wrap items-center justify-between gap-3 pb-[calc(var(--frame-panel-header-py)+2px)]">
          <div className="flex flex-col gap-0.5">
            <FrameTitle className="flex items-center gap-2 text-balance">
              {title}
              {badge}
              {description ? <HelpTip label={typeof title === "string" ? title : ""} text={description} /> : null}
            </FrameTitle>
          </div>
          <div className="flex flex-wrap items-center gap-2">{action}</div>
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
