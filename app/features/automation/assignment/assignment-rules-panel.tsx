// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 分派规则：旧页 src/features/automation/components/assignment-tab.tsx 的移植。
 *
 * 能力逐项对齐：列表（名称、描述、优先级、策略徽章、目标处理组、条件摘要、默认
 * 徽章、启停 Switch）、新建、编辑、删除、条件构建器、三个开关。
 *
 * 外壳是 ReUI block settings-14 的网格（features/settings/components/settings-grid.tsx），
 * 列的单元格写法取自 block 的 columns.tsx：勾选列、名称 + 副行 + 图标列、行 Switch
 * 列、编辑图标列。旧页的卡片列表与「更多」下拉不是模板模块，不保留；删除改成
 * DeleteConfirm 二次确认。
 */

import { useMemo, useState } from "react"
import { type ColumnDef } from "@tanstack/react-table"
import { toast } from "sonner"
import { PencilIcon, PlusIcon, Trash2Icon, UserRoundPenIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
import {
  DataGridTableRowSelect,
  DataGridTableRowSelectAll,
} from "@/components/reui/data-grid/data-grid-table"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { TileIcon } from "@/features/shared/tile-icon"
import { DeleteConfirm } from "@/features/settings/components/settings-dialogs"
import { SettingsGrid } from "@/features/settings/components/settings-grid"

import {
  useAssignmentRules,
  useDeleteAssignmentRule,
  useSaveAssignmentRule,
  type AssignmentCondition,
  type AssignmentRule,
  type AssignmentRulesResult,
  type ConditionField,
  type ConditionOperator,
} from "./api"
import { AssignmentRuleSheet } from "./assignment-rule-sheet"
import { FIELD_LABEL_KEY, OPERATOR_LABEL_KEY, STRATEGY_BADGE, STRATEGY_LABEL_KEY } from "./labels"

/** 摘要最多两条，多出来的折成 +N */
const SUMMARY_LIMIT = 2

export function AssignmentRulesPanel({
  canManage,
  initialData,
}: {
  canManage: boolean
  initialData?: AssignmentRulesResult
}) {
  const { t } = useLanguage()
  const { data, isLoading, error } = useAssignmentRules(initialData)
  const save = useSaveAssignmentRule()
  const remove = useDeleteAssignmentRule()

  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<AssignmentRule | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<AssignmentRule | null>(null)

  const blocked = !canManage
    ? t("assignment.managerOnly")
    : (data?.forbidden ??
      (error ? (error instanceof Error ? error.message : t("assignment.fetchError")) : null))

  const items = data?.items ?? []

  const columns = useMemo<ColumnDef<DataGridFeatures, AssignmentRule>[]>(() => {
    // 字段与运算符是自由字符串，字典里没有的原样显示
    const describe = (c: AssignmentCondition) =>
      `${t(FIELD_LABEL_KEY[c.field as ConditionField] ?? c.field, c.field)} ${t(
        OPERATOR_LABEL_KEY[c.operator as ConditionOperator] ?? c.operator,
        c.operator
      )} ${Array.isArray(c.value) ? c.value.join(", ") : c.value}`

    return [
      {
        id: "select",
        header: () => <DataGridTableRowSelectAll />,
        cell: ({ row }) => <DataGridTableRowSelect row={row} />,
        enableSorting: false,
        enableResizing: false,
        enableHiding: false,
        size: 40,
        meta: {
          headerClassName: "ps-(--frame-panel-header-px)",
          cellClassName: "ps-(--frame-panel-px)",
          skeleton: <Skeleton className="size-4 rounded-full" />,
        },
      },
      {
        accessorKey: "name",
        id: "name",
        header: ({ column }) => <DataGridColumnHeader title={t("assignment.name")} column={column} />,
        cell: ({ row }) => (
          <div className="flex min-w-0 items-center gap-3">
            <TileIcon>
              <UserRoundPenIcon className="size-4" aria-hidden="true" />
            </TileIcon>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-sm font-medium text-foreground">{row.original.name}</span>
              {row.original.description ? (
                <span className="truncate text-xs text-muted-foreground" title={row.original.description}>
                  {row.original.description}
                </span>
              ) : null}
            </div>
          </div>
        ),
        enableSorting: true,
        size: 260,
        minSize: 200,
        meta: {
          headerTitle: t("assignment.name"),
          skeleton: (
            <div className="flex min-w-0 items-center gap-3">
              <Skeleton className="size-7 shrink-0 rounded" />
              <div className="flex min-w-0 flex-col gap-0.5">
                <Skeleton className="h-3.5 w-28" />
                <Skeleton className="h-3 w-40" />
              </div>
            </div>
          ),
        },
      },
      {
        accessorKey: "priority",
        id: "priority",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("assignment.priority")} column={column} />
        ),
        cell: ({ row }) => <span className="text-sm tabular-nums">{row.original.priority}</span>,
        enableSorting: true,
        size: 90,
        meta: {
          headerTitle: t("assignment.priority"),
          skeleton: <Skeleton className="h-4 w-8" />,
        },
      },
      {
        accessorKey: "strategy",
        id: "strategy",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("assignment.strategy")} column={column} />
        ),
        cell: ({ row }) => (
          <Badge variant={STRATEGY_BADGE[row.original.strategy]}>
            {t(STRATEGY_LABEL_KEY[row.original.strategy])}
          </Badge>
        ),
        enableSorting: true,
        size: 120,
        meta: {
          headerTitle: t("assignment.strategy"),
          skeleton: <Skeleton className="h-6 w-16 rounded-full" />,
        },
      },
      {
        accessorKey: "targetGroup",
        id: "targetGroup",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("assignment.targetGroup")} column={column} />
        ),
        cell: ({ row }) => <span className="truncate text-sm">{row.original.targetGroup}</span>,
        enableSorting: true,
        size: 140,
        meta: {
          headerTitle: t("assignment.targetGroup"),
          skeleton: <Skeleton className="h-4 w-20" />,
        },
      },
      {
        id: "conditions",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("assignment.conditions")} column={column} />
        ),
        cell: ({ row }) => {
          const conditions = row.original.conditions ?? []
          if (conditions.length === 0) {
            return <span className="text-sm text-muted-foreground">-</span>
          }
          const shown = conditions.slice(0, SUMMARY_LIMIT).map(describe)
          const rest = conditions.length - SUMMARY_LIMIT
          return (
            <span
              className="truncate text-sm text-muted-foreground"
              title={conditions.map(describe).join(" · ")}
            >
              {shown.join(" · ")}
              {rest > 0 ? ` +${rest}` : ""}
            </span>
          )
        },
        enableSorting: false,
        size: 240,
        meta: {
          headerTitle: t("assignment.conditions"),
          skeleton: <Skeleton className="h-4 w-40" />,
        },
      },
      {
        accessorKey: "isDefault",
        id: "isDefault",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("assignment.isDefaultBadge")} column={column} />
        ),
        cell: ({ row }) =>
          row.original.isDefault ? (
            <Badge variant="outline">{t("assignment.isDefaultBadge")}</Badge>
          ) : null,
        enableSorting: true,
        size: 80,
        meta: {
          headerTitle: t("assignment.isDefaultBadge"),
          skeleton: <Skeleton className="h-5 w-10 rounded-full" />,
        },
      },
      {
        accessorKey: "isActive",
        id: "isActive",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("assignment.active")} column={column} />
        ),
        cell: ({ row }) => {
          const item = row.original
          return (
            <Switch
              checked={item.isActive}
              disabled={save.isPending}
              aria-label={`${item.isActive ? t("common.disable") : t("common.enable")} ${item.name}`}
              onCheckedChange={(checked) =>
                save.mutate(
                  { id: item.id, isActive: checked === true },
                  {
                    onSuccess: () => toast.success(t("common.updated")),
                    onError: (e) =>
                      toast.error(e instanceof Error ? e.message : t("common.saveFailed")),
                  }
                )
              }
            />
          )
        },
        enableSorting: true,
        size: 90,
        meta: {
          headerTitle: t("assignment.active"),
          skeleton: <Skeleton className="h-5 w-9 rounded-full" />,
        },
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) => (
          <div className="flex justify-end gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("common.edit")}
              onClick={() => {
                setEditing(row.original)
                setEditorOpen(true)
              }}
            >
              <PencilIcon aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("common.delete")}
              onClick={() => setDeleteTarget(row.original)}
            >
              <Trash2Icon aria-hidden="true" />
            </Button>
          </div>
        ),
        enableSorting: false,
        enableHiding: false,
        enableResizing: false,
        size: 90,
        meta: {
          headerClassName: "pe-(--frame-panel-header-px)",
          cellClassName: "pe-(--frame-panel-px)",
          skeleton: <Skeleton className="ms-auto size-7 rounded" />,
        },
      },
    ]
  }, [t, save])

  return (
    <>
      <SettingsGrid
        title={t("assignment.title")}
        action={
          canManage && !blocked ? (
            <Button
              type="button"
              size="default"
              onClick={() => {
                setEditing(null)
                setEditorOpen(true)
              }}
            >
              <PlusIcon aria-hidden="true" />
              {t("assignment.create")}
            </Button>
          ) : null
        }
        columns={columns}
        rows={items}
        isLoading={isLoading}
        blocked={
          blocked ? (
            <span className="inline-flex flex-col items-center gap-2">
              <UserRoundPenIcon className="size-8 opacity-40" aria-hidden="true" />
              {blocked}
            </span>
          ) : undefined
        }
        emptyMessage={t("assignment.empty")}
        initialSorting={[{ id: "priority", desc: true }]}
        getRowId={(row) => row.id}
      />

      <AssignmentRuleSheet
        open={editorOpen}
        onOpenChange={(next) => {
          setEditorOpen(next)
          if (!next) setEditing(null)
        }}
        source={editing}
      />

      <DeleteConfirm
        name={deleteTarget?.name ?? null}
        pending={remove.isPending}
        onOpenChange={(next) => {
          if (!next) setDeleteTarget(null)
        }}
        onConfirm={() => {
          if (!deleteTarget) return
          remove.mutate(deleteTarget.id, {
            onSuccess: () => {
              toast.success(t("common.deleted"))
              setDeleteTarget(null)
            },
            onError: (e) => toast.error(e instanceof Error ? e.message : t("common.deleteFailed")),
          })
        }}
      />
    </>
  )
}
