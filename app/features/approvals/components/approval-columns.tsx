// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Ported from app/features/exceptions/components/exception-columns.tsx
// (ReUI dashboard-1, file `components/exception-columns.tsx`).
// Edits:
//   1. Rows are `Approval` from GET /api/approvals; every cell reads a real
//      field. Column set: select, title (+ type badge subline), resource,
//      requester (+ time subline), step progress, status, row menu.
//   2. The row menu keeps View details and Copy (the approval id); Edit and
//      Escalate are gone because the backend has no update endpoint and an
//      approval is decided from its detail sheet, not the row.
//   3. Copy is read by the caller's `t`: column definitions are not components
//      and cannot reach the language context, same as ticket-columns.tsx.
//   Layout, class strings, sizes and the pinned `actions` column are the
//   block's own.
import {
  CopyIcon,
  EyeIcon,
  MoreHorizontalIcon,
} from "lucide-react"
import { memo } from "react"
import { Badge } from "@/components/reui/badge"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
import {
  DataGridTableRowSelect,
  DataGridTableRowSelectAll,
} from "@/components/reui/data-grid/data-grid-table"
import { type ColumnDef, type Row } from "@tanstack/react-table"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { DateTimeText } from "@/features/shared/date-time"
import { ROLE_LABEL_KEY } from "@/features/team/components/data"
import type { UserRole } from "@/features/team/api"

import type { Approval, ApprovalStatus } from "../api"
import {
  STATUS_BADGE_VARIANT,
  STATUS_DOT_CLASS,
  STATUS_LABEL_KEY,
  TYPE_LABEL_KEY,
} from "./data"

/** language-provider 的 t，列定义不是组件，拿不到 context，只能由调用方传进来 */
type Translate = (keyOrZh: string, ...args: string[]) => string

function DotSeparator() {
  return (
    <span
      aria-hidden="true"
      className="size-1 shrink-0 rounded-full bg-muted-foreground/40"
    />
  )
}

export const StatusBadge = memo(function StatusBadge({
  status,
  t,
}: {
  status: ApprovalStatus
  t: Translate
}) {
  return (
    <Badge variant={STATUS_BADGE_VARIANT[status]} className="gap-1.5">
      <span
        aria-hidden="true"
        className={cn("size-1.5 rounded-full", STATUS_DOT_CLASS[status])}
      />
      {t(STATUS_LABEL_KEY[status])}
    </Badge>
  )
})

/** 当前步的审批人：指定到人显示名字，按角色显示角色名 */
export function approverLabel(
  step: { approverName: string | null; approverRole: string | null } | undefined,
  t: Translate
): string {
  if (!step) return "-"
  if (step.approverName) return step.approverName
  if (step.approverRole) {
    return t(ROLE_LABEL_KEY[step.approverRole as UserRole] ?? step.approverRole, step.approverRole)
  }
  return "-"
}

const TitleCell = memo(function TitleCell({
  row,
  onAction,
  t,
}: {
  row: Row<DataGridFeatures, Approval>
  onAction: (action: ApprovalAction, approval: Approval) => void
  t: Translate
}) {
  const approval = row.original

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <button
        type="button"
        onClick={() => onAction("open", approval)}
        className="truncate text-start text-sm font-medium text-primary underline-offset-2 transition-colors hover:underline"
        aria-label={approval.title}
      >
        {approval.title}
      </button>
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <Badge variant="outline" size="sm">
          {t(TYPE_LABEL_KEY[approval.type])}
        </Badge>
      </div>
    </div>
  )
})

const ResourceCell = memo(function ResourceCell({
  row,
}: {
  row: Row<DataGridFeatures, Approval>
}) {
  const approval = row.original
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-sm">
      <span className="shrink-0 text-muted-foreground">{approval.resourceType}</span>
      <DotSeparator />
      <span className="truncate font-mono text-xs text-foreground" title={approval.resourceId}>
        {approval.resourceId}
      </span>
    </div>
  )
})

const RequesterCell = memo(function RequesterCell({
  row,
  t,
}: {
  row: Row<DataGridFeatures, Approval>
  t: Translate
}) {
  const approval = row.original
  return (
    <div className="min-w-0">
      <div className="line-clamp-1 font-medium text-foreground">
        {t("approval.requestedBy", approval.requestedByName)}
      </div>
      <div className="line-clamp-1 text-xs text-muted-foreground">
        <DateTimeText value={approval.createdAt} />
      </div>
    </div>
  )
})

const StepCell = memo(function StepCell({
  row,
  t,
}: {
  row: Row<DataGridFeatures, Approval>
  t: Translate
}) {
  const approval = row.original
  const current = approval.steps.find((s) => s.stepIndex === approval.currentStep)
  const pending = approval.status === "PENDING"
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="truncate text-sm text-foreground tabular-nums">
        {t("approval.stepProgress", String(approval.currentStep), String(approval.steps.length))}
      </span>
      {pending ? (
        <span className="truncate text-xs text-muted-foreground">
          {t("approval.awaitingApprover", approverLabel(current, t))}
        </span>
      ) : null}
    </div>
  )
})

function StateCell({
  row,
  t,
}: {
  row: Row<DataGridFeatures, Approval>
  t: Translate
}) {
  const approval = row.original
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <StatusBadge status={approval.status} t={t} />
      {approval.decidedAt ? (
        <span className="max-w-full truncate text-xs text-muted-foreground">
          <DateTimeText value={approval.decidedAt} />
        </span>
      ) : null}
    </div>
  )
}

export type ApprovalAction = "open" | "copy"

function ActionsCell({
  row,
  onAction,
  t,
}: {
  row: Row<DataGridFeatures, Approval>
  onAction: (action: ApprovalAction, approval: Approval) => void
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
            aria-label={`${t("common.actions")}: ${row.original.title}`}
          />
        }
      >
        <MoreHorizontalIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="end" className="w-44">
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={() => onAction("open", row.original)}>
            <EyeIcon className="size-4" aria-hidden="true" />
            {t("common.viewDetails")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onAction("copy", row.original)}>
            <CopyIcon className="size-4" aria-hidden="true" />
            {t("approval.copyResourceId")}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function createApprovalColumns({
  onAction,
  t,
}: {
  onAction: (action: ApprovalAction, approval: Approval) => void
  t: Translate
}): ColumnDef<DataGridFeatures, Approval>[] {
  return [
    {
      accessorKey: "id",
      id: "id",
      header: () => <DataGridTableRowSelectAll />,
      cell: ({ row }) => <DataGridTableRowSelect row={row} />,
      enableSorting: false,
      size: 35,
      enableResizing: false,
      enableHiding: false,
      meta: {
        headerClassName: "ps-4!",
        cellClassName: "ps-4!",
      },
    },
    {
      accessorKey: "title",
      id: "title",
      header: ({ column }) => (
        <DataGridColumnHeader column={column} visibility={true} />
      ),
      cell: ({ row }) => <TitleCell row={row} onAction={onAction} t={t} />,
      size: 260,
      minSize: 160,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      meta: {
        headerTitle: t("approval.fieldTitle"),
      },
    },
    {
      accessorKey: "resourceId",
      id: "resourceId",
      header: ({ column }) => (
        <DataGridColumnHeader column={column} visibility={true} />
      ),
      cell: ({ row }) => <ResourceCell row={row} />,
      size: 190,
      minSize: 120,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      meta: {
        headerTitle: t("approval.colResource"),
      },
    },
    {
      accessorKey: "createdAt",
      id: "createdAt",
      header: ({ column }) => (
        <DataGridColumnHeader column={column} visibility={true} />
      ),
      cell: ({ row }) => <RequesterCell row={row} t={t} />,
      size: 200,
      minSize: 150,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      meta: {
        headerTitle: t("approval.colRequester"),
      },
    },
    {
      accessorKey: "currentStep",
      id: "currentStep",
      header: ({ column }) => (
        <DataGridColumnHeader column={column} visibility={true} />
      ),
      cell: ({ row }) => <StepCell row={row} t={t} />,
      size: 190,
      minSize: 130,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      meta: {
        headerTitle: t("approval.colStep"),
      },
    },
    {
      accessorKey: "status",
      id: "status",
      header: ({ column }) => (
        <DataGridColumnHeader column={column} visibility={true} />
      ),
      cell: ({ row }) => <StateCell row={row} t={t} />,
      size: 140,
      minSize: 114,
      enableSorting: true,
      enableHiding: true,
      // No drag handle: status is the last content column, and the rule in
      // `approval-grid.tsx` gives it `width: 100%` so it absorbs whatever the
      // fixed columns leave over. A handle would write a px width the CSS
      // overrides on the next frame, a control that visibly does nothing.
      enableResizing: false,
      meta: {
        headerTitle: t("users.filterStatus"),
      },
    },
    {
      id: "actions",
      header: "",
      cell: ({ row }) => (
        <div className="flex justify-center">
          <ActionsCell row={row} onAction={onAction} t={t} />
        </div>
      ),
      size: 40,
      minSize: 40,
      maxSize: 40,
      enableSorting: false,
      enableHiding: false,
      enableResizing: false,
    },
  ]
}
