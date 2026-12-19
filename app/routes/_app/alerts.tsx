// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { AlertTable } from "@/features/alerts/components/alert-table"
import { fetchAlertList, tableQueryParams } from "@/features/alerts/api"

export const Route = createFileRoute("/_app/alerts")({
  // loaderDeps 而不是在 loader 里读 location：声明了依赖，切换作用域时 loader
  // 才会重跑，否则换了 scope 还端着上一份数据
  loaderDeps: ({ search }) => ({ scope: search.scope }),
  /**
   * 首屏告警在 loader 里取，不留给客户端。
   *
   * why：loader 在 SSR 那一趟就跑，且 apiFetch 会把请求里的 Cookie 转发给 Hono，
   * 所以服务端渲染出来的就是有数据的表格。交给 React Query 在浏览器里再拉一次的话，
   * SSR 只能吐出一张空表，用户先看到空状态再看它跳成有内容的。
   *
   * 取的是默认那一页：默认筛选与默认排序恰好就是组件第一次渲染时的状态，
   * 两边的 queryKey 对得上。用户一改筛选或翻页，key 就变了，预取的数据自然不再命中。
   */
  loader: async ({ deps }) => ({
    alerts: await fetchAlertList(tableQueryParams(deps.scope)),
    scope: deps.scope,
  }),
  component: AlertsPage,
})

function AlertsPage() {
  const { alerts, scope } = Route.useLoaderData()
  return <AlertTable initialAlerts={alerts} initialScope={scope} />
}
