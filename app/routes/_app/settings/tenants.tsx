// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute, notFound } from "@tanstack/react-router"

import { ee } from "@/ee-registry"

// 付费页面的壳：多租户管理在 app/ee/（multi_tenant），社区版构建里没有它就回 404。
export const Route = createFileRoute("/_app/settings/tenants")({
  loader: () => {
    const page = ee.pages["settings.tenants"]
    if (!page) throw notFound()
    return page.load()
  },
  component: TenantsPage,
})

// 页头与页签条挂在 /settings 布局路由上，这里只渲染自己那块
function TenantsPage() {
  const data = Route.useLoaderData()
  const page = ee.pages["settings.tenants"]
  return page ? <page.Component data={data} /> : null
}
