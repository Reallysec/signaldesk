// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `solution-users-1`.
 * Source: https://reui.io/r/base-nova/solution-users-1.json (components/members-grid.tsx)
 * Preview: https://reui.io/preview/base/solution-users-1
 *
 * Relocated from staging into this feature folder.
 *
 * Mechanical: the block’s own `page.tsx` demo wrapper was dropped (the route
 * supplies the page shell); `"use client"` stripped (`rsc: false`);
 * `PaginationState`, `RowSelectionState` and `SortingState` moved to type-only
 * imports for `verbatimModuleSyntax`.
 *
 * Behavioural, each carrying its own inline comment below:
 *   1. seat and pending-invite roll-ups count the whole directory, not the
 *      filtered view (here: total and active members);
 *   2. `autoResetPageIndex: false`, so a bulk action on page 2 stays there;
 *   3. the invite sheet’s duplicate-email guard sees the whole directory;
 *   4. one sheet serves Invite and the row menu’s Edit;
 *   5. `sizes={[5, 10, 15]}` on the pager, on the owner’s direction;
 *   6. the toolbar runs on ReUI Filters **v2** (`@reui/filters`), a query
 *      TREE; `flattenFilterConditions` is the bridge back to this grid’s own
 *      predicate — see `memberFieldValues`.
 *   7. `GridSettings` (density / resizable / movable / column chips) replaces
 *      the block's `DataGridColumnVisibility` button, mounted exactly as the
 *      Contacts grid does, with the pinned first/last column guard.
 *
 * 数据源换成 GET /api/users（见 ../api.ts）：行是 useUsersList() 的缓存，路由 loader
 * 预取的那份作 initialData，SSR 直接出有内容的表。模板在本地 state 上改行的地方
 * 全部换成 mutation，成功后 invalidate 让列表回源。分页与筛选在后端（网格只端
 * 当前页，Filters 芯片映射成查询参数，见 conditionsToParams）；排序留在页内，只排
 * 当前页。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { getRouteApi } from "@tanstack/react-router"
import {
  DataGrid,
  dataGridFeatures,
} from "@/components/reui/data-grid/data-grid"
import { DataGridPagination } from "@/components/reui/data-grid/data-grid-pagination"
import { DataGridScrollArea } from "@/components/reui/data-grid/data-grid-scroll-area"
import { DataGridTable } from "@/components/reui/data-grid/data-grid-table"
import {
  countFilterRules,
  createFilterQuery,
  createFilterRule,
  Filters,
  flattenFilterConditions,
  type FilterField,
  type FilterOption,
  type FilterQuery,
  type FilterValueDisplayContext,
} from "@/components/reui/filters/filters"
import type { FilterCondition } from "@/components/reui/filters/filters-query"
import {
  Frame,
  FrameDescription,
  FrameFooter,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import {
  useTable,
  type ColumnVisibilityState,
  type OnChangeFn,
  type RowSelectionState,
  type SortingState,
} from "@tanstack/react-table"
import { toast } from "sonner"

import { useFilterLabels } from "@/features/shared/filter-labels-zh"
import { useServerList } from "@/features/shared/server-list"
import { useLanguage } from "@/context/language-provider"
import {
  GridSettings,
  type TableDensity,
} from "@/features/shared/grid-settings"

import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { TooltipProvider } from "@/components/ui/tooltip"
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
import { BulkActionBar } from "./bulk-action-bar"
import {
  createMemberColumns,
  RoleBadge,
  StatusBadge,
  TeamTags,
} from "./columns"
import { ROLE_LABEL_KEY, ROLE_ORDER, STATUS_LABEL_KEY, STATUS_ORDER } from "./data"
import { InviteMemberSheet } from "./invite-member-sheet"
import { MemberDetailSheet } from "./member-detail-sheet"
import {
  UserIcon,
  MailIcon,
  ShieldCheckIcon,
  CircleDotIcon,
  UsersIcon,
  UserPlusIcon,
  FilterIcon,
  FunnelXIcon,
} from "lucide-react"
import { withDefaultOperators } from "@/features/shared/filter-default-operator"
import {
  DEFAULT_LIST_PARAMS,
  useCreateUser,
  useDeleteUser,
  useInviteUser,
  useUpdateUser,
  useUsersList,
  type CreateUserInput,
  type TeamUser,
  type UpdateUserInput,
  type UserListParams,
  type UserRole,
  type UsersListResult,
} from "../api"

// ── Helpers ──

/**
 * v2 hands the grid a query TREE, not a flat `Filter[]`.
 * `flattenFilterConditions` walks it and returns one condition per COMPLETE
 * rule. What it does NOT do is judge whether a condition says anything YET:
 * an untouched chip arrives with `values: [""]`, and `not_contains ""` matches
 * every string, so it would blank the grid. `is empty` / `is not empty` take
 * no value at all, so they are the one exception.
 */
function isActiveCondition(condition: FilterCondition): boolean {
  const { operator, values } = condition

  if (operator === "empty" || operator === "not_empty") return true
  if (values.length === 0) return false
  if (values.every((value) => typeof value === "string" && value.trim() === ""))
    return false
  if (values.every((value) => value === null || value === undefined))
    return false
  if (values.every((value) => Array.isArray(value) && value.length === 0))
    return false
  return true
}

function getActiveConditions(query: FilterQuery): FilterCondition[] {
  return flattenFilterConditions(query).filter(isActiveCondition)
}

function serializeActiveConditionsKey(active: FilterCondition[]) {
  return JSON.stringify(
    active.map((condition) => ({
      field: condition.field,
      operator: condition.operator,
      values: condition.values,
      negated: condition.negated,
    }))
  )
}

/** 芯片字段名 → 后端查询参数；`teams` 是模板的字段名，对应后端的 assignmentGroups */
const FIELD_TO_PARAM: Record<string, "name" | "email" | "role" | "status" | "group"> = {
  name: "name",
  email: "email",
  role: "role",
  status: "status",
  teams: "group",
}

const NEGATING_OPERATORS = new Set(["is_not", "is_none_of", "is_not_any_of", "neq", "not_contains"])

/**
 * 芯片 → 查询参数。多值逗号连接，取反（is not / does not contain / 芯片菜单的
 * 「取反」）整串加 "!" 前缀，后端 parseFilterValue 同一套约定。
 * ponytail: 同一字段多个芯片时后一个覆盖前一个；基础芯片行一个字段一枚，够用。
 */
function conditionsToParams(conditions: FilterCondition[]): Partial<UserListParams> {
  const params: Partial<UserListParams> = {}
  for (const condition of conditions) {
    const key = FIELD_TO_PARAM[condition.field]
    if (!key) continue
    const negated = NEGATING_OPERATORS.has(condition.operator) !== Boolean(condition.negated)
    const values = condition.values
      .flatMap((value) => (Array.isArray(value) ? value : [value]))
      .map((value) => (value == null ? "" : String(value).trim()))
      .filter(Boolean)
    if (values.length === 0) continue
    params[key] = `${negated ? "!" : ""}${values.join(",")}`
  }
  return params
}

// ── Filter options, in their column’s data format ──

/**
 * The badge, marked DECORATIVE. Each of these pills spells its own label, so
 * left in the accessibility tree the row announces it twice.
 */
function OptionBadge({ children }: { children: ReactNode }) {
  return (
    <span aria-hidden="true" className="flex items-center">
      {children}
    </span>
  )
}

/** The panel class a badge-backed option list needs: hide the duplicate label. */
const BADGE_OPTION_PANEL = "[&_[data-slot=filter-menu-icon]+span]:sr-only"

/** The applied chip’s value cell: the badge alone is the whole answer. */
function renderBadgeValue({
  values,
  options,
  labels,
}: FilterValueDisplayContext): ReactNode {
  if (values.length === 0) return labels.selectPlaceholder
  if (values.length > 1) return labels.valueCount(values.length)
  const single = String(values[0] ?? "")
  if (single === "") return labels.selectPlaceholder
  return options[0]?.icon ?? single
}

/**
 * The bar opens on one empty "Member contains" chip so the toolbar is not a
 * lone button on first paint. The id is a literal: a non-deterministic id
 * breaks hydration.
 */
function createDefaultMemberQuery(): FilterQuery {
  return createFilterQuery<unknown>([
    createFilterRule<unknown>({
      id: "members-filter-name",
      path: ["name"],
      operator: "contains",
      value: "",
    }),
  ])
}

/**
 * The last content column stretches to whatever the fixed columns leave over,
 * so the table always ends flush with its panel. Same rule as the Escalation
 * Queue, documented in `exceptions/components/exception-grid.tsx`.
 */
const GRID_FILL_CLASS = "members-grid"

// `@layer utilities`: for `!important` the cascade reverses layer order, so an
// unlayered rule would lose to the fill column's `width: 100%` in styles.css.
const GRID_FILL_CSS = [
  "@layer utilities {",
  `.${GRID_FILL_CLASS} colgroup > col:nth-last-child(3)`,
  "{ width: 100% !important }",
  `.${GRID_FILL_CLASS} col[data-slot="data-grid-table-fill-col"]`,
  "{ width: 0 !important }",
  "}",
].join(" ")

/** Compact pins the height this grid shipped at; Comfortable adds room. */
const DENSITY_BODY_ROW: Record<TableDensity, string> = {
  compact: "[&>td]:h-14",
  comfortable: "[&>td]:h-[72px]",
}

/** Held first and last so the row menu can never leave the trailing edge. */
const PINNED_FIRST_COLUMN = "select"
const PINNED_LAST_COLUMN = "actions"

function DotSeparator() {
  return (
    <span
      className="size-1 shrink-0 rounded-full bg-muted-foreground/40"
      aria-hidden="true"
    />
  )
}

// ── Main ──

export function MembersGrid({
  initialData,
  extraGroupNames = [],
  canManage,
  viewToggle,
}: {
  /** 路由 loader 按 DEFAULT_LIST_PARAMS 预取的第一页，SSR 那一趟就带着行渲染 */
  initialData?: UsersListResult
  /** 用户组列表里有、但还没有任何成员的组名，让分组下拉也能选到它们 */
  extraGroupNames?: string[]
  /** SOC_MANAGER / OPS_ADMIN 才有增删改；真门禁在后端 */
  canManage: boolean
  /** 卡片头右侧的视图切换，跟工单页同一个位置 */
  viewToggle?: ReactNode
}) {
  const { t } = useLanguage()
  const filterLabels = useFilterLabels()
  const createUser = useCreateUser()
  const updateUser = useUpdateUser()
  const deleteUser = useDeleteUser()

  // 页码 + 每页条数在这里；本页没有搜索框，芯片就是搜索入口，search 状态闲置
  // 排序在后端（列 id 与 routes/users.ts 的 SORTABLE_COLUMNS 同名），没点过列头时按后端默认序
  const list = useServerList(DEFAULT_LIST_PARAMS.limit)
  const [columnVisibility, setColumnVisibility] =
    useState<ColumnVisibilityState>({
      // 模板默认藏三列（Auth、Last Active、Open Tickets）以免横向滚动：这里
      // 少了 Access 与 Seat 两列，宽度够，只藏登录方式；最后登录与在手量是
      // SOC 主管开这页最想看的两列，留着。
      auth: false,
    })
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({})
  const [query, setQuery] = useState<FilterQuery>(createDefaultMemberQuery)
  const [bulkRole, setBulkRole] = useState<UserRole>("L1_ANALYST")
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false)
  const [bulkPending, setBulkPending] = useState(false)

  const [activeMember, setActiveMember] = useState<TeamUser | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [inviteEmail, setInviteEmail] = useState<string | null>(null)
  // 顶栏「邀请」快捷入口：/team?invite=<邮箱> 到达即打开抽屉并预填，随后把参数从 URL 摘掉
  const teamRoute = getRouteApi("/_app/team")
  const appRoute = getRouteApi("/_app")
  const { user: me } = appRoute.useLoaderData()
  const emailInvite = Boolean(me?.tenantSettings?.emailInviteAvailable)
  const inviteUser = useInviteUser()
  const { invite } = teamRoute.useSearch()
  const navigate = teamRoute.useNavigate()
  useEffect(() => {
    if (!invite) return
    setInviteEmail(invite)
    setEditMember(null)
    setInviteOpen(true)
    void navigate({ search: (prev) => ({ ...prev, invite: undefined }), replace: true })
  }, [invite, navigate])
  const [editMember, setEditMember] = useState<TeamUser | null>(null)

  const lastAppliedActiveKey = useRef<string>(
    serializeActiveConditionsKey(
      getActiveConditions(createDefaultMemberQuery())
    )
  )

  const activeConditions = useMemo(() => getActiveConditions(query), [query])
  const filterParams = useMemo(() => conditionsToParams(activeConditions), [activeConditions])
  const params = useMemo<UserListParams>(
    () => ({
      page: list.page,
      limit: list.limit,
      sortBy: list.sortBy,
      sortOrder: list.sortOrder,
      ...filterParams,
    }),
    [list.page, list.limit, list.sortBy, list.sortOrder, filterParams]
  )
  const { data, isLoading: usersLoading, isPlaceholderData } = useUsersList(
    params,
    list.isDefault && activeConditions.length === 0 ? initialData : undefined
  )
  const users = data?.items ?? []
  const total = data?.total ?? 0
  const totalPages = data?.totalPages ?? 1

  /**
   * 分组下拉与筛选的选项：用户组列表里的，并上当前页人员身上出现过的。
   * ponytail: 社区版没有用户组接口时只剩当前页的组名，翻页才见得全。
   */
  const groupNames = useMemo(() => {
    const names = new Set<string>(extraGroupNames)
    for (const user of users) for (const g of user.assignmentGroups) names.add(g)
    return Array.from(names).sort()
  }, [users, extraGroupNames])

  const filterFields: FilterField[] = useMemo(() => {
    const statusOptions: FilterOption[] = STATUS_ORDER.map((status) => ({
      value: status,
      label: t(STATUS_LABEL_KEY[status]),
      icon: (
        <OptionBadge>
          <StatusBadge status={status} />
        </OptionBadge>
      ),
    }))
    const roleOptions: FilterOption[] = ROLE_ORDER.map((role) => ({
      value: role,
      label: t(ROLE_LABEL_KEY[role]),
      icon: (
        <OptionBadge>
          <RoleBadge role={role} />
        </OptionBadge>
      ),
    }))
    const teamOptions: FilterOption[] = groupNames.map((team) => ({
      value: team,
      label: team,
      icon: (
        <OptionBadge>
          <TeamTags teams={[team]} />
        </OptionBadge>
      ),
    }))
    // 后端只做 contains / not contains（starts with / ends with / is 没有对应参数），
    // 芯片上就只给这两个，不给一个选了没效果的条件
    const textOperators = filterLabels.operators.text.filter(
      (operator) => operator.value === "contains" || operator.value === "not_contains"
    )

    return [
      {
        // 姓名从「全员头像下拉」改成文本：分页后客户端没有全员名单可当选项
        id: "name",
        label: t("users.colName"),
        icon: <UserIcon className="size-3.5" aria-hidden />,
        type: "text",
        // v2 leaves the default operator to the field; without it every chip
        // stopped at "Select condition".
        operators: textOperators,
        defaultOperator: "contains",
        placeholder: t("common.search"),
      },
      {
        id: "email",
        label: t("users.colEmail"),
        icon: <MailIcon className="size-3.5" aria-hidden />,
        type: "text",
        operators: textOperators,
        defaultOperator: "contains",
        placeholder: t("common.search"),
      },
      {
        id: "role",
        label: t("users.colRole"),
        icon: <ShieldCheckIcon className="size-3.5" aria-hidden />,
        type: "select",
        operators: filterLabels.operators.select,
        defaultOperator: "is",
        searchable: false,
        options: roleOptions,
        renderValue: renderBadgeValue,
        className: BADGE_OPTION_PANEL,
      },
      {
        id: "status",
        label: t("users.colStatus"),
        icon: <CircleDotIcon className="size-3.5" aria-hidden />,
        type: "select",
        operators: filterLabels.operators.select,
        defaultOperator: "is",
        searchable: false,
        options: statusOptions,
        renderValue: renderBadgeValue,
        className: BADGE_OPTION_PANEL,
      },
      {
        id: "teams",
        label: t("users.tabGroups"),
        icon: <UsersIcon className="size-3.5" aria-hidden />,
        type: "select",
        operators: filterLabels.operators.select,
        defaultOperator: "is",
        searchable: true,
        options: teamOptions,
        renderValue: renderBadgeValue,
        className: BADGE_OPTION_PANEL,
      },
    ]
  }, [t, groupNames, filterLabels.operators])

  /**
   * One handler for every write the bar makes. The key compare is why: v2
   * emits on changes that do not alter what the query MEANS, and without it
   * each would reset the pager.
   */
  const handleQueryChange = useCallback(
    (nextQuery: FilterQuery) => {
      const ready = withDefaultOperators(nextQuery, filterFields)
      setQuery(ready)
      const nextKey = serializeActiveConditionsKey(getActiveConditions(ready))
      if (nextKey === lastAppliedActiveKey.current) return
      lastAppliedActiveKey.current = nextKey
      list.resetToFirstPage()
      setRowSelection({})
    },
    [filterFields, list.resetToFirstPage]
  )

  // Tenant-level facts, so they count the whole directory, not the rows on
  // screen：后端同一趟返回的 total（当前筛选）与 activeCount（全租户）。
  const totalMembers = total
  const activeMembers = data?.activeCount ?? 0

  const handleInvite = useCallback(
    async (input: CreateUserInput, generated: string | null) => {
      try {
        if (emailInvite) {
          const { password: _omit, ...rest } = input
          await inviteUser.mutateAsync(rest)
        } else {
          await createUser.mutateAsync(input)
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t("common.saveFailed"))
        throw error
      }
      toast.success(emailInvite ? t("team.inviteSent", input.email) : t("common.created"), {
        description: generated
          ? t("team.tempPassword", input.name, generated)
          : `${input.name} · ${t(ROLE_LABEL_KEY[input.role])}`,
        // 临时密码只在这里出现一次，给足时间抄下来
        duration: generated ? 30_000 : undefined,
      })
    },
    [createUser, inviteUser, emailInvite, t]
  )

  const handleView = useCallback((member: TeamUser) => {
    setActiveMember(member)
    setSheetOpen(true)
  }, [])

  /** Row menu Edit and the detail panel's Edit both land here. */
  const handleEdit = useCallback((member: TeamUser) => {
    setEditMember(member)
    setInviteOpen(true)
  }, [])

  const handleSaveMember = useCallback(
    async (id: string, patch: UpdateUserInput) => {
      try {
        await updateUser.mutateAsync({ id, ...patch })
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t("common.saveFailed"))
        throw error
      }
      toast.success(t("common.updated"))
    },
    [updateUser, t]
  )

  const handleRemove = useCallback(
    (member: TeamUser) => {
      deleteUser.mutate(member.id, {
        onSuccess: () => {
          setRowSelection({})
          toast.success(t("common.deleted"), { description: member.name })
        },
        onError: (error) =>
          toast.error(error instanceof Error ? error.message : t("common.deleteFailed")),
      })
    },
    [deleteUser, t]
  )

  const columns = useMemo(
    () =>
      createMemberColumns({
        t,
        canManage,
        onEdit: handleEdit,
        onView: handleView,
        onRemove: handleRemove,
      }),
    [t, canManage, handleEdit, handleView, handleRemove]
  )

  const [columnOrder, setColumnOrder] = useState<string[]>(
    columns.map((c) => c.id as string)
  )
  // The three grid-shape settings the toolbar's Settings popover writes. Every
  // default below is the value that used to sit hardcoded in `tableLayout`.
  const [density, setDensity] = useState<TableDensity>("compact")
  // `true` — the owner asked for resize on this grid by name on 2026-08-20.
  const [columnsResizable, setColumnsResizable] = useState(true)
  const [columnsMovable, setColumnsMovable] = useState(true)

  /**
   * Move to Left / Move to Right splice `columnOrder`; without this guard the
   * row menu would swap out of the trailing edge and the checkbox out of the
   * leading one.
   */
  const handleColumnOrderChange = useCallback<OnChangeFn<string[]>>(
    (updater) => {
      setColumnOrder((current) => {
        const next = typeof updater === "function" ? updater(current) : updater
        const middle = next.filter(
          (id) => id !== PINNED_FIRST_COLUMN && id !== PINNED_LAST_COLUMN
        )
        return [PINNED_FIRST_COLUMN, ...middle, PINNED_LAST_COLUMN]
      })
    },
    []
  )

  const table = useTable({
    features: dataGridFeatures,
    columns,
    data: users,
    // 分页与排序都在后端，本地只保留状态
    manualPagination: true,
    manualSorting: true,
    pageCount: totalPages,
    rowCount: total,
    getRowId: (row) => row.id,
    // Without it TanStack snaps back to page 1 on every data change, so
    // deactivating a row on page 2 hides the result the toast just announced.
    autoResetPageIndex: false,
    state: {
      pagination: list.pagination,
      sorting: list.sorting,
      columnOrder,
      columnVisibility,
      rowSelection,
    },
    enableRowSelection: canManage,
    onColumnOrderChange: handleColumnOrderChange,
    onColumnVisibilityChange: setColumnVisibility,
    onPaginationChange: list.setPagination,
    onSortingChange: list.setSorting,
    onRowSelectionChange: setRowSelection,
  })

  const selectedCount = table.getSelectedRowModel().rows.length

  const handleClearSelection = useCallback(() => setRowSelection({}), [])

  const selectedIds = table.getSelectedRowModel().rows.map((row) => row.id)

  /**
   * 批量动作逐个打接口：后端没有批量端点。全部 settle 后再回报，成功几个失败几个
   * 都说清，不能第一个失败就把后面的吞掉。
   */
  const runBulk = useCallback(
    async (
      ids: string[],
      action: (id: string) => Promise<unknown>,
      successKey: string
    ) => {
      if (ids.length === 0) return
      setBulkPending(true)
      const results = await Promise.allSettled(ids.map((id) => action(id)))
      setBulkPending(false)
      setRowSelection({})
      const failed = results.filter((r) => r.status === "rejected")
      const done = ids.length - failed.length
      if (done > 0) toast.success(t(successKey, String(done)))
      if (failed.length > 0) {
        const first = failed[0] as PromiseRejectedResult
        toast.error(
          t("team.bulkFailed", String(failed.length)),
          { description: first.reason instanceof Error ? first.reason.message : undefined }
        )
      }
    },
    [t]
  )

  const handleChangeRole = useCallback(() => {
    runBulk(
      selectedIds,
      (id) => updateUser.mutateAsync({ id, role: bulkRole }),
      "team.roleChanged"
    )
  }, [bulkRole, selectedIds, updateUser, runBulk])

  const handleBulkDeactivate = useCallback(() => {
    runBulk(
      selectedIds,
      (id) => updateUser.mutateAsync({ id, status: "INACTIVE" }),
      "users.deactivated"
    )
  }, [selectedIds, updateUser, runBulk])

  const handleBulkDelete = useCallback(() => {
    setBulkDeleteOpen(false)
    runBulk(selectedIds, (id) => deleteUser.mutateAsync(id), "users.bulkDeleted")
  }, [selectedIds, deleteUser, runBulk])

  const showClearButton = countFilterRules(query) > 0

  return (
    <TooltipProvider delay={200}>
      {/* Table */}
      <DataGrid
        table={table}
        isLoading={usersLoading}
        loadingMode="skeleton"
        recordCount={total}
        emptyMessage={
          !usersLoading && !isPlaceholderData && users.length === 0
            ? t("team.emptyFiltered")
            : undefined
        }
        tableLayout={{
          columnsResizable,
          columnsMovable,
          columnsVisibility: true,
          headerSticky: true,
          dense: density === "compact",
        }}
        tableClassNames={{
          bodyRow: DENSITY_BODY_ROW[density],
        }}
      >
        {/* Surface matched to every other card in this template: `Frame dense`. */}
        <Frame dense variant="default" spacing="sm" className="w-full">
          {/* template standard: a card header wraps rather than crushes;
              `pb-2` extra because the header is not the bottom of its own band. */}
          <FrameHeader className="flex-row flex-wrap items-center justify-between gap-3 pb-[calc(var(--frame-panel-header-py)+2px)]">
            <div className="flex flex-col gap-0.5">
              <FrameTitle id="page-heading" className="text-balance">
                {t("users.tabMembers")}
              </FrameTitle>
              {/* Counted from the live rows. */}
              <FrameDescription className="flex items-center gap-1.5 text-xs text-pretty">
                <span>{t("team.totalMembers", String(totalMembers))}</span>
                <DotSeparator />
                <span>{t("team.activeMembers", String(activeMembers))}</span>
              </FrameDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {viewToggle}
              {/* 增删改是管理员的事，低权账号不给入口 */}
              {canManage ? (
                <Button
                  type="button"
                  size="default"
                  onClick={() => {
                    setEditMember(null)
                    setInviteOpen(true)
                  }}
                >
                  <UserPlusIcon aria-hidden="true" />
                  {t("users.invite")}
                </Button>
              ) : null}
            </div>
          </FrameHeader>
          <FramePanel className="p-0 shadow-none">
            <div className="flex flex-wrap items-center justify-between gap-2 px-(--frame-panel-header-px) py-2.5">
              <Filters
                {...filterLabels.props}
                fields={filterFields}
                query={query}
                onQueryChange={handleQueryChange}
                size="default"
                trigger={
                  <Button
                    type="button"
                    size="default"
                    variant="outline"
                    aria-label={t("common.filter")}
                  >
                    <FilterIcon aria-hidden />
                    {t("common.filter")}
                  </Button>
                }
              />
              <div className="flex flex-wrap items-center gap-2">
                {showClearButton && (
                  <Button
                    type="button"
                    size="default"
                    variant="outline"
                    className="shrink-0"
                    onClick={() => {
                      // Empties the root group, the default chip included, so
                      // Clear visibly does something.
                      const next = createFilterQuery<unknown>()
                      lastAppliedActiveKey.current =
                        serializeActiveConditionsKey(getActiveConditions(next))
                      setQuery(next)
                      setRowSelection({})
                      list.resetToFirstPage()
                    }}
                  >
                    <FunnelXIcon aria-hidden />
                    {t("common.clear")}
                  </Button>
                )}
                <GridSettings
                  idPrefix="members"
                  table={table}
                  density={density}
                  onDensityChange={setDensity}
                  columnsResizable={columnsResizable}
                  onColumnsResizableChange={setColumnsResizable}
                  columnsMovable={columnsMovable}
                  onColumnsMovableChange={setColumnsMovable}
                />
              </div>
            </div>
            <Separator />
            {selectedCount > 0 ? (
              <>
                <BulkActionBar
                  selectedCount={selectedCount}
                  roleValue={bulkRole}
                  onRoleChange={setBulkRole}
                  onChangeRole={handleChangeRole}
                  onDeactivate={handleBulkDeactivate}
                  onDelete={() => setBulkDeleteOpen(true)}
                  onClear={handleClearSelection}
                  pending={bulkPending}
                />
                <Separator />
              </>
            ) : null}
            <DataGridScrollArea className={GRID_FILL_CLASS}>
              <DataGridTable />
            </DataGridScrollArea>
            <style>{GRID_FILL_CSS}</style>
            <Separator />
            <FrameFooter>
              <DataGridPagination sizes={[5, 10, 15]} />
            </FrameFooter>
          </FramePanel>
        </Frame>
      </DataGrid>

      <InviteMemberSheet
        open={inviteOpen}
        onOpenChange={(next) => {
          setInviteOpen(next)
          if (!next) {
            setEditMember(null)
            setInviteEmail(null)
          }
        }}
        initialEmail={inviteEmail}
        // ponytail: 只看得到当前页，跨页重复由后端 409 兜底（toast 原样显示）
        existingEmails={users.map((member) => member.email)}
        groupNames={groupNames}
        onInvite={handleInvite}
        onSave={handleSaveMember}
        source={editMember}
        emailInvite={emailInvite}
      />

      <MemberDetailSheet
        member={activeMember}
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        canManage={canManage}
        onEditRole={(member) => {
          setSheetOpen(false)
          handleEdit(member)
        }}
        onRemove={(member) => {
          setSheetOpen(false)
          handleRemove(member)
        }}
      />

      <AlertDialog open={bulkDeleteOpen} onOpenChange={setBulkDeleteOpen}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("users.bulkDelete", String(selectedCount))}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("users.bulkDeleteConfirm")} {t("users.bulkDeleteIrreversible")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleBulkDelete}>
              {t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TooltipProvider>
  )
}

export { MembersGrid as DataGridView }
