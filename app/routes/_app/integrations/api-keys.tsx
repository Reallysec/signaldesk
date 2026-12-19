// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { fetchApiKeys } from "@/features/integrations/api-keys/api"
import { ApiKeysManagement } from "@/features/integrations/api-keys/api-keys-management"

export const Route = createFileRoute("/_app/integrations/api-keys")({
  /**
   * 列表预取，SSR 直接出有内容的页面。402（社区版）/ 403（非管理员）在 fetch 里
   * 吞成 forbidden，页面显示说明，不会把 loader 打崩。
   */
  loader: () => fetchApiKeys(),
  component: ApiKeysPage,
})

// The wrapper and the tab bar live on the `/integrations` layout route; this
// renders only its own panel.
function ApiKeysPage() {
  const { t } = useLanguage()
  const initialData = Route.useLoaderData()
  return (
    <section aria-label={t("operations.tabApiKeys")}>
      <ApiKeysManagement initialData={initialData} />
    </section>
  )
}
