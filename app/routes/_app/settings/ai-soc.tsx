// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { ee } from "@/ee-registry"
import { useLanguage } from "@/context/language-provider"
import { EditionGate } from "@/features/shared/edition-badge"
import { fetchAiSocCoreSettings } from "@/features/settings/ai-soc/api"
import { AiSocCoreSettingsPanel } from "@/features/settings/ai-soc/ai-soc-core-settings"

export const Route = createFileRoute("/_app/settings/ai-soc")({
  // 403（非主管 / 管理员）在 fetch 里吞成 forbidden，loader 不会崩
  loader: async () => {
    const response = ee.pages["settings.aiSocResponse"]
    const [core, responseData] = await Promise.all([fetchAiSocCoreSettings(), response?.load()])
    return { core, responseData }
  },
  component: AiSocSettingsPage,
})

// 页头与页签条在 /settings 布局路由上，这里只渲染自己那块
function AiSocSettingsPage() {
  const { t } = useLanguage()
  const { core, responseData } = Route.useLoaderData()
  const response = ee.pages["settings.aiSocResponse"]
  return (
    <section aria-label={t("socActions.settings.title")} className="flex flex-col gap-4">
      <AiSocCoreSettingsPanel initialData={core} />
      {/* 自动处置是企业版（automation_rules）；社区版构建里没有这块。还没有示例截图，锁定时只显示升级横幅 */}
      {response && !core.forbidden ? (
        <EditionGate feature="automation_rules" title={t("socActions.settings.responseTitle")}>
          <response.Component data={responseData} />
        </EditionGate>
      ) : null}
    </section>
  )
}
