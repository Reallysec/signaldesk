// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { fetchCatalog, fetchMyTickets } from "@/features/portal/api"
import { PortalPage } from "@/features/portal/components/portal-page"

export const Route = createFileRoute("/_app/portal")({
  // 服务目录与我的工单一起预取；参数与组件里的 useCatalog / useMyTickets 逐字一致
  loader: async ({ parentMatchPromise }) => {
    // 我的工单按当前用户筛，用户对象在 _app 的 loader 里，等父路由取完再拿
    const parent = await parentMatchPromise
    const userId = parent.loaderData?.user?.userId ?? ""
    const [catalog, tickets] = await Promise.all([fetchCatalog(), fetchMyTickets(userId)])
    return { catalog, tickets }
  },
  component: PortalRoute,
})

function PortalRoute() {
  const { catalog, tickets } = Route.useLoaderData()
  return (
    <section aria-label="Portal">
      <PortalPage initialCatalog={catalog} initialTickets={tickets} />
    </section>
  )
}
