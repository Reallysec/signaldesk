// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { fetchChannels } from "@/features/integrations/email/api"
import { EmailChannels } from "@/features/integrations/email/email-channels"

export const Route = createFileRoute("/_app/integrations/email")({
  // 403（非管理员）在 fetchChannels 里吞成 forbidden，页面显示说明，不会把 loader 打崩
  loader: () => fetchChannels(),
  component: EmailPage,
})

// The wrapper and the tab bar live on the `/integrations` layout route; this
// renders only its own panel.
function EmailPage() {
  const { t } = useLanguage()
  const channels = Route.useLoaderData()
  return (
    <section aria-label={t("operations.tabEmail")}>
      <EmailChannels initialData={channels} />
    </section>
  )
}
