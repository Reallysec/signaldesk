// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// This file keeps "use no memo": its own cell/header templates read state
// through builder calls on a stable row/column, which React Compiler cannot
// see. The primitive wraps its own such reads in TanStack's Subscribe; a
// consumer template has to opt out or subscribe itself.
"use no memo"

/**
 * Ported from ReUI block `solution-agents-8`.
 * Source: https://reui.io/r/base-nova/solution-agents-8.json (components/case-columns.tsx)
 * Preview: https://reui.io/preview/base/solution-agents-8
 *
 * Every className and every `size`/`meta` value the block's. Changes:
 *
 * Mechanical
 *   1. `IconPlaceholder` resolved to its `lucide` prop.
 *   2. First and last columns carry the edge padding every grid in this
 *      template uses (`ps-4!` / `pe-4!`).
 *
 * 数据（本轮改动，字段对应表见 ./data.tsx）
 *   3. 列减到七个：Agent / Team / Status / Handled / SLA / Breached / 平均解决。
 *      模板的 baseline / current / delta / lead / priority / lastCoached 后端
 *      没有对应字段，去掉不编；展开的教练备注同理去掉，行不再可展开。
 *   4. Agent 单元格照团队页 PersonCell：头像 + 名，副行是角色。
 */

import { memo } from "react"
import { Badge } from "@/components/reui/badge"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
import { type ColumnDef } from "@tanstack/react-table"

import { cn } from "@/lib/utils"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Skeleton } from "@/components/ui/skeleton"
import { useLanguage } from "@/context/language-provider"
import { AvatarImage } from "@/features/shared/avatar-image"
import { initials, ROLE_LABEL_KEY } from "@/features/team/components/data"
import type { UserRole } from "@/features/team/api"
import {
  formatAvgMinutes,
  scorecardStatusBadgeVariant,
  SCORECARD_STATUS_LABEL,
  type IAgentScorecard,
  type ScorecardStatus,
} from "./data"

type Translate = (keyOrZh: string, ...args: string[]) => string

export const ScorecardStatusBadge = memo(function ScorecardStatusBadge({
  status,
}: {
  status: ScorecardStatus
}) {
  const { t } = useLanguage()
  return (
    <Badge variant={scorecardStatusBadgeVariant[status]}>
      {t(...SCORECARD_STATUS_LABEL[status])}
    </Badge>
  )
})

const AgentCell = memo(function AgentCell({ row }: { row: IAgentScorecard }) {
  const { t } = useLanguage()
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <Avatar className="size-8 shrink-0">
        <AvatarImage src={row.avatar ?? ""} alt="" />
        <AvatarFallback>{initials(row.name)}</AvatarFallback>
      </Avatar>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-sm font-medium text-foreground">
          {row.name}
        </span>
        <span className="text-xs text-muted-foreground">
          {t(ROLE_LABEL_KEY[row.role as UserRole] ?? row.role, row.role)}
        </span>
      </div>
    </div>
  )
})

const AvgResolutionCell = memo(function AvgResolutionCell({
  minutes,
}: {
  minutes: number
}) {
  const { t } = useLanguage()
  return (
    <span className="text-sm text-foreground tabular-nums">
      {minutes > 0 ? formatAvgMinutes(minutes, t) : "-"}
    </span>
  )
})

export function createScorecardColumns(
  t: Translate
): ColumnDef<DataGridFeatures, IAgentScorecard>[] {
  return [
    {
      accessorKey: "name",
      id: "agent",
      header: ({ column }) => (
        <DataGridColumnHeader column={column} visibility={true} />
      ),
      cell: ({ row }) => <AgentCell row={row.original} />,
      minSize: 260,
      enableSorting: true,
      enableHiding: false,
      enableResizing: true,
      meta: {
        headerTitle: t("workload.colPerson"),
        // No `meta.autoSize`: the trailing fill column is `width: 100%` in
        // `src/styles.css`, so every real column renders at its declared size
        // from the first frame (see ticket-columns.tsx for the measurement).
        headerClassName: "ps-4!",
        cellClassName: "ps-4!",
        skeleton: (
          <div className="flex min-w-0 flex-col gap-0.5">
            <Skeleton className="h-3.5 w-36" />
            <Skeleton className="h-3 w-20" />
          </div>
        ),
      },
    },
    {
      accessorKey: "team",
      id: "team",
      header: ({ column }) => (
        <DataGridColumnHeader column={column} visibility={true} />
      ),
      cell: ({ row }) => (
        <span className="text-sm text-foreground">
          {row.original.team || "-"}
        </span>
      ),
      size: 150,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      meta: {
        headerTitle: t("report.colTeam"),
        skeleton: <Skeleton className="h-4 w-24" />,
      },
    },
    {
      accessorKey: "status",
      id: "status",
      header: ({ column }) => (
        <DataGridColumnHeader column={column} visibility={true} />
      ),
      cell: ({ row }) => <ScorecardStatusBadge status={row.original.status} />,
      size: 118,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      meta: {
        headerTitle: t("users.colStatus"),
        skeleton: <Skeleton className="h-6 w-20 rounded-full" />,
      },
    },
    {
      accessorKey: "handled",
      id: "handled",
      header: ({ column }) => (
        <DataGridColumnHeader column={column} visibility={true} />
      ),
      cell: ({ row }) => (
        <span className="text-sm font-medium text-foreground tabular-nums">
          {row.original.handled}
        </span>
      ),
      // 按英文列头「Tickets handled」+ 排序图标定宽，窄了列头会盖住右邻列
      size: 140,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      meta: {
        headerTitle: t("team.totalHandled"),
        skeleton: <Skeleton className="h-4 w-10" />,
      },
    },
    {
      accessorKey: "slaRate",
      id: "slaRate",
      header: ({ column }) => (
        <DataGridColumnHeader column={column} visibility={true} />
      ),
      cell: ({ row }) => (
        <span className="text-sm font-medium text-foreground tabular-nums">
          {row.original.slaRate === null ? "-" : `${row.original.slaRate}%`}
        </span>
      ),
      size: 140,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      meta: {
        headerTitle: t("workload.colSla"),
        skeleton: <Skeleton className="h-4 w-12" />,
      },
    },
    {
      accessorKey: "breached",
      id: "breaches",
      header: ({ column }) => (
        <DataGridColumnHeader column={column} visibility={true} />
      ),
      cell: ({ row }) => (
        <span
          className={cn(
            "text-sm font-medium tabular-nums",
            row.original.breached > 0
              ? "text-destructive"
              : "text-muted-foreground"
          )}
        >
          {row.original.breached}/{row.original.handled}
        </span>
      ),
      size: 110,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      meta: {
        headerTitle: t("report.colBreached"),
        skeleton: <Skeleton className="h-4 w-14" />,
      },
    },
    {
      accessorKey: "avgResolutionMinutes",
      id: "avgResolution",
      header: ({ column }) => (
        <DataGridColumnHeader column={column} visibility={true} />
      ),
      cell: ({ row }) => (
        <AvgResolutionCell minutes={row.original.avgResolutionMinutes} />
      ),
      size: 140,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      meta: {
        headerTitle: t("report.colAvgResolution"),
        headerClassName: "pe-4!",
        cellClassName: "pe-4!",
        skeleton: <Skeleton className="h-4 w-16" />,
      },
    },
  ]
}
