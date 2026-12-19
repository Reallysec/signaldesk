// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `solution-users-1`.
 * Source: https://reui.io/r/base-nova/solution-users-1.json (components/columns.tsx)
 * Preview: https://reui.io/preview/base/solution-users-1
 *
 * Relocated from staging into this feature folder.
 * `"use client"` stripped: components.json sets `rsc: false`.
 *
 * 数据换成 GET /api/users 之后列的变化（字段对应表见 data.tsx 头部）：
 *   Title  -> 用户名；Access 与 Seat 两列删掉，后端没有对应字段；
 *   Teams  -> 分组；Open Tickets -> 在手 / 上限；Auth -> 密码登录 + 是否开 TOTP；
 *   Last Active -> 最后登录。
 * 每列的骨架、宽度、`meta.headerTitle` 都是模板的，只换了取值。
 * 列头文案从 `t` 取，跟工单表一样把 t 传进工厂函数。
 */

import { memo, useState } from "react"
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard"
import { Badge } from "@/components/reui/badge"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
import {
  DataGridTableRowSelect,
  DataGridTableRowSelectAll,
} from "@/components/reui/data-grid/data-grid-table"
import { type ColumnDef, type Row } from "@tanstack/react-table"
import { toast } from "sonner"

import { cn } from "@/lib/utils"
import { useLanguage } from "@/context/language-provider"
import { DateTimeText } from "@/features/shared/date-time"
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
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { AvatarImage } from "@/features/shared/avatar-image"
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
import type { TeamUser, UserRole, UserStatus } from "../api"
import {
  groupBadgeClass,
  initials,
  ROLE_LABEL_KEY,
  ROLE_ORDER,
  STATUS_LABEL_KEY,
} from "./data"
import {
  LockIcon,
  TriangleAlertIcon,
  KeyRoundIcon,
  MoreHorizontalIcon,
  CopyIcon,
  EyeIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react"

type Translate = (keyOrZh: string, ...args: string[]) => string

// ── Group tags ──

export const TeamTags = memo(function TeamTags({
  teams,
}: {
  teams: string[]
}) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      {teams.map((team) => (
        <Badge
          key={team}
          variant="secondary"
          className={cn(groupBadgeClass(team))}
        >
          {team}
        </Badge>
      ))}
    </div>
  )
})

// ── Status badge ──

const statusConfig: Record<UserStatus, { dot: string }> = {
  ACTIVE: { dot: "bg-emerald-500" },
  INACTIVE: { dot: "bg-muted-foreground" },
  ON_LEAVE: { dot: "bg-amber-500" },
  SUSPENDED: { dot: "bg-red-500" },
}

export function StatusBadge({ status }: { status: UserStatus }) {
  const { t } = useLanguage()
  return (
    <Badge variant="outline">
      <span
        className={cn(
          "size-1.5 shrink-0 rounded-full!",
          statusConfig[status].dot
        )}
      />
      {t(STATUS_LABEL_KEY[status], status)}
    </Badge>
  )
}

// ── Role badge ──

const roleConfig: Record<
  UserRole,
  { variant: React.ComponentProps<typeof Badge>["variant"] }
> = {
  // 模板：Owner 主色、Admin 信息色、其余描边。这里管理员两级对应前两档
  OPS_ADMIN: { variant: "primary-outline" },
  SOC_MANAGER: { variant: "info-outline" },
  L3_EXPERT: { variant: "warning-outline" },
  L2_ANALYST: { variant: "outline" },
  L1_ANALYST: { variant: "outline" },
  CUSTOMER_USER: { variant: "outline" },
}

export function RoleBadge({ role }: { role: UserRole }) {
  const { t } = useLanguage()
  return (
    <Badge variant={roleConfig[role]?.variant ?? "outline"}>
      {t(ROLE_LABEL_KEY[role] ?? role, role)}
    </Badge>
  )
}

// ── Queue cell (在手量 / 上限) ──

const QueueCell = memo(function QueueCell({
  row,
}: {
  row: Row<DataGridFeatures, TeamUser>
}) {
  const { t } = useLanguage()
  const { currentWip, maxWip } = row.original

  if (currentWip === 0) {
    return (
      <span className="text-sm text-muted-foreground">
        {t("team.noTickets")}
      </span>
    )
  }

  const full = maxWip > 0 && currentWip >= maxWip
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <span className="text-sm font-semibold text-foreground tabular-nums">
        {currentWip}
      </span>
      <span className="truncate text-xs text-muted-foreground tabular-nums">
        {maxWip > 0
          ? full
            ? t("workload.stateFull")
            : `/ ${maxWip}`
          : t("workload.unlimited")}
      </span>
    </div>
  )
})

// ── Member cell ──

const MemberCell = memo(function MemberCell({
  row,
  onView,
}: {
  row: Row<DataGridFeatures, TeamUser>
  onView: (member: TeamUser) => void
}) {
  const o = row.original

  return (
    <div className="flex items-center gap-2">
      <Avatar className="size-8 shrink-0">
        <AvatarImage src={o.avatar ?? ""} alt="" />
        <AvatarFallback>{initials(o.name)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0">
        {/* 姓名直接打开详情抽屉，不用去行菜单找「查看详情」（用户 2026-09-13） */}
        <button
          type="button"
          onClick={() => onView(o)}
          className="line-clamp-1 cursor-pointer text-left font-medium text-foreground hover:underline"
        >
          {o.name}
        </button>
        <div
          className="line-clamp-1 text-xs text-muted-foreground"
          title={o.email}
        >
          {o.email}
        </div>
      </div>
    </div>
  )
})

// ── Auth cell (密码登录 / TOTP) ──

function AuthCell({ row }: { row: Row<DataGridFeatures, TeamUser> }) {
  const { t } = useLanguage()
  const { totpEnabled } = row.original

  return (
    <div className="flex flex-wrap items-center gap-1">
      <Badge variant="warning-outline">
        <LockIcon aria-hidden="true" />
        {t("team.authPassword")}
      </Badge>
      <Badge variant={totpEnabled ? "success-outline" : "destructive-outline"}>
        {totpEnabled ? (
          <KeyRoundIcon aria-hidden="true" />
        ) : (
          <TriangleAlertIcon aria-hidden="true" />
        )}
        {totpEnabled ? t("team.totpOn", "TOTP") : t("team.totpOff")}
      </Badge>
    </div>
  )
}

// ── Actions cell ──

export function ActionsCell({
  row,
  onEdit,
  onView,
  onRemove,
  canManage,
}: {
  row: Row<DataGridFeatures, TeamUser>
  onEdit: (member: TeamUser) => void
  onView: (member: TeamUser) => void
  onRemove: (member: TeamUser) => void
  canManage: boolean
}) {
  const { t } = useLanguage()
  const { copyToClipboard } = useCopyToClipboard()
  const [removeOpen, setRemoveOpen] = useState(false)
  const member = row.original

  const handleRemoveConfirm = () => {
    setRemoveOpen(false)
    onRemove(member)
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              size="icon"
              variant="ghost"
              className="size-7"
              aria-label={t("users.openMenu")}
            />
          }
        >
          <MoreHorizontalIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="bottom" align="end" className="w-44">
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => onView(member)}>
              <EyeIcon className="size-4" aria-hidden="true" />
              {t("team.viewDetails")}
            </DropdownMenuItem>
            {/* 增删改是管理员的事（后端 requireRoles），低权账号连入口都不给，
                免得点进去撞 403 */}
            {canManage ? (
              <DropdownMenuItem onClick={() => onEdit(member)}>
                <PencilIcon className="size-4" aria-hidden="true" />
                {t("common.edit")}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              onClick={() => {
                copyToClipboard(member.email)
                toast.success(t("team.emailCopied"), {
                  description: member.email,
                })
              }}
            >
              <CopyIcon className="size-4" aria-hidden="true" />
              {t("team.copyEmail")}
            </DropdownMenuItem>
            {canManage ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => setRemoveOpen(true)}
                >
                  <Trash2Icon className="size-4" aria-hidden="true" />
                  {t("common.delete")}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={removeOpen} onOpenChange={setRemoveOpen}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("users.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("users.deleteConfirm", member.name)}{" "}
              {t("team.deleteHint")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={handleRemoveConfirm}
            >
              {t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

// ── Column definitions ──

interface ColumnHandlers {
  t: Translate
  canManage: boolean
  onEdit: (member: TeamUser) => void
  onView: (member: TeamUser) => void
  onRemove: (member: TeamUser) => void
}

export function createMemberColumns({
  t,
  canManage,
  onEdit,
  onView,
  onRemove,
}: ColumnHandlers): ColumnDef<DataGridFeatures, TeamUser>[] {
  return [
    {
      id: "select",
      header: () => <DataGridTableRowSelectAll />,
      cell: ({ row }) => <DataGridTableRowSelect row={row} />,
      enableSorting: false,
      size: 40,
      enableResizing: false,
      enableHiding: false,
      meta: {
        // template standard: first column edge padding, the same pair the
        // Contacts grid carries.
        headerClassName: "ps-(--frame-panel-header-px)",
        cellClassName: "ps-(--frame-panel-px)",
        skeleton: <Skeleton className="size-4 rounded-full" />,
      },
    },
    {
      accessorKey: "name",
      id: "name",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("users.colName")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => <MemberCell row={row} onView={onView} />,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      size: 244,
      minSize: 220,
      meta: {
        headerTitle: t("users.colName"),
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
      accessorKey: "username",
      id: "username",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("users.colUsername")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => (
        <div
          className="truncate font-mono text-sm text-foreground"
          title={row.original.username}
        >
          {row.original.username}
        </div>
      ),
      size: 150,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      meta: {
        headerTitle: t("users.colUsername"),
        skeleton: <Skeleton className="h-4 w-28" />,
      },
    },
    {
      accessorKey: "role",
      id: "role",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("users.colRole")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => <RoleBadge role={row.original.role} />,
      // 按权限高低排，不按枚举字符串排：排序的意义是「谁权限最大」
      sortFn: (
        a: Row<DataGridFeatures, TeamUser>,
        b: Row<DataGridFeatures, TeamUser>
      ) =>
        ROLE_ORDER.indexOf(a.original.role) -
        ROLE_ORDER.indexOf(b.original.role),
      size: 140,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      meta: {
        headerTitle: t("users.colRole"),
        skeleton: <Skeleton className="h-6 w-16 rounded-full" />,
      },
    },
    {
      accessorKey: "assignmentGroups",
      id: "teams",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("users.tabGroups")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => <TeamTags teams={row.original.assignmentGroups} />,
      size: 220,
      enableSorting: false,
      enableHiding: true,
      enableResizing: true,
      meta: {
        headerTitle: t("users.tabGroups"),
        skeleton: (
          <div className="flex flex-wrap items-center gap-1">
            <Skeleton className="h-5 w-20 rounded-full" />
            <Skeleton className="h-5 w-16 rounded-full" />
          </div>
        ),
      },
    },
    {
      accessorKey: "status",
      id: "status",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("users.colStatus")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => <StatusBadge status={row.original.status} />,
      size: 120,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      meta: {
        headerTitle: t("users.colStatus"),
        skeleton: <Skeleton className="h-6 w-24 rounded-full" />,
      },
    },
    {
      accessorKey: "currentWip",
      id: "openTickets",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("workload.colWip")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => <QueueCell row={row} />,
      size: 120,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      meta: {
        headerTitle: t("workload.colWip"),
        skeleton: (
          <div className="flex min-w-0 flex-col gap-0.5">
            <Skeleton className="h-4 w-8" />
            <Skeleton className="h-3 w-16" />
          </div>
        ),
      },
    },
    {
      accessorKey: "totpEnabled",
      id: "auth",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("team.colAuth")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => <AuthCell row={row} />,
      size: 200,
      enableSorting: false,
      enableHiding: true,
      enableResizing: true,
      meta: {
        headerTitle: t("team.colAuth"),
        skeleton: (
          <div className="flex items-center gap-1">
            <Skeleton className="h-5 w-20 rounded-full" />
            <Skeleton className="h-5 w-24 rounded-full" />
          </div>
        ),
      },
    },
    {
      accessorKey: "lastLoginAt",
      id: "lastActive",
      header: ({ column }) => (
        <DataGridColumnHeader
          title={t("users.colLastLogin")}
          visibility={true}
          column={column}
        />
      ),
      cell: ({ row }) => (
        <DateTimeText
          value={row.original.lastLoginAt}
          className="text-sm text-muted-foreground"
        />
      ),
      size: 170,
      enableSorting: true,
      enableHiding: true,
      enableResizing: true,
      meta: {
        headerTitle: t("users.colLastLogin"),
        skeleton: <Skeleton className="h-4 w-28" />,
      },
    },
    {
      id: "actions",
      header: "",
      // template standard: the actions column wraps its content in a
      // `flex justify-end` div so the trigger sits on the grid's trailing
      // edge. Never `text-right` (physical, breaks RTL).
      cell: ({ row }) => (
        <div className="flex justify-end">
          <ActionsCell
            row={row}
            onEdit={onEdit}
            onView={onView}
            onRemove={onRemove}
            canManage={canManage}
          />
        </div>
      ),
      size: 60,
      enableSorting: false,
      enableHiding: false,
      enableResizing: false,
      meta: {
        headerClassName: "pe-(--frame-panel-header-px)",
        cellClassName: "pe-(--frame-panel-px)",
        skeleton: <Skeleton className="ms-auto size-7 rounded-full" />,
      },
    },
  ]
}
