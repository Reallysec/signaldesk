// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute, getRouteApi } from "@tanstack/react-router"
import { GaugeIcon, UsersIcon, UsersRoundIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import { PageHeader } from "@/features/shared/page-header"
import { ViewToggle } from "@/features/shared/view-toggle"
import { isManager } from "@/lib/roles"

import {
  DEFAULT_LIST_PARAMS,
  fetchUserGroups,
  fetchUsers,
  fetchUsersList,
  fetchWorkload,
  type TeamUser,
  type WorkloadSummary,
} from "@/features/team/api"
import { MembersGrid } from "@/features/team/components/members-grid"
import { UserGroupsPanel } from "@/features/team/components/user-groups-panel"
import { WorkloadView } from "@/features/team/components/workload-panel"

type TeamView = "members" | "groups" | "workload"

// 角色取自 _app 的 loader 而不是 auth store：store 是客户端 effect 才填的，
// SSR 期间是空的，用它判断会让管理员先看到一次低权界面再被纠正。
const appRoute = getRouteApi("/_app")

export const Route = createFileRoute("/_app/team")({
  /**
   * 三个视图进 URL：人员是默认值，对应「没有这个参数」，跟工单页 ?view=table
   * 同一套规矩。旧页也是 ?view=groups|workload。
   */
  validateSearch: (
    search: Record<string, unknown>
  ): { view?: "groups" | "workload"; invite?: string } => ({
    ...(search.view === "groups" || search.view === "workload" ? { view: search.view } : {}),
    // 顶栏邀请快捷入口带过来的邮箱，人员网格挂载后打开邀请抽屉并预填
    ...(typeof search.invite === "string" && search.invite ? { invite: search.invite } : {}),
  }),
  loaderDeps: ({ search }) => ({ view: search.view }),
  /**
   * 人员网格只预取第一页（参数与 MembersGrid 第一次 useQuery 逐字一致，否则
   * SSR 预取白取）；分组面板的组长下拉与成员勾选要全量，切到那个视图才取。
   * 用户组每个视图都取：人员网格的分组筛选选项靠它，402 / 403 在
   * fetchUserGroups 里吞成 forbidden，非管理员 / 社区版不会把 loader 打崩。
   */
  loader: async ({ deps }) => {
    const [usersPage, users, groups, workload] = await Promise.all([
      fetchUsersList(DEFAULT_LIST_PARAMS),
      deps.view === "groups" ? fetchUsers() : Promise.resolve<TeamUser[]>([]),
      fetchUserGroups(),
      deps.view === "workload"
        ? fetchWorkload()
        : Promise.resolve<WorkloadSummary | undefined>(undefined),
    ])
    return { usersPage, users, groups, workload }
  },
  component: TeamPage,
})

/**
 * Team.
 *
 * The wrapper carries `@container` because the ported block's `@` variants
 * resolve against it; without a container a container query never matches and
 * every grid inside stays at one column.
 *
 * 三个视图共用一个页头，切换器放在每张卡片头的右侧，跟工单页看板 / 表格同一个
 * 位置；不接全局作用域：成员是工作区级的事实，跟知识库、设置一样。
 */
function TeamPage() {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const { usersPage, users, groups, workload } = Route.useLoaderData()
  const { view } = Route.useSearch()
  const current: TeamView = view ?? "members"
  const canManage = isManager(user?.role)

  const toggle = (
    <ViewToggle
      ariaLabel={t("users.title")}
      value={current}
      items={[
        { id: "members", label: t("users.tabMembers"), icon: UsersIcon, search: undefined },
        {
          id: "groups",
          label: t("users.tabGroups"),
          icon: UsersRoundIcon,
          search: "groups",
          suffix: (
            <Badge variant="primary-outline" size="sm">
              EE
            </Badge>
          ),
        },
        // 负载不挂企业版徽章：GET /api/users/workload 没有 requireFeature 门禁
        { id: "workload", label: t("users.tabWorkload"), icon: GaugeIcon, search: "workload" },
      ]}
    />
  )

  return (
    <div className="@container mx-auto flex w-full max-w-[71rem] flex-col gap-5">
      <PageHeader page={t("users.title")} />
      {current === "members" ? (
        <section aria-label={t("users.tabMembers")}>
          <MembersGrid
            initialData={usersPage}
            extraGroupNames={groups.groups?.map((g) => g.name)}
            canManage={canManage}
            viewToggle={toggle}
          />
        </section>
      ) : current === "groups" ? (
        <section aria-label={t("users.tabGroups")}>
          <UserGroupsPanel
            users={users}
            canManage={canManage}
            initialGroups={groups}
            viewToggle={toggle}
          />
        </section>
      ) : (
        <section aria-label={t("users.tabWorkload")}>
          <WorkloadView active initialWorkload={workload} viewToggle={toggle} />
        </section>
      )}
    </div>
  )
}
