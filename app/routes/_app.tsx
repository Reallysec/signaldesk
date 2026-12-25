// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { DateFormatContext } from "@/features/shared/date-time"
import { useEffect } from "react"
import { Outlet, createFileRoute, redirect } from "@tanstack/react-router"

import { AppShell } from "@/features/app-shell/components/app-shell"
import { UpdateNotice } from "@/features/settings/update/update-notice"
import { TopProgressBar } from "@/features/app-shell/components/top-progress-bar"
import { ConnectionError } from "@/features/errors/connection-error"
import { useSse } from "@/hooks/use-sse"
import { loadSession } from "@/lib/auth"
import { fetchDashboardStats, type DashboardStats } from "@/features/dashboard/api"
import { fetchTenants, type TenantsResult } from "@/features/settings/tenants/api"
import { fetchUsers, type TeamUser } from "@/features/team/api"
import { useAuthStore } from "@/stores/auth-store"

/** 外壳首帧预取：任何一项取不到就是 undefined，组件退回客户端 useQuery */
export interface ShellPrefetch {
  stats?: DashboardStats
  tenants?: TenantsResult
  users?: TeamUser[]
}

/** 在 loader 里抛它表示「服务器暂时不可达」，交给 errorComponent 渲染重试界面 */
class ServerUnreachableError extends Error {
  constructor() {
    super("SERVER_UNREACHABLE")
    this.name = "ServerUnreachableError"
  }
}

/**
 * The `product` search param is validated on the ROOT route, not here — see
 * the comment in `__root.tsx`. Every page under this layout inherits it.
 */
export const Route = createFileRoute("/_app")({
  /**
   * 门禁放在 loader 而不是 beforeLoad：beforeLoad 的 context 不会随 SSR 一起脱水
   * 到客户端，用户对象得在浏览器里再拉一次；loader 的返回值会。一次请求，两处用。
   */
  loader: async ({ location }) => {
    // 外壳首帧要的三份数据（侧栏工单角标 / 租户切换器 / 顶栏在岗头像）与 /me 并行取，
    // 不串行：未登录时它们 401 被吞成 undefined，不影响下面的跳转判断。
    // why 进 loader 而不是留给客户端 useQuery：此前 SSR 首帧角标不渲染、头像组空、
    // 切换器只有占位名，水合后才跳出来。组件仍用同一套 useQuery，
    // 这里的值只作 initialData，导航后照常刷新。
    const swallow = <T,>(p: Promise<T>) => p.catch(() => undefined)
    const [{ status, user }, stats, tenants, users] = await Promise.all([
      loadSession(),
      swallow(fetchDashboardStats()),
      swallow(fetchTenants()),
      swallow(fetchUsers()),
    ])
    if (status === "unauthenticated") {
      // 只有服务器明确否认身份才跳登录页，连不上不等于未登录。
      // 带上来源地址，登录后回到原页而不是首页；首页本身就不必带
      throw redirect({
        to: "/sign-in",
        search: location.href === "/" ? {} : { redirect: location.href },
      })
    }
    if (status === "unreachable") throw new ServerUnreachableError()
    return { user, shell: { stats, tenants, users } as ShellPrefetch }
  },
  // 30 秒内的导航 / 悬停预加载复用上一次的 loader 结果：/_app 是每条子路由的父级，
  // 默认 staleTime 0 会让每次导航与每次侧栏悬停都重打 /me + 三份外壳数据。
  // 角色 / 租户切换等要立刻反映的地方本来就调 router.invalidate()。
  staleTime: 30_000,
  errorComponent: ConnectionError,
  component: AppLayout,
})

/**
 * The pathless layout route that mounts the app shell exactly once.
 *
 * Every product route lives under src/routes/_app/ and renders into the
 * shell's content slot through this Outlet. Auth screens, when they exist,
 * go outside this layout so they are not wrapped in the sidebar chrome.
 */
function AppLayout() {
  const { user } = Route.useLoaderData()
  const setUser = useAuthStore((state) => state.auth.setUser)

  // 用户来自 loader，store 只是给那些拿不到路由上下文的地方（登出、2FA、
  // 组件级角色判断）用的镜像。写在 effect 里而不是渲染期，是因为渲染期改 store
  // 会让并发渲染下的其他订阅者读到半更新的状态。
  useEffect(() => {
    setUser(user)
  }, [user, setUser])

  // 实时流挂在这里而不是每个页面各挂一次：一个浏览器对同一个源的 SSE 连接数有上限
  // （Chrome 是 6 条），每页一条很快就把额度耗尽，后开的页面会静默连不上。
  // 外壳只挂载一次，全站共用这一条流。
  useSse()

  return (
    <>
      {/* A sibling of AppShell, not a child: the bar owns its own animation
          state, so a navigation re-renders this 2px line and nothing else.
          Reading router status inside AppShell would re-render the whole shell
          and the Outlet subtree on every step of every navigation. */}
      <TopProgressBar />
      {/* 租户日期格式（设置 → 通用）；formatDate / formatDateTime 经 useDateLocale 读它 */}
      <DateFormatContext value={user?.tenantSettings?.dateFormat ?? "auto"}>
        <AppShell>
          <Outlet />
        </AppShell>
        {/* 更新后提示只给运维管理员；接口本身也只认 OPS_ADMIN */}
        {user?.role === "OPS_ADMIN" ? <UpdateNotice /> : null}
      </DateFormatContext>
    </>
  )
}
