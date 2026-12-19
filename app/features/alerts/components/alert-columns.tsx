// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 告警表格的列定义。
 *
 * 写法完全照工单那份（features/tickets/components/ticket-columns.tsx）：
 * DataGridColumnHeader 做表头与排序、DataGridTableRowSelect 做选择列、
 * meta.skeleton 给骨架屏、meta.headerTitle 供 Settings 弹层的显示列开关读取。
 *
 * 徽章配色沿用同一套 Badge variant，不自选颜色：
 * 状态是短闭集且要一眼分辨，用 *-outline；严重度是一档一色的处置级别，
 * 跟工单优先级同类，用 *-light。CRITICAL/HIGH 对齐 P1/P2 的红与橙 ——
 * 同一起事件从告警走到工单，颜色不能中途换一套。
 */

import type { ColumnDef, Row } from "@tanstack/react-table"
import { Link } from "@tanstack/react-router"
import { CopyIcon, MoreHorizontalIcon, Trash2Icon } from "lucide-react"

import { Badge, type BadgeProps } from "@/components/reui/badge"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
import {
  DataGridTableRowSelect,
  DataGridTableRowSelectAll,
} from "@/components/reui/data-grid/data-grid-table"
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
import { DateTimeText } from "@/features/shared/date-time"

import { alertTicketRoute, type Alert, type AlertSeverity, type AlertStatus } from "../api"

/** language-provider 的 t，列定义不是组件，拿不到 context，只能由调用方传进来 */
type Translate = (keyOrZh: string, ...args: string[]) => string

export type AlertRowAction = "copy" | "delete"

export const ALERT_STATUS_BADGE_VARIANT: Record<
  AlertStatus,
  BadgeProps["variant"]
> = {
  NEW: "info-outline",
  ACKNOWLEDGED: "warning-outline",
  IN_PROGRESS: "primary-outline",
  RESOLVED: "success-outline",
  CLOSED: "outline",
  FALSE_POSITIVE: "secondary",
}

export const ALERT_SEVERITY_BADGE_VARIANT: Record<
  AlertSeverity,
  BadgeProps["variant"]
> = {
  CRITICAL: "destructive-light",
  HIGH: "warning-light",
  MEDIUM: "info-light",
  LOW: "secondary",
  INFO: "secondary",
}

export function AlertStatusBadge({
  status,
  t,
}: {
  status: string
  t: Translate
}) {
  // 后端可能返回字典外的状态（新增状态但前端没跟上），落到 outline 而不是 undefined
  const variant = ALERT_STATUS_BADGE_VARIANT[status as AlertStatus] ?? "outline"
  return <Badge variant={variant}>{t(`alertStatus.${status}`, status)}</Badge>
}

export function AlertSeverityBadge({
  severity,
  t,
}: {
  severity: string
  t: Translate
}) {
  const variant =
    ALERT_SEVERITY_BADGE_VARIANT[severity as AlertSeverity] ?? "secondary"
  return <Badge variant={variant}>{t(`severity.${severity}`, severity)}</Badge>
}

/**
 * 压制标记：这条告警入库了但没建单，原因 + 哪条规则。
 * why 用 warning-light 而不是灰色：被压制的告警是「有人决定不看」，值班要一眼看出来，
 * 不能跟已处置的混成一片灰。
 */
export function AlertSuppressBadge({
  alert,
  t,
}: {
  alert: Pick<Alert, "suppressReason" | "suppressRuleName">
  t: Translate
}) {
  if (!alert.suppressReason) return null
  const label = t(`alertSuppress.${alert.suppressReason}`, alert.suppressReason)
  return (
    <Badge
      variant="warning-light"
      className="max-w-full"
      title={alert.suppressRuleName ? `${label}: ${alert.suppressRuleName}` : label}
    >
      <span className="truncate">{label}</span>
    </Badge>
  )
}

/**
 * 关联工单单元格。
 *
 * 告警一旦建了单，下一步是打开那张工单。链接去 /tickets/:ticketId。
 * 只有编号、没有 id 时不链到列表：列表打不开这张单，点了等于没去。
 */
function TicketCell({ alert, t }: { alert: Alert; t: Translate }) {
  if (!alert.ticketNumber) {
    // 没工单的原因就在这一格说清楚：被压制的显示压制原因，而不是一个看不出所以然的 -
    return alert.suppressReason ? (
      <AlertSuppressBadge alert={alert} t={t} />
    ) : (
      <span className="text-sm text-muted-foreground">-</span>
    )
  }
  const route = alertTicketRoute(alert)
  if (!route) {
    return <span className="font-mono text-xs">{alert.ticketNumber}</span>
  }
  return (
    <Link
      to={route.to}
      params={{ ticketId: route.ticketId }}
      title={t("alerts.viewTicket")}
      aria-label={`${t("alerts.viewTicket")} ${alert.ticketNumber}`}
      className="font-mono text-xs text-primary underline-offset-4 hover:underline"
      onClick={(event) => event.stopPropagation()}
    >
      {alert.ticketNumber}
    </Link>
  )
}

function ActionsCell({
  row,
  onAction,
  canDelete,
  t,
}: {
  row: Row<DataGridFeatures, Alert>
  onAction: (action: AlertRowAction, alert: Alert) => void
  /** 后端只放 SOC_MANAGER / OPS_ADMIN 删告警，分析师看不到这项，免得点完吃 403 */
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
          <DropdownMenuItem onClick={() => onAction("copy", row.original)}>
            <CopyIcon aria-hidden="true" />
            {t("alerts.copyId", "复制告警编号")}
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
export const ALERT_SORTABLE_COLUMNS = [
  "alertId",
  "title",
  "severity",
  "status",
  "sourcePlatform",
  "occurrenceCount",
  "alertTime",
  "createdAt",
] as const

export function createAlertColumns({
  t,
  onAction,
  canDelete,
}: {
  t: Translate
  onAction: (action: AlertRowAction, alert: Alert) => void
  canDelete: boolean
}): ColumnDef<DataGridFeatures, Alert>[] {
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
      accessorKey: "alertId",
      id: "alertId",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("alerts.colId", "告警编号")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => (
        <span className="font-mono text-sm text-muted-foreground">
          {row.original.alertId || "-"}
        </span>
      ),
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      size: 150,
      meta: {
        headerTitle: t("alerts.colId", "告警编号"),
        skeleton: <Skeleton className="h-4 w-24" />,
      },
    },
    {
      accessorKey: "title",
      id: "title",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("alerts.colTitle", "标题")}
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
          {/* 副行放规则名而不是描述：分析师判「这条该不该看」靠的是命中了哪条规则，
              描述往往是同一条规则的模板文案，放出来占一行却区分不了任何两条告警 */}
          {row.original.ruleName && row.original.ruleName !== row.original.title ? (
            <div className="line-clamp-1 text-xs text-muted-foreground">
              {row.original.ruleName}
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
        headerTitle: t("alerts.colTitle", "标题"),
        skeleton: (
          <div className="flex flex-col gap-1">
            <Skeleton className="h-3.5 w-56" />
            <Skeleton className="h-3 w-32" />
          </div>
        ),
      },
    },
    {
      accessorKey: "severity",
      id: "severity",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("alerts.colSeverity", "严重度")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => (
        <AlertSeverityBadge severity={row.original.severity} t={t} />
      ),
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      size: 110,
      meta: {
        headerTitle: t("alerts.colSeverity", "严重度"),
        skeleton: <Skeleton className="h-5 w-14 rounded-sm" />,
      },
    },
    {
      accessorKey: "status",
      id: "status",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("alerts.colStatus", "状态")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => <AlertStatusBadge status={row.original.status} t={t} />,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      size: 120,
      meta: {
        headerTitle: t("alerts.colStatus", "状态"),
        skeleton: <Skeleton className="h-5 w-16 rounded-sm" />,
      },
    },
    {
      accessorKey: "sourcePlatform",
      id: "sourcePlatform",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("alerts.colSource", "来源平台")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => (
        <span className="text-sm text-muted-foreground">
          {row.original.sourcePlatform || "-"}
        </span>
      ),
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      size: 120,
      meta: {
        headerTitle: t("alerts.colSource", "来源平台"),
        skeleton: <Skeleton className="h-4 w-16" />,
      },
    },
    {
      accessorKey: "occurrenceCount",
      id: "occurrenceCount",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("alerts.colCount", "重复次数")}
          visibility={true}
          column={column}
        />
      ),
      // 同指纹告警会被合并计数，1 次和 200 次是完全不同的处置优先级，
      // 只显示标题的话这两条长得一模一样
      cell: ({ row }) => {
        const count = row.original.occurrenceCount
        return (
          <span className="text-sm tabular-nums text-muted-foreground">
            {typeof count === "number" ? count : "-"}
          </span>
        )
      },
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      // 按英文列头「Occurrences」+ 排序图标定宽；100 时列头溢出盖住右邻列
      size: 130,
      meta: {
        headerTitle: t("alerts.colCount", "重复次数"),
        skeleton: <Skeleton className="h-4 w-10" />,
      },
    },
    {
      accessorKey: "ticketNumber",
      id: "ticketNumber",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("alerts.colTicket", "关联工单")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => <TicketCell alert={row.original} t={t} />,
      // 后端 sortBy 白名单里没有 ticketNumber，本地排序在服务端分页下只会排乱当前这一页
      enableSorting: false,
      enableHiding: true,
      enableResizing: true,
      size: 150,
      meta: {
        headerTitle: t("alerts.colTicket", "关联工单"),
        skeleton: <Skeleton className="h-4 w-20" />,
      },
    },
    {
      accessorKey: "alertTime",
      id: "alertTime",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("alerts.colTime", "告警时间")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => (
        <DateTimeText
          value={row.original.alertTime}
          className="text-sm whitespace-nowrap text-muted-foreground tabular-nums"
        />
      ),
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      size: 160,
      meta: {
        headerTitle: t("alerts.colTime", "告警时间"),
        skeleton: <Skeleton className="h-4 w-28" />,
      },
    },
    {
      id: "actions",
      header: () => null,
      cell: ({ row }) => <ActionsCell row={row} onAction={onAction} canDelete={canDelete} t={t} />,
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
