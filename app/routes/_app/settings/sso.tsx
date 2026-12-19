// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute, notFound } from "@tanstack/react-router"

import { ee } from "@/ee-registry"

// 付费页面的壳：取数与渲染都在 app/ee/register.tsx，社区版构建里没有它就回 404。
export const Route = createFileRoute("/_app/settings/sso")({
  loader: () => {
    const page = ee.pages["settings.sso"]
    if (!page) throw notFound()
    return page.load()
  },
  component: SsoPage,
})

// The wrapper and the tab bar live on the `/settings` layout route; this
// renders only its own panel.
function SsoPage() {
  const data = Route.useLoaderData()
  const page = ee.pages["settings.sso"]
  return page ? <page.Component data={data} /> : null
}
