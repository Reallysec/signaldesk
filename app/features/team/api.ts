// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 团队页数据层：人员、用户组、人员负载三块，页面只跟这里打交道。
 *
 * 人员网格走服务端分页 + 筛选（fetchUsersList），网格只端当前页；fetchUsers /
 * useUsers 仍一次全取（上限 200），给顶栏在岗头像、审批发起、用户组组长下拉这些
 * 要全量的地方用，签名不动。
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiFetch, apiJson } from "@/lib/api"
import { toQueryString } from "@/features/shared/server-list"
import type {
  LoadState,
  OffDutyReason,
  WorkloadItem,
  WorkloadSummary,
} from "../../../server/services/workload"

export type { LoadState, OffDutyReason, WorkloadItem, WorkloadSummary }

export type UserRole =
  | "OPS_ADMIN"
  | "SOC_MANAGER"
  | "L3_EXPERT"
  | "L2_ANALYST"
  | "L1_ANALYST"
  | "CUSTOMER_USER"

export type UserStatus = "ACTIVE" | "INACTIVE" | "ON_LEAVE" | "SUSPENDED"

/** GET /api/users 的一行 */
export interface TeamUser {
  id: string
  username: string
  email: string
  name: string
  avatar: string | null
  role: UserRole
  status: UserStatus
  assignmentGroups: string[]
  skills: string[]
  maxWip: number
  availableForAssignment: boolean
  totalTicketsHandled: number
  lastLoginAt: string | null
  totpEnabled: boolean
  createdAt: string
  currentWip: number
  slaComplianceRate: number | null
}

export type GroupType = "ASSIGNMENT" | "FUNCTIONAL" | "CUSTOM"

/** GET /api/user-groups 的一行 */
export interface UserGroup {
  id: string
  name: string
  description: string | null
  type: GroupType
  managerId: string | null
  skills: string[]
  responsibleCustomers: string[]
  maxWip: number
  availableForAssignment: boolean
  isActive: boolean
  permissions: string[]
  createdAt: string
  memberCount: number
  currentWip: number
}

/**
 * 用户组接口有角色门禁（403；版本门禁 402 已随用户组进社区版取消，仍兜底处理），不是错误，而是
 * 「这个租户 / 这个人看不到」，面板降级成一句说明。
 */
export interface UserGroupsResult {
  groups: UserGroup[] | null
  /** 402 / 403 时后端给的说明，页面原样显示 */
  forbidden: string | null
}

export const USERS_LIMIT = 200
export const WORKLOAD_DAYS = 14

export const teamKeys = {
  users: ["users"] as const,
  // 前缀同 users：useInvalidateUsers 一次 invalidate 把全量与分页两种都刷掉
  usersList: (params: UserListParams) => ["users", "list", params] as const,
  groups: ["user-groups"] as const,
  workload: ["users-workload", WORKLOAD_DAYS] as const,
}

async function get<T>(path: string): Promise<T> {
  const { ok, data, raw } = await apiJson<T>(path)
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || `GET ${path} 失败`)
  }
  return data
}

async function mutate<T>(
  path: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: unknown
): Promise<T | null> {
  const res = await apiFetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  const parsed = text ? JSON.parse(text) : null
  if (!res.ok) {
    throw new Error(
      parsed?.error?.message || parsed?.message || `${method} ${path} 失败`
    )
  }
  return (parsed?.data ?? null) as T | null
}

// ── 人员 ──

/** 带总数的版本给团队页 loader 用：total 大于 items.length 说明被 USERS_LIMIT 截断 */
export function fetchUsersPage(): Promise<{ items: TeamUser[]; total: number }> {
  return get<{ items: TeamUser[]; total: number }>(`/api/users?limit=${USERS_LIMIT}`).then(
    (data) => ({ items: data.items ?? [], total: data.total ?? 0 })
  )
}

export function fetchUsers(): Promise<TeamUser[]> {
  return fetchUsersPage().then((page) => page.items)
}

export function useUsers(initialData?: TeamUser[]) {
  return useQuery({
    queryKey: teamKeys.users,
    queryFn: fetchUsers,
    initialData,
  })
}

/**
 * 分页版参数。role / status / name / email / group 值来自 Filters 芯片：数组按逗号
 * 连接，整串以 "!" 开头表示取反（同 server/routes/users.ts 的 parseFilterValue）。
 */
export interface UserListParams {
  page?: number
  limit?: number
  search?: string
  role?: string
  status?: string
  name?: string
  email?: string
  group?: string
  sortBy?: string
  sortOrder?: "asc" | "desc"
}

/** 路由 loader 与网格第一次渲染都用它，两边参数逐字一致预取才命中 */
export const DEFAULT_LIST_PARAMS: UserListParams = { page: 1, limit: 10 }

export interface UsersListResult {
  items: TeamUser[]
  total: number
  totalPages: number
  /** 全租户 ACTIVE 人数，不随筛选变 */
  activeCount: number
}

export function fetchUsersList(params: UserListParams = DEFAULT_LIST_PARAMS): Promise<UsersListResult> {
  return get<UsersListResult>(`/api/users${toQueryString(params)}`).then((data) => ({
    items: data.items ?? [],
    total: data.total ?? 0,
    totalPages: data.totalPages ?? 1,
    activeCount: data.activeCount ?? 0,
  }))
}

export function useUsersList(params: UserListParams, initialData?: UsersListResult) {
  return useQuery({
    queryKey: teamKeys.usersList(params),
    queryFn: () => fetchUsersList(params),
    initialData,
    // 翻页 / 改筛选时先端着上一页，不闪骨架屏
    placeholderData: keepPreviousData,
  })
}

export interface CreateUserInput {
  username: string
  email: string
  password: string
  name: string
  role: UserRole
  assignmentGroups?: string[]
  skills?: string[]
}

export interface UpdateUserInput {
  name?: string
  role?: UserRole
  status?: UserStatus
  assignmentGroups?: string[]
  skills?: string[]
  maxWip?: number
  availableForAssignment?: boolean
}

function useInvalidateUsers() {
  const queryClient = useQueryClient()
  return () => {
    queryClient.invalidateQueries({ queryKey: teamKeys.users })
    // 工单页的负责人下拉也是从 /api/users 取的，人员变了它得跟着刷
    queryClient.invalidateQueries({ queryKey: ["users", "assignable"] })
  }
}

export function useCreateUser() {
  const invalidate = useInvalidateUsers()
  return useMutation({
    mutationFn: (input: CreateUserInput) =>
      mutate<TeamUser>("/api/users", "POST", input),
    onSettled: invalidate,
  })
}

/** 邮件邀请：POST /api/users/invite，同 CreateUserInput 去掉 password */
export type InviteUserInput = Omit<CreateUserInput, "password">

export function useInviteUser() {
  const invalidate = useInvalidateUsers()
  return useMutation({
    mutationFn: (input: InviteUserInput) =>
      mutate<TeamUser>("/api/users/invite", "POST", input),
    onSettled: invalidate,
  })
}

export function useUpdateUser() {
  const invalidate = useInvalidateUsers()
  return useMutation({
    mutationFn: ({ id, ...patch }: { id: string } & UpdateUserInput) =>
      mutate<TeamUser>(`/api/users/${id}`, "PATCH", patch),
    onSettled: invalidate,
  })
}

/** POST /api/users/:id/password：管理角色重置他人密码，被改者所有会话作废 */
export function useResetUserPassword() {
  return useMutation({
    mutationFn: ({ id, password }: { id: string; password: string }) =>
      mutate<null>(`/api/users/${id}/password`, "POST", { password }),
  })
}

export function useDeleteUser() {
  const invalidate = useInvalidateUsers()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`/api/users/${id}`, "DELETE"),
    onSettled: invalidate,
  })
}

// ── 用户组 ──

/**
 * 402 / 403 吞成 forbidden 而不是抛：社区版或非管理员打开团队页，分组面板要降级
 * 成一句说明，不能把整页打崩。其他错误照抛。
 */
export async function fetchUserGroups(): Promise<UserGroupsResult> {
  const { ok, status, data, raw } = await apiJson<UserGroup[]>(
    "/api/user-groups"
  )
  if (status === 402 || status === 403) {
    return {
      groups: null,
      forbidden: raw?.error?.message || raw?.message || String(status),
    }
  }
  if (!ok || data === null) {
    throw new Error(raw?.error?.message || raw?.message || "GET /api/user-groups 失败")
  }
  return { groups: data, forbidden: null }
}

export function useUserGroups(enabled: boolean, initialData?: UserGroupsResult) {
  return useQuery({
    queryKey: teamKeys.groups,
    queryFn: fetchUserGroups,
    enabled,
    initialData,
  })
}

export interface UserGroupInput {
  name?: string
  description?: string
  type?: GroupType
  managerId?: string | null
  skills?: string[]
  responsibleCustomers?: string[]
  maxWip?: number
  availableForAssignment?: boolean
  isActive?: boolean
}

export function useSaveUserGroup() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & UserGroupInput) =>
      id
        ? mutate<UserGroup>(`/api/user-groups/${id}`, "PATCH", input)
        : mutate<UserGroup>("/api/user-groups", "POST", input),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: teamKeys.groups })
    },
  })
}

export function useDeleteUserGroup() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      mutate<null>(`/api/user-groups/${id}`, "DELETE"),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: teamKeys.groups })
    },
  })
}

export function useUpdateGroupMembers() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      id,
      add,
      remove,
    }: {
      id: string
      add: string[]
      remove: string[]
    }) =>
      mutate<{ memberCount: number }>(`/api/user-groups/${id}/members`, "PATCH", {
        add,
        remove,
      }),
    onSettled: () => {
      // 成员关系写在 User.assignmentGroups 上，人员列表的分组列也得刷
      queryClient.invalidateQueries({ queryKey: teamKeys.groups })
      queryClient.invalidateQueries({ queryKey: teamKeys.users })
    },
  })
}

// ── 负载 ──

export function fetchWorkload(): Promise<WorkloadSummary> {
  return get<WorkloadSummary>(`/api/users/workload?days=${WORKLOAD_DAYS}`)
}

export function useWorkload(enabled: boolean, initialData?: WorkloadSummary) {
  return useQuery({
    queryKey: teamKeys.workload,
    queryFn: fetchWorkload,
    enabled,
    initialData,
  })
}
