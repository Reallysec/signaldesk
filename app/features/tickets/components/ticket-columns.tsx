// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 工单表格的列定义。
 *
 * 写法完全照 Escalation Queue（features/exceptions/components/exception-columns.tsx）
 * 与 Contacts（features/contacts/components/columns.tsx）那两份：DataGridColumnHeader
 * 做表头与排序、DataGridTableRowSelect 做选择列、meta.skeleton 给骨架屏、
 * meta.headerTitle 供 Settings 弹层的显示列开关读取。
 *
 * 徽章配色沿用模板既有的 Badge variant 体系，不自选颜色：
 * 状态是「一个短闭集 + 需要一眼分辨」，跟 Escalation Queue 的 SLA 列同类，用 *-outline；
 * 优先级跟那张表的 Handling 列同类（一档一色的处置级别），用 *-light。
 */

import { memo } from "react"
import { Link } from "@tanstack/react-router"
import type { ColumnDef, Row } from "@tanstack/react-table"
import {
  ClockIcon,
  CopyIcon,
  EyeIcon,
  PanelRightIcon,
  MoreHorizontalIcon,
  StarIcon,
  Trash2Icon,
} from "lucide-react"

import { Badge, type BadgeProps } from "@/components/reui/badge"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
import {
  DataGridTableRowSelect,
  DataGridTableRowSelectAll,
} from "@/components/reui/data-grid/data-grid-table"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { AvatarImage } from "@/features/shared/avatar-image"
import { cn } from "@/lib/utils"
import { DateTimeText } from "@/features/shared/date-time"

import type { Ticket, TicketPriority, TicketStatus } from "../api"

/** language-provider 的 t，列定义不是组件，拿不到 context，只能由调用方传进来 */
type Translate = (keyOrZh: string, ...args: string[]) => string

export type TicketRowAction = "view" | "copy" | "delete"

export const TICKET_STATUS_BADGE_VARIANT: Record<
  TicketStatus,
  BadgeProps["variant"]
> = {
  NEW: "info-outline",
  TRIAGE: "warning-outline",
  IN_PROGRESS: "primary-outline",
  PENDING: "secondary",
  RESOLVED: "success-outline",
  CLOSED: "outline",
  REOPENED: "destructive-outline",
}

export const TICKET_PRIORITY_BADGE_VARIANT: Record<
  TicketPriority,
  BadgeProps["variant"]
> = {
  P1: "destructive-light",
  P2: "warning-light",
  P3: "info-light",
  P4: "secondary",
}

export function TicketStatusBadge({
  status,
  t,
}: {
  status: string
  t: Translate
}) {
  // 后端可能返回字典外的状态（新增状态但前端没跟上），落到 outline 而不是 undefined
  const variant =
    TICKET_STATUS_BADGE_VARIANT[status as TicketStatus] ?? "outline"
  return <Badge variant={variant}>{t(`status.${status}`, status)}</Badge>
}

export function TicketPriorityBadge({
  priority,
  t,
}: {
  priority: string
  t: Translate
}) {
  const variant =
    TICKET_PRIORITY_BADGE_VARIANT[priority as TicketPriority] ?? "secondary"
  return <Badge variant={variant}>{t(`priority.${priority}`, priority)}</Badge>
}

const StarCell = memo(function StarCell({
  ticket,
  starred,
  onToggle,
  t,
}: {
  ticket: Ticket
  starred: boolean
  onToggle: (ticket: Ticket, star: boolean) => void
  t: Translate
}) {
  const label = starred ? t("tickets.unstar") : t("tickets.star")

  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      className="size-7"
      aria-label={label}
      title={label}
      aria-pressed={starred}
      onClick={(event) => {
        // 星标不能顺带触发行选中/行点击
        event.stopPropagation()
        onToggle(ticket, !starred)
      }}
    >
      <StarIcon
        className={cn(
          "size-4",
          starred ? "fill-warning text-warning" : "text-muted-foreground"
        )}
        aria-hidden="true"
      />
    </Button>
  )
})

function AssigneeCell({ ticket, t }: { ticket: Ticket; t: Translate }) {
  const assignee = ticket.assignee
  if (!assignee?.name) {
    return (
      <span className="text-sm text-muted-foreground">
        {t("tickets.unassigned")}
      </span>
    )
  }

  return (
    <div className="flex min-w-0 items-center gap-2">
      <Avatar className="size-6 shrink-0">
        <AvatarImage src={assignee.avatar ?? ""} alt="" />
        <AvatarFallback className="text-[10px]">
          {assignee.name.slice(0, 2)}
        </AvatarFallback>
      </Avatar>
      <span className="min-w-0 truncate text-sm text-foreground">
        {assignee.name}
      </span>
    </div>
  )
}

function ActionsCell({
  row,
  onAction,
  canDelete,
  t,
}: {
  row: Row<DataGridFeatures, Ticket>
  onAction: (action: TicketRowAction, ticket: Ticket) => void
  canDelete: boolean
  t: Translate
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            aria-label={t("common.actions")}
          >
            <MoreHorizontalIcon aria-hidden="true" />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-40">
        <DropdownMenuGroup>
          <DropdownMenuItem
            render={
              <Link to="/tickets/$ticketId" params={{ ticketId: row.original.id }} />
            }
          >
            <EyeIcon aria-hidden="true" />
            {t("team.viewDetails", "查看详情")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onAction("view", row.original)}>
            <PanelRightIcon aria-hidden="true" />
            {t("tickets.quickView", "速览")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onAction("copy", row.original)}>
            <CopyIcon aria-hidden="true" />
            {t("tickets.copyNumber", "复制工单编号")}
          </DropdownMenuItem>
        </DropdownMenuGroup>
        {canDelete ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onClick={() => onAction("delete", row.original)}
            >
              <Trash2Icon aria-hidden="true" />
              {t("common.delete")}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** 后端 sortBy 直接进 Prisma orderBy，只放行真实存在的字段，防止一个拼错的列 id 打出 500 */
export const TICKET_SORTABLE_COLUMNS = [
  "ticketNumber",
  "title",
  "status",
  "priority",
  "category",
  "createdAt",
  "updatedAt",
] as const

export function createTicketColumns({
  t,
  starredIds,
  onToggleStar,
  onAction,
  canDelete,
}: {
  t: Translate
  starredIds: Set<string>
  onToggleStar: (ticket: Ticket, star: boolean) => void
  onAction: (action: TicketRowAction, ticket: Ticket) => void
  /** DELETE /api/tickets/:id 后端只放行 SOC_MANAGER / OPS_ADMIN，低权角色不出删除项 */
  canDelete: boolean
}): ColumnDef<DataGridFeatures, Ticket>[] {
  return [
    {
      accessorKey: "id",
      id: "select",
      header: () => <DataGridTableRowSelectAll />,
      cell: ({ row }) => <DataGridTableRowSelect row={row} />,
      enableSorting: false,
      enableResizing: false,
      enableHiding: false,
      size: 40,
      meta: {
        // 模板标准：首列贴齐面板内边距，跟卡片标题、工具栏、分页在同一条竖线上
        headerClassName: "ps-(--frame-panel-header-px)",
        cellClassName: "ps-(--frame-panel-px)",
        skeleton: <Skeleton className="size-4 rounded-full" />,
      },
    },
    {
      accessorKey: "id",
      id: "star",
      header: () => null,
      cell: ({ row }) => (
        <StarCell
          ticket={row.original}
          starred={starredIds.has(row.original.id)}
          onToggle={onToggleStar}
          t={t}
        />
      ),
      enableSorting: false,
      enableResizing: false,
      enableHiding: false,
      size: 44,
      meta: {
        headerTitle: t("tickets.star"),
        skeleton: <Skeleton className="size-4 rounded-full" />,
      },
    },
    {
      accessorKey: "ticketNumber",
      id: "ticketNumber",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("tickets.colNumber", "工单编号")}
          visibility={true}
          column={column}
        />
      ),
      // 编号是工单的身份，点它直达详情页（用户 2026-09-13）；列宽按 TKT-YYYYMM-NNNNNN
      // 17 位等宽字符算，140 会截断
      cell: ({ row }) => (
        <Link
          to="/tickets/$ticketId"
          params={{ ticketId: row.original.id }}
          className="font-mono text-sm whitespace-nowrap text-muted-foreground hover:text-foreground hover:underline"
        >
          {row.original.ticketNumber || "-"}
        </Link>
      ),
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      size: 180,
      minSize: 170,
      meta: {
        headerTitle: t("tickets.colNumber", "工单编号"),
        skeleton: <Skeleton className="h-4 w-24" />,
      },
    },
    {
      accessorKey: "title",
      id: "title",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("tickets.colTitle", "标题")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => (
        <div className="min-w-0">
          <div
            className="line-clamp-1 font-medium text-foreground"
            title={row.original.title ?? ""}
          >
            {row.original.title || "-"}
          </div>
          {row.original.customerName ? (
            <div className="line-clamp-1 text-xs text-muted-foreground">
              {row.original.customerName}
            </div>
          ) : null}
        </div>
      ),
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      size: 320,
      minSize: 200,
      meta: {
        headerTitle: t("tickets.colTitle", "标题"),
        skeleton: (
          <div className="flex flex-col gap-1">
            <Skeleton className="h-3.5 w-56" />
            <Skeleton className="h-3 w-32" />
          </div>
        ),
      },
    },
    {
      accessorKey: "status",
      id: "status",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("tickets.colStatus", "状态")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => <TicketStatusBadge status={row.original.status} t={t} />,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      size: 110,
      meta: {
        headerTitle: t("tickets.colStatus", "状态"),
        skeleton: <Skeleton className="h-5 w-16 rounded-sm" />,
      },
    },
    {
      accessorKey: "priority",
      id: "priority",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("tickets.colPriority", "优先级")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => (
        <TicketPriorityBadge priority={row.original.priority} t={t} />
      ),
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      size: 110,
      meta: {
        headerTitle: t("tickets.colPriority", "优先级"),
        skeleton: <Skeleton className="h-5 w-14 rounded-sm" />,
      },
    },
    {
      id: "sla",
      accessorFn: (row) => (row.slaStatus?.breached ? 1 : 0),
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("tickets.colSla", "SLA")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) =>
        row.original.slaStatus?.breached ? (
          <Badge variant="destructive-outline">
            <ClockIcon aria-hidden="true" />
            {t("tickets.slaOverdue")}
          </Badge>
        ) : (
          <span className="text-sm text-muted-foreground">-</span>
        ),
      // 后端没有按 SLA 排序的字段，本地排序在服务端分页下只会排乱当前这一页
      enableSorting: false,
      enableHiding: true,
      enableResizing: true,
      size: 120,
      meta: {
        headerTitle: t("tickets.colSla", "SLA"),
        skeleton: <Skeleton className="h-5 w-16 rounded-sm" />,
      },
    },
    {
      id: "assignee",
      accessorFn: (row) => row.assignee?.name ?? "",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("tickets.colAssignee", "负责人")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => <AssigneeCell ticket={row.original} t={t} />,
      enableSorting: false,
      enableHiding: true,
      enableResizing: true,
      size: 160,
      meta: {
        headerTitle: t("tickets.colAssignee", "负责人"),
        skeleton: (
          <div className="flex items-center gap-2">
            <Skeleton className="size-6 shrink-0 rounded-full" />
            <Skeleton className="h-3.5 w-20" />
          </div>
        ),
      },
    },
    {
      accessorKey: "category",
      id: "category",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("tickets.colCategory", "分类")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => (
        <span className="min-w-0 truncate text-sm text-muted-foreground">
          {row.original.category || "-"}
        </span>
      ),
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      size: 140,
      meta: {
        headerTitle: t("tickets.colCategory", "分类"),
        skeleton: <Skeleton className="h-4 w-20" />,
      },
    },
    {
      accessorKey: "createdAt",
      id: "createdAt",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("tickets.colCreatedAt", "创建时间")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => (
        <DateTimeText
          value={row.original.createdAt}
          className="text-sm whitespace-nowrap text-muted-foreground tabular-nums"
        />
      ),
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      size: 160,
      meta: {
        headerTitle: t("tickets.colCreatedAt", "创建时间"),
        skeleton: <Skeleton className="h-4 w-28" />,
      },
    },
    {
      id: "actions",
      header: () => null,
      cell: ({ row }) => (
        <ActionsCell row={row} onAction={onAction} canDelete={canDelete} t={t} />
      ),
      enableSorting: false,
      enableResizing: false,
      enableHiding: false,
      size: 56,
      meta: {
        headerClassName: "pe-(--frame-panel-header-px)",
        cellClassName: "pe-(--frame-panel-px)",
        skeleton: <Skeleton className="size-7 rounded-md" />,
      },
    },
  ]
}
