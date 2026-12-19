// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute, notFound } from "@tanstack/react-router"

import { ee } from "@/ee-registry"

// 付费页面的壳：取数与渲染都在 app/ee/register.ts，社区版构建里没有它就回 404。
export const Route = createFileRoute("/_app/automation/rules")({
  loader: () => {
    const page = ee.pages["automation.rules"]
    if (!page) throw notFound()
    return page.load()
  },
  component: AutomationRulesPage,
})

function AutomationRulesPage() {
  const data = Route.useLoaderData()
  const page = ee.pages["automation.rules"]
  return page ? <page.Component data={data} /> : null
}
