// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `solution-inventory-2` (components/ledger-columns.tsx).
 * Preview: https://reui.io/preview/base/solution-inventory-2
 *
 * 改了什么：
 *   1. 列换成旧页 src/features/assets 的：资产（名称 + 类型图标 tile）、类型、
 *      重要度（`*-light`）、IP / 主机名、负责人 / 部门、在办工单、状态（`*-outline`）。
 *      block 的缩略图 tile 换成仓库通行的 TileIcon（features/shared/tile-icon.tsx）。
 *   2. 行菜单换成查看 / 编辑 / 删除；增删改按后端 requireRoles 只给管理员。
 *   3. IconPlaceholder 换 lucide 直引；`icon-sm` 触发器改 `icon`（本模板 32px）。
 *   4. 文案走调用方传进来的 t（列工厂不是组件，拿不到 context）。
 */
import { type ColumnDef, type Row } from "@tanstack/react-table"
import { EyeIcon, MoreHorizontalIcon, PencilIcon, Trash2Icon } from "lucide-react"

import { Badge } from "@/components/reui/badge"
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
import { TileIcon } from "@/features/shared/tile-icon"
import { cn } from "@/lib/utils"

import type { AssetRow } from "../api"
import {
  CRITICALITY_BADGE_VARIANT,
  STATUS_BADGE_VARIANT,
  TYPE_ICON,
  critLabelKey,
  statusLabelKey,
  typeLabelKey,
} from "../data"

type Translate = (keyOrZh: string, ...args: string[]) => string

export type AssetRowAction = "view" | "edit" | "delete"

// ── Cells ──

function AssetCell({ row }: { row: AssetRow }) {
  const Icon = TYPE_ICON[row.type] ?? TYPE_ICON.OTHER
  return (
    <div className="flex min-w-0 items-center gap-3">
      <TileIcon>
        <Icon className="size-4" aria-hidden="true" />
      </TileIcon>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-foreground truncate text-sm font-medium">{row.name}</span>
        <span className="text-muted-foreground truncate text-xs">
          {row.operatingSystem || row.cloudProvider || "-"}
        </span>
      </div>
    </div>
  )
}

function AddressCell({ row }: { row: AssetRow }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 font-mono text-xs">
      <span className="text-foreground truncate">{row.ipAddresses.join(", ") || "-"}</span>
      <span className="text-muted-foreground truncate">{row.hostname || ""}</span>
    </div>
  )
}

function OwnerCell({ row }: { row: AssetRow }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-foreground truncate text-sm">{row.owner || "-"}</span>
      <span className="text-muted-foreground truncate text-xs">{row.department || ""}</span>
    </div>
  )
}

export function CriticalityBadge({ value, t }: { value: string; t: Translate }) {
  const variant = CRITICALITY_BADGE_VARIANT[value as AssetRow["criticality"]] ?? "secondary"
  return <Badge variant={variant}>{t(critLabelKey(value), value)}</Badge>
}

export function AssetStatusBadge({ value, t }: { value: string; t: Translate }) {
  const variant = STATUS_BADGE_VARIANT[value as AssetRow["status"]] ?? "outline"
  return <Badge variant={variant}>{t(statusLabelKey(value), value)}</Badge>
}

function LedgerActionsCell({
  row,
  canManage,
  onAction,
  t,
}: {
  row: Row<DataGridFeatures, AssetRow>
  canManage: boolean
  onAction: (action: AssetRowAction, item: AssetRow) => void
  t: Translate
}) {
  const item = row.original
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("asset.openMenu")}
          />
        }
      >
        <MoreHorizontalIcon className="size-4" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={() => onAction("view", item)}>
            <EyeIcon className="size-4" aria-hidden="true" />
            {t("asset.viewDetail")}
          </DropdownMenuItem>
          {/* 增删改是管理员的事（后端 requireRoles），低权账号连入口都不给，
              免得点进去撞 403 */}
          {canManage ? (
            <>
              <DropdownMenuItem onClick={() => onAction("edit", item)}>
                <PencilIcon className="size-4" aria-hidden="true" />
                {t("common.edit")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => onAction("delete", item)}>
                <Trash2Icon className="size-4" aria-hidden="true" />
                {t("common.delete")}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// ── Columns ──

export function createLedgerColumns({
  canManage,
  onAction,
  t,
}: {
  canManage: boolean
  onAction: (action: AssetRowAction, item: AssetRow) => void
  t: Translate
}): ColumnDef<DataGridFeatures, AssetRow>[] {
  return [
    {
      accessorKey: "id",
      id: "select",
      header: () => <DataGridTableRowSelectAll />,
      cell: ({ row }) => <DataGridTableRowSelect row={row} />,
      enableSorting: false,
      enableResizing: false,
      enableHiding: false,
      size: 36,
      meta: {
        headerClassName: "ps-(--frame-panel-px)",
        cellClassName: "ps-(--frame-panel-px)",
      },
    },
    {
      accessorFn: (row) => row.name,
      id: "name",
      header: ({ column }) => (
        <DataGridColumnHeader title={t("asset.colName")} column={column} />
      ),
      cell: ({ row }) => <AssetCell row={row.original} />,
      minSize: 220,
      enableSorting: true,
      enableHiding: false,
      meta: { autoSize: true },
    },
    {
      accessorFn: (row) => row.type,
      id: "type",
      header: ({ column }) => (
        <DataGridColumnHeader title={t("asset.colType")} column={column} />
      ),
      cell: ({ row }) => (
        <Badge variant="outline">{t(typeLabelKey(row.original.type), row.original.type)}</Badge>
      ),
      size: 120,
      enableSorting: true,
    },
    {
      accessorFn: (row) => row.criticality,
      id: "criticality",
      header: ({ column }) => (
        <DataGridColumnHeader title={t("asset.colCriticality")} column={column} />
      ),
      cell: ({ row }) => <CriticalityBadge value={row.original.criticality} t={t} />,
      size: 100,
      enableSorting: true,
    },
    {
      accessorFn: (row) => row.ipAddresses[0] ?? row.hostname ?? "",
      id: "hostname",
      header: ({ column }) => (
        <DataGridColumnHeader title={t("asset.colAddress")} column={column} />
      ),
      cell: ({ row }) => <AddressCell row={row.original} />,
      size: 180,
      enableSorting: true,
    },
    {
      accessorFn: (row) => row.owner ?? "",
      id: "owner",
      header: ({ column }) => (
        <DataGridColumnHeader title={t("asset.colOwner")} column={column} />
      ),
      cell: ({ row }) => <OwnerCell row={row.original} />,
      size: 150,
      enableSorting: true,
    },
    {
      accessorFn: (row) => row.openTicketCount,
      id: "openTickets",
      header: ({ column }) => (
        <DataGridColumnHeader title={t("asset.colOpenTickets")} column={column} />
      ),
      cell: ({ row }) => (
        <span
          className={cn(
            "text-sm font-medium tabular-nums",
            row.original.openTicketCount > 0 ? "text-foreground" : "text-muted-foreground"
          )}
        >
          {row.original.openTicketCount}
        </span>
      ),
      size: 100,
      enableSorting: false,
    },
    {
      accessorFn: (row) => row.status,
      id: "status",
      header: ({ column }) => (
        <DataGridColumnHeader title={t("asset.colStatus")} column={column} />
      ),
      cell: ({ row }) => <AssetStatusBadge value={row.original.status} t={t} />,
      size: 110,
      enableSorting: true,
    },
    {
      id: "actions",
      header: () => null,
      cell: ({ row }) => (
        <LedgerActionsCell row={row} canManage={canManage} onAction={onAction} t={t} />
      ),
      size: 50,
      enableSorting: false,
      enableResizing: false,
      meta: {
        headerClassName: "pr-(--frame-panel-px)",
        cellClassName: "pr-(--frame-panel-px)",
      },
    },
  ]
}
