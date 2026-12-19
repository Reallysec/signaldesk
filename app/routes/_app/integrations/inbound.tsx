// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { fetchInboundMailboxes } from "@/features/integrations/inbound/api"
import { InboundMailboxes } from "@/features/integrations/inbound/inbound-mailboxes"

export const Route = createFileRoute("/_app/integrations/inbound")({
  // 403（非 OPS_ADMIN）在 fetchInboundMailboxes 里吞成 forbidden，页面显示说明，不会把 loader 打崩
  loader: () => fetchInboundMailboxes(),
  component: InboundPage,
})

// The wrapper and the tab bar live on the `/integrations` layout route; this
// renders only its own panel.
function InboundPage() {
  const { t } = useLanguage()
  const initialData = Route.useLoaderData()
  return (
    <section aria-label={t("operations.tabInboundMail")}>
      <InboundMailboxes initialData={initialData} />
    </section>
  )
}
