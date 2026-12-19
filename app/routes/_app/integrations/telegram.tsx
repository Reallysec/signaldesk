// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { fetchChannels } from "@/features/integrations/email/api"
import { TelegramChannels } from "@/features/integrations/telegram/telegram-channels"

export const Route = createFileRoute("/_app/integrations/telegram")({
  // 同 email 页：403（非管理员）在 fetchChannels 里吞成 forbidden
  loader: () => fetchChannels(),
  component: TelegramPage,
})

function TelegramPage() {
  const { t } = useLanguage()
  const channels = Route.useLoaderData()
  return (
    <section aria-label={t("soc.telegram.title")}>
      <TelegramChannels initialData={channels} />
    </section>
  )
}
