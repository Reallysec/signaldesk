// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute, getRouteApi } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { isManager } from "@/lib/roles"
import { fetchTemplates, type TemplatesResult } from "@/features/integrations/templates/api"
import { TemplatesPanel } from "@/features/integrations/templates/templates-panel"

const appRoute = getRouteApi("/_app")

export const Route = createFileRoute("/_app/integrations/templates")({
  // 403 在 fetchTemplates 里吞成 forbidden，低权账号打开不会把 loader 打崩
  loader: async (): Promise<{ templates: TemplatesResult }> => ({
    templates: await fetchTemplates(),
  }),
  component: TemplatesPage,
})

// 页头与页签条挂在 /integrations 布局路由上，这里只渲染自己那块
function TemplatesPage() {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const { templates } = Route.useLoaderData()
  return (
    <section aria-label={t("tpl.title")}>
      <TemplatesPanel canManage={isManager(user?.role)} initialData={templates} />
    </section>
  )
}
