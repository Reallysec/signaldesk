// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { fetchWebhooks } from "@/features/integrations/webhooks/api"
import { WebhookEndpoints } from "@/features/integrations/webhooks/webhook-endpoints"

export const Route = createFileRoute("/_app/integrations/")({
  // 403（非管理员）在 fetchWebhooks 里吞成 forbidden，页面显示说明，不会把 loader 打崩
  loader: () => fetchWebhooks(),
  component: WebhooksPage,
})

// The wrapper and the tab bar live on the `/integrations` layout route; this
// renders only its own panel.
function WebhooksPage() {
  const { t } = useLanguage()
  const webhooks = Route.useLoaderData()
  return (
    <section aria-label={t("operations.tabWebhook")}>
      <WebhookEndpoints initialData={webhooks} />
    </section>
  )
}
