// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 用户组视图：旧页 src/features/users/components/user-groups-panel.tsx 的移植。
 *
 * 能力逐项对齐：组列表（类型、停用、不参与派工三种徽章，成员数、在手 / 上限、
 * 组长、技能）、新建、编辑（组名不可改）、管理成员、删除。取数走 ../api.ts。
 *
 * 外壳全部是模板现成的模块：列表用人员网格那张 ReUI DataGrid（Frame dense +
 * DataGridScrollArea + DataGridPagination，列头、骨架、密度、边距同 members-grid），
 * 行菜单是同一套 View / Edit / 分隔线 / Delete；新建、编辑与成员抽屉照
 * add-ticket-sheet 的 Sheet 外壳与 Field / useFormErrors 验证，删除用 AlertDialog。
 * 旧页的卡片网格不是模板模块，不保留。
 *
 * 门禁：/api/user-groups 是 SOC_MANAGER / OPS_ADMIN 加企业版两道门。非管理员根本
 * 不打接口（父组件传 canManage=false），管理员遇到版本门禁的 402 也降级成一句
 * 说明，不把整页打崩。
 */

import { useMemo, useState, type FormEvent, type ReactNode } from "react"
import {
  useTable,
  type ColumnDef,
  type PaginationState,
  type Row,
  type SortingState,
} from "@tanstack/react-table"
import { toast } from "sonner"
import {
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  UserCogIcon,
  Users2Icon,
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
import { HelpTip } from "@/features/shared/help-tip"
import {
  Frame,
  FrameFooter,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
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
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"
import { useFormErrors } from "@/features/shared/use-form-errors"

import {
  useDeleteUserGroup,
  useSaveUserGroup,
  useUpdateGroupMembers,
  useUserGroups,
  type GroupType,
  type TeamUser,
  type UserGroup,
  type UserGroupsResult,
} from "../api"
import { TeamTags } from "./columns"

const GROUP_TYPES: GroupType[] = ["ASSIGNMENT", "FUNCTIONAL", "CUSTOM"]
const NO_MANAGER = "__none__"
const GROUP_NAME_PATTERN = /^[a-z0-9][a-z0-9-_]*$/

const SHEET_CLASS =
  "inset-y-4! right-4! left-auto z-50 flex h-[calc(100svh-2rem)]! w-[min(32rem,calc(100vw-2rem))]! max-w-[32rem]! flex-col gap-0 overflow-hidden rounded-xl border-0! bg-popover p-0 outline-none"

/** 同 members-grid：模板出厂的行高 */
const BODY_ROW_CLASS = "[&>td]:h-14"

export function UserGroupsPanel({
  users,
  canManage,
  initialGroups,
  viewToggle,
}: {
  users: TeamUser[]
  canManage: boolean
  /** 路由 loader 预取的结果；非管理员时 loader 不取，这里也不打接口 */
  initialGroups?: UserGroupsResult
  viewToggle?: ReactNode
}) {
  const { t } = useLanguage()
  const { data, isLoading, error } = useUserGroups(canManage, initialGroups)
  const deleteGroup = useDeleteUserGroup()

  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<UserGroup | null>(null)
  const [membersTarget, setMembersTarget] = useState<UserGroup | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<UserGroup | null>(null)
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 10 })
  const [sorting, setSorting] = useState<SortingState>([{ id: "name", desc: false }])

  const userName = (id: string) => users.find((u) => u.id === id)?.name ?? id

  // 三种「看不到」：低权账号、版本门禁 402、其他错误。前两种是说明不是报错。
  const blocked = !canManage
    ? t("team.groupsManagerOnly")
    : (data?.forbidden ?? (error ? (error instanceof Error ? error.message : t("userGroup.fetchError")) : null))

  const groups = data?.groups ?? []

  const columns = useMemo<ColumnDef<DataGridFeatures, UserGroup>[]>(
    () => [
      {
        accessorKey: "name",
        id: "name",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("userGroup.name")} column={column} />
        ),
        cell: ({ row }) => (
          <div className="min-w-0">
            <div className="line-clamp-1 font-mono text-sm font-medium text-foreground">
              {row.original.name}
            </div>
            {row.original.description ? (
              <div className="line-clamp-1 text-xs text-muted-foreground" title={row.original.description}>
                {row.original.description}
              </div>
            ) : null}
          </div>
        ),
        enableSorting: true,
        size: 240,
        minSize: 200,
        meta: {
          headerTitle: t("userGroup.name"),
          headerClassName: "ps-(--frame-panel-header-px)",
          cellClassName: "ps-(--frame-panel-px)",
          skeleton: (
            <div className="flex min-w-0 flex-col gap-0.5">
              <Skeleton className="h-3.5 w-28" />
              <Skeleton className="h-3 w-40" />
            </div>
          ),
        },
      },
      {
        accessorKey: "type",
        id: "type",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("userGroup.typeLabel")} column={column} />
        ),
        cell: ({ row }) => (
          <Badge variant="outline">{t(`userGroup.type.${row.original.type}`)}</Badge>
        ),
        enableSorting: true,
        size: 120,
        meta: {
          headerTitle: t("userGroup.typeLabel"),
          skeleton: <Skeleton className="h-6 w-16 rounded-full" />,
        },
      },
      {
        accessorKey: "isActive",
        id: "status",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("users.colStatus")} column={column} />
        ),
        cell: ({ row }) => (
          <div className="flex flex-wrap items-center gap-1">
            <Badge variant="outline">
              <span
                className={
                  row.original.isActive
                    ? "size-1.5 shrink-0 rounded-full! bg-emerald-500"
                    : "size-1.5 shrink-0 rounded-full! bg-muted-foreground"
                }
              />
              {row.original.isActive ? t("common.enabled") : t("common.disabled")}
            </Badge>
            {row.original.isActive && !row.original.availableForAssignment ? (
              <Badge variant="warning-outline">{t("userGroup.notAssignable")}</Badge>
            ) : null}
          </div>
        ),
        enableSorting: true,
        size: 170,
        meta: {
          headerTitle: t("users.colStatus"),
          skeleton: <Skeleton className="h-6 w-16 rounded-full" />,
        },
      },
      {
        accessorKey: "memberCount",
        id: "memberCount",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("userGroup.colMembers")} column={column} />
        ),
        cell: ({ row }) => (
          <span className="text-sm tabular-nums">{row.original.memberCount}</span>
        ),
        enableSorting: true,
        size: 90,
        meta: {
          headerTitle: t("userGroup.colMembers"),
          skeleton: <Skeleton className="h-4 w-6" />,
        },
      },
      {
        accessorKey: "currentWip",
        id: "currentWip",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("workload.colWip")} column={column} />
        ),
        cell: ({ row }) => (
          <span className="text-sm tabular-nums">
            {row.original.currentWip}
            <span className="text-muted-foreground">
              {" / "}
              {row.original.maxWip > 0 ? row.original.maxWip : t("userGroup.unlimited")}
            </span>
          </span>
        ),
        enableSorting: true,
        size: 120,
        meta: {
          headerTitle: t("workload.colWip"),
          skeleton: <Skeleton className="h-4 w-12" />,
        },
      },
      {
        accessorKey: "managerId",
        id: "manager",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("userGroup.managerLabel")} column={column} />
        ),
        cell: ({ row }) => (
          <span className="line-clamp-1 text-sm">
            {row.original.managerId ? userName(row.original.managerId) : (
              <span className="text-muted-foreground">{t("userGroup.noManager")}</span>
            )}
          </span>
        ),
        enableSorting: false,
        size: 130,
        meta: {
          headerTitle: t("userGroup.managerLabel"),
          skeleton: <Skeleton className="h-4 w-16" />,
        },
      },
      {
        accessorKey: "skills",
        id: "skills",
        header: ({ column }) => (
          <DataGridColumnHeader title={t("userGroup.skills")} column={column} />
        ),
        cell: ({ row }) =>
          row.original.skills.length ? (
            <TeamTags teams={row.original.skills} />
          ) : (
            <span className="text-sm text-muted-foreground">{t("common.none")}</span>
          ),
        enableSorting: false,
        size: 220,
        meta: {
          headerTitle: t("userGroup.skills"),
          skeleton: (
            <div className="flex flex-wrap items-center gap-1">
              <Skeleton className="h-5 w-16 rounded-full" />
              <Skeleton className="h-5 w-20 rounded-full" />
            </div>
          ),
        },
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) => (
          <div className="flex justify-end">
            <GroupActions
              row={row}
              onEdit={(g) => {
                setEditing(g)
                setEditorOpen(true)
              }}
              onMembers={setMembersTarget}
              onDelete={setDeleteTarget}
            />
          </div>
        ),
        enableSorting: false,
        enableHiding: false,
        enableResizing: false,
        size: 60,
        meta: {
          headerClassName: "pe-(--frame-panel-header-px)",
          cellClassName: "pe-(--frame-panel-px)",
          skeleton: <Skeleton className="ms-auto size-7 rounded-full" />,
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, users]
  )

  const table = useTable({
    features: dataGridFeatures,
    columns,
    data: groups,
    pageCount: Math.ceil(groups.length / pagination.pageSize),
    getRowId: (row) => row.id,
    autoResetPageIndex: false,
    state: { pagination, sorting },
    onPaginationChange: setPagination,
    onSortingChange: setSorting,
  })

  return (
    <>
      <DataGrid
        table={table}
        isLoading={!blocked && isLoading}
        loadingMode="skeleton"
        recordCount={groups.length}
        emptyMessage={
          blocked ? (
            <span className="inline-flex flex-col items-center gap-2">
              <Users2Icon className="size-8 opacity-40" aria-hidden="true" />
              {blocked}
            </span>
          ) : !isLoading && groups.length === 0 ? (
            t("userGroup.empty")
          ) : undefined
        }
        tableLayout={{ headerSticky: true, dense: true }}
        tableClassNames={{ bodyRow: BODY_ROW_CLASS }}
      >
        <Frame dense variant="default" spacing="sm" className="w-full">
          <FrameHeader className="flex-row flex-wrap items-center justify-between gap-3 pb-[calc(var(--frame-panel-header-py)+2px)]">
            <div className="flex flex-col gap-0.5">
              <FrameTitle className="flex items-center gap-2 text-balance">
                {t("users.tabGroups")}
                <HelpTip label={t("users.tabGroups")} text={t("userGroup.subtitle")} />
              </FrameTitle>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {viewToggle}
              {canManage && !blocked ? (
                <Button
                  type="button"
                  size="default"
                  onClick={() => {
                    setEditing(null)
                    setEditorOpen(true)
                  }}
                >
                  <PlusIcon aria-hidden="true" />
                  {t("userGroup.create")}
                </Button>
              ) : null}
            </div>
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

      <GroupEditorSheet
        open={editorOpen}
        onOpenChange={(next) => {
          setEditorOpen(next)
          if (!next) setEditing(null)
        }}
        source={editing}
        users={users}
      />

      <GroupMembersSheet
        group={membersTarget}
        users={users}
        onOpenChange={(next) => {
          if (!next) setMembersTarget(null)
        }}
      />

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(next) => {
          if (!next) setDeleteTarget(null)
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("common.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget ? t("common.deleteConfirmName", deleteTarget.name) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleteGroup.isPending}
              onClick={() => {
                if (!deleteTarget) return
                deleteGroup.mutate(deleteTarget.id, {
                  onSuccess: () => {
                    toast.success(t("common.deleted"))
                    setDeleteTarget(null)
                  },
                  // 后端会挡「仍有派工规则指向该组」，那句话要原样给用户看
                  onError: (e) =>
                    toast.error(e instanceof Error ? e.message : t("common.deleteFailed")),
                })
              }}
            >
              {t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

/** 行菜单：同人员网格的 Edit / 管理成员 / 分隔线 / Delete */
function GroupActions({
  row,
  onEdit,
  onMembers,
  onDelete,
}: {
  row: Row<DataGridFeatures, UserGroup>
  onEdit: (g: UserGroup) => void
  onMembers: (g: UserGroup) => void
  onDelete: (g: UserGroup) => void
}) {
  const { t } = useLanguage()
  const g = row.original
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            aria-label={t("common.actions")}
          />
        }
      >
        <MoreHorizontalIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="end" className="w-44">
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={() => onEdit(g)}>
            <PencilIcon className="size-4" aria-hidden="true" />
            {t("common.edit")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onMembers(g)}>
            <UserCogIcon className="size-4" aria-hidden="true" />
            {t("userGroup.manageMembers")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => onDelete(g)}>
            <Trash2Icon className="size-4" aria-hidden="true" />
            {t("common.delete")}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** 新建 / 编辑一个组。组名只在新建时可填：改名会让历史工单的 assignmentGroup 变孤儿 */
function GroupEditorSheet({
  open,
  onOpenChange,
  source,
  users,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  source: UserGroup | null
  users: TeamUser[]
}) {
  const { t } = useLanguage()
  const save = useSaveUserGroup()
  const isEdit = source !== null

  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [type, setType] = useState<GroupType>("ASSIGNMENT")
  const [managerId, setManagerId] = useState(NO_MANAGER)
  const [skills, setSkills] = useState("")
  const [customers, setCustomers] = useState("")
  const [maxWip, setMaxWip] = useState("0")
  const [assignable, setAssignable] = useState(true)
  const [active, setActive] = useState(true)
  const { errors, validate, clearError, resetErrors } = useFormErrors()

  const [loadedId, setLoadedId] = useState<string | null>(null)
  if (open && source && loadedId !== source.id) {
    setLoadedId(source.id)
    setName(source.name)
    setDescription(source.description ?? "")
    setType(source.type)
    setManagerId(source.managerId ?? NO_MANAGER)
    setSkills(source.skills.join(", "))
    setCustomers(source.responsibleCustomers.join(", "))
    setMaxWip(String(source.maxWip ?? 0))
    setAssignable(source.availableForAssignment)
    setActive(source.isActive)
    resetErrors()
  }
  if (open && !source && loadedId !== null) setLoadedId(null)

  function reset() {
    setName("")
    setDescription("")
    setType("ASSIGNMENT")
    setManagerId(NO_MANAGER)
    setSkills("")
    setCustomers("")
    setMaxWip("0")
    setAssignable(true)
    setActive(true)
    resetErrors()
  }

  const rules = {
    "group-name": () => {
      if (isEdit) return undefined
      const value = name.trim()
      if (value.length < 2 || value.length > 50 || !GROUP_NAME_PATTERN.test(value))
        return t("userGroup.nameHint")
      return undefined
    },
    "group-max-wip": () => {
      const n = Number(maxWip)
      return Number.isInteger(n) && n >= 0 && n <= 100000
        ? undefined
        : t("userGroup.maxWipHint")
    },
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || save.isPending) return
    save.mutate(
      {
        id: source?.id,
        ...(isEdit ? {} : { name: name.trim() }),
        // 编辑时发空串才能清掉旧值（PATCH 缺省 = 不改），新建留空则不发
        description: isEdit ? description.trim() : description.trim() || undefined,
        type,
        managerId: managerId === NO_MANAGER ? null : managerId,
        skills: skills
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean),
        // 客户名常带空格（Contoso Retail），只按逗号切，不按空白切
        responsibleCustomers: customers
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean),
        maxWip: Number(maxWip),
        availableForAssignment: assignable,
        isActive: active,
      },
      {
        onSuccess: () => {
          toast.success(isEdit ? t("common.updated") : t("common.created"))
          reset()
          setLoadedId(null)
          onOpenChange(false)
        },
        onError: (e) =>
          toast.error(e instanceof Error ? e.message : t("common.saveFailed")),
      }
    )
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          reset()
          setLoadedId(null)
        }
        onOpenChange(next)
      }}
    >
      <SheetContent side="right" showCloseButton={false} initialFocus={false} className={SHEET_CLASS}>
        <SheetHeader className="shrink-0 gap-0 border-b p-0">
          <div className="flex min-h-10 items-center justify-between gap-2 px-5">
            <SheetTitle className="text-base font-semibold tracking-tight">
              {isEdit ? t("userGroup.dialogEdit") : t("userGroup.dialogCreate")}
            </SheetTitle>
            <SheetCloseButton label={t("common.close")} />
          </div>
          <SheetDescription className="sr-only">{t("userGroup.dialogDesc")}</SheetDescription>
        </SheetHeader>

        <ScrollArea className="min-h-0 flex-1">
          <form id="user-group-form" noValidate onSubmit={handleSubmit}>
            <FieldGroup className="gap-4 p-5">
              <Field className="gap-1.5">
                <FieldLabel htmlFor="group-name">{t("userGroup.name")}</FieldLabel>
                <Input
                  id="group-name"
                  value={name}
                  disabled={isEdit}
                  placeholder="l1-triage"
                  aria-invalid={Boolean(errors["group-name"])}
                  onChange={(e) => {
                    setName(e.target.value)
                    clearError("group-name")
                  }}
                />
                <FieldDescription>{t("userGroup.nameHint")}</FieldDescription>
                <FieldError>{errors["group-name"]}</FieldError>
              </Field>

              <Field className="gap-1.5">
                <FieldLabel htmlFor="group-description">{t("userGroup.desc")}</FieldLabel>
                <Input
                  id="group-description"
                  value={description}
                  placeholder={t("common.optional")}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </Field>

              <div className="grid gap-3 sm:grid-cols-2">
                <Field className="gap-1.5">
                  <FieldLabel htmlFor="group-type">{t("userGroup.typeLabel")}</FieldLabel>
                  <Select value={type} onValueChange={(next) => next && setType(next as GroupType)}>
                    <SelectTrigger id="group-type">
                      <SelectValue>{t(`userGroup.type.${type}`)}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {GROUP_TYPES.map((v) => (
                        <SelectItem key={v} value={v}>
                          {t(`userGroup.type.${v}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>

                <Field className="gap-1.5">
                  <FieldLabel htmlFor="group-manager">{t("userGroup.managerLabel")}</FieldLabel>
                  <Select value={managerId} onValueChange={(next) => setManagerId(next ?? NO_MANAGER)}>
                    <SelectTrigger id="group-manager">
                      <SelectValue>
                        {managerId === NO_MANAGER
                          ? t("userGroup.noManager")
                          : (users.find((u) => u.id === managerId)?.name ?? managerId)}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_MANAGER}>{t("userGroup.noManager")}</SelectItem>
                      {users.map((u) => (
                        <SelectItem key={u.id} value={u.id}>
                          {u.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>

              <Field className="gap-1.5">
                <FieldLabel htmlFor="group-skills">{t("userGroup.skills")}</FieldLabel>
                <Input
                  id="group-skills"
                  value={skills}
                  placeholder="triage, threat-hunting"
                  onChange={(e) => setSkills(e.target.value)}
                />
                <FieldDescription>{t("userGroup.skillsHint")}</FieldDescription>
              </Field>

              <Field className="gap-1.5">
                <FieldLabel htmlFor="group-customers">{t("userGroup.responsibleCustomers")}</FieldLabel>
                <Input
                  id="group-customers"
                  value={customers}
                  placeholder="Contoso Retail, Fabrikam"
                  onChange={(e) => setCustomers(e.target.value)}
                />
                <FieldDescription>{t("userGroup.responsibleCustomersHint")}</FieldDescription>
              </Field>

              <Field className="gap-1.5">
                <FieldLabel htmlFor="group-max-wip">{t("userGroup.maxWip")}</FieldLabel>
                <Input
                  id="group-max-wip"
                  type="number"
                  min={0}
                  value={maxWip}
                  aria-invalid={Boolean(errors["group-max-wip"])}
                  onChange={(e) => {
                    setMaxWip(e.target.value)
                    clearError("group-max-wip")
                  }}
                />
                <FieldDescription>{t("userGroup.maxWipHint")}</FieldDescription>
                <FieldError>{errors["group-max-wip"]}</FieldError>
              </Field>

              <Field orientation="horizontal" className="items-center gap-2">
                <Switch
                  id="group-assignable"
                  checked={assignable}
                  onCheckedChange={(checked) => setAssignable(checked === true)}
                />
                <FieldLabel htmlFor="group-assignable" className="font-normal">
                  {t("userGroup.availableForAssignment")}
                </FieldLabel>
              </Field>

              <Field orientation="horizontal" className="items-center gap-2">
                <Switch
                  id="group-active"
                  checked={active}
                  onCheckedChange={(checked) => setActive(checked === true)}
                />
                <FieldLabel htmlFor="group-active" className="font-normal">
                  {t("userGroup.isActive")}
                </FieldLabel>
              </Field>
            </FieldGroup>
          </form>
        </ScrollArea>

        <SheetFooter className="grid min-w-0 shrink-0 grid-cols-2 gap-3 border-t bg-muted px-5 py-4">
          <SheetClose
            render={
              <Button type="button" variant="outline" className="w-full">
                {t("common.cancel")}
              </Button>
            }
          />
          <Button type="submit" form="user-group-form" className="w-full" disabled={save.isPending}>
            {save.isPending ? t("common.saving") : t("common.save")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

/** 成员进出：勾选即为「组成员」，保存时算出 add / remove 两个差集 */
function GroupMembersSheet({
  group,
  users,
  onOpenChange,
}: {
  group: UserGroup | null
  users: TeamUser[]
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useLanguage()
  const update = useUpdateGroupMembers()
  const [selected, setSelected] = useState<string[]>([])
  const [loadedId, setLoadedId] = useState<string | null>(null)

  const initial = group
    ? users.filter((u) => u.assignmentGroups.includes(group.name)).map((u) => u.id)
    : []
  if (group && loadedId !== group.id) {
    setLoadedId(group.id)
    setSelected(initial)
  }
  if (!group && loadedId !== null) setLoadedId(null)

  const add = selected.filter((id) => !initial.includes(id))
  const remove = initial.filter((id) => !selected.includes(id))

  return (
    <Sheet open={group !== null} onOpenChange={onOpenChange}>
      <SheetContent side="right" showCloseButton={false} initialFocus={false} className={SHEET_CLASS}>
        <SheetHeader className="shrink-0 gap-0 border-b p-0">
          <div className="flex min-h-10 items-center justify-between gap-2 px-5">
            <SheetTitle className="text-base font-semibold tracking-tight">
              {t("userGroup.manageMembers")}
            </SheetTitle>
            <SheetCloseButton label={t("common.close")} />
          </div>
          <SheetDescription className="sr-only">
            {group ? t("userGroup.membersDesc", group.name) : null}
          </SheetDescription>
        </SheetHeader>

        <ScrollArea className="min-h-0 flex-1">
          <div className="flex flex-col gap-1 p-5">
            <p className="mb-2 text-sm text-muted-foreground">
              {group ? t("userGroup.membersDesc", group.name) : null}
            </p>
            {users.map((u) => (
              <label
                key={u.id}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/60"
              >
                <Checkbox
                  checked={selected.includes(u.id)}
                  onCheckedChange={(checked) =>
                    setSelected((prev) =>
                      checked === true ? [...prev, u.id] : prev.filter((id) => id !== u.id)
                    )
                  }
                />
                <span>{u.name}</span>
                <span className="text-xs text-muted-foreground">{u.email}</span>
              </label>
            ))}
          </div>
        </ScrollArea>

        <SheetFooter className="grid min-w-0 shrink-0 grid-cols-2 gap-3 border-t bg-muted px-5 py-4">
          <SheetClose
            render={
              <Button type="button" variant="outline" className="w-full">
                {t("common.cancel")}
              </Button>
            }
          />
          <Button
            type="button"
            className="w-full"
            disabled={update.isPending || !group}
            onClick={() => {
              if (!group) return
              update.mutate(
                { id: group.id, add, remove },
                {
                  onSuccess: () => {
                    toast.success(t("common.updated"))
                    onOpenChange(false)
                  },
                  onError: (e) =>
                    toast.error(e instanceof Error ? e.message : t("common.saveFailed")),
                }
              )
            }}
          >
            {update.isPending ? t("common.saving") : t("common.save")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
