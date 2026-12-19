// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 我提交的工单。壳是 settings-14 的 SettingsGrid（Frame 卡头 + DataGrid + 分页），
 * 这里只配列：工单号（链到详情页）、标题、状态、优先级、提交时间、最近更新。
 * 徽章配色与工单表格同一张表（TicketStatusBadge / TicketPriorityBadge）。
 */

import { useMemo } from "react"
import { Link } from "@tanstack/react-router"
import { type ColumnDef } from "@tanstack/react-table"

import { useLanguage } from "@/context/language-provider"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
import { Skeleton } from "@/components/ui/skeleton"
import { DateTimeText } from "@/features/shared/date-time"
import { SettingsGrid } from "@/features/settings/components/settings-grid"
import {
  TicketPriorityBadge,
  TicketStatusBadge,
} from "@/features/tickets/components/ticket-columns"

import { type Ticket } from "../api"

export function MyTicketsGrid({
  rows,
  isLoading,
}: {
  rows: Ticket[]
  isLoading: boolean
}) {
  const { t } = useLanguage()

  const columns = useMemo<ColumnDef<DataGridFeatures, Ticket>[]>(
    () => [
      {
        accessorKey: "ticketNumber",
        id: "ticketNumber",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("tickets.colNumber")} column={column} />
        ),
        cell: ({ row }) => (
          <Link
            to="/tickets/$ticketId"
            params={{ ticketId: row.original.id }}
            className="font-mono text-xs text-primary hover:underline"
          >
            {row.original.ticketNumber}
          </Link>
        ),
        enableSorting: true,
        size: 140,
        meta: {
          headerTitle: t("tickets.colNumber"),
          skeleton: <Skeleton className="h-4 w-24" />,
        },
      },
      {
        accessorKey: "title",
        id: "title",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("tickets.colTitle")} column={column} />
        ),
        cell: ({ row }) => (
          <span className="block truncate text-sm font-medium text-foreground" title={row.original.title}>
            {row.original.title}
          </span>
        ),
        enableSorting: true,
        size: 300,
        minSize: 200,
        meta: {
          headerTitle: t("tickets.colTitle"),
          skeleton: <Skeleton className="h-4 w-48" />,
        },
      },
      {
        accessorKey: "status",
        id: "status",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("tickets.colStatus")} column={column} />
        ),
        cell: ({ row }) => <TicketStatusBadge status={row.original.status} t={t} />,
        enableSorting: true,
        size: 120,
        meta: {
          headerTitle: t("tickets.colStatus"),
          skeleton: <Skeleton className="h-5 w-16 rounded-full" />,
        },
      },
      {
        accessorKey: "priority",
        id: "priority",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("tickets.colPriority")} column={column} />
        ),
        cell: ({ row }) => (
          <TicketPriorityBadge priority={row.original.priority} t={t} />
        ),
        enableSorting: true,
        size: 110,
        meta: {
          headerTitle: t("tickets.colPriority"),
          skeleton: <Skeleton className="h-5 w-14 rounded-full" />,
        },
      },
      {
        accessorKey: "createdAt",
        id: "createdAt",
        header: ({ column }) => (
          <DataGridColumnHeader
            title={t("portal.colSubmittedAt")}
            column={column}
          />
        ),
        cell: ({ row }) => (
          <DateTimeText value={row.original.createdAt} className="text-sm tabular-nums" />
        ),
        enableSorting: true,
        size: 170,
        meta: {
          headerTitle: t("portal.colSubmittedAt"),
          skeleton: <Skeleton className="h-4 w-28" />,
        },
      },
      {
        accessorKey: "updatedAt",
        id: "updatedAt",
        header: ({ column }) => (
          <DataGridColumnHeader
            title={t("portal.colUpdatedAt")}
            column={column}
          />
        ),
        cell: ({ row }) => (
          <DateTimeText value={row.original.updatedAt} className="text-sm tabular-nums" />
        ),
        enableSorting: true,
        size: 170,
        meta: {
          headerTitle: t("portal.colUpdatedAt"),
          skeleton: <Skeleton className="h-4 w-28" />,
        },
      },
    ],
    [t]
  )

  return (
    <SettingsGrid
      title={t("portal.myTickets")}
      columns={columns}
      rows={rows}
      isLoading={isLoading}
      emptyMessage={t("portal.ticketsEmpty")}
      initialSorting={[{ id: "createdAt", desc: true }]}
      getRowId={(row) => row.id}
    />
  )
}
