// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { fetchAiConfigs } from "@/features/settings/ai/api"
import { AiSettings } from "@/features/settings/ai/ai-settings"

export const Route = createFileRoute("/_app/settings/ai")({
  /**
   * 预取 AI 配置，SSR 直接出有内容的页面。403（非管理员）在 fetch 里吞成
   * forbidden，页面显示说明，不会把 loader 打崩。
   */
  loader: async () => ({ configs: await fetchAiConfigs() }),
  component: AiSettingsPage,
})

// The wrapper and the tab bar live on the `/settings` layout route; this
// renders only its own panel.
function AiSettingsPage() {
  const { t } = useLanguage()
  const { configs } = Route.useLoaderData()
  return (
    <section aria-label={t("settings.ai")}>
      <AiSettings initialConfigs={configs} />
    </section>
  )
}
