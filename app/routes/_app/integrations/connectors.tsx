// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { fetchSocConnectors } from "@/features/integrations/soc-connectors/api"
import { SocConnectors } from "@/features/integrations/soc-connectors/soc-connectors"

export const Route = createFileRoute("/_app/integrations/connectors")({
  // 403（分析师）在 fetchList 里吞成 forbidden，页面显示说明，不会把 loader 打崩
  loader: () => fetchSocConnectors(),
  component: ConnectorsPage,
})

function ConnectorsPage() {
  const { t } = useLanguage()
  const initialData = Route.useLoaderData()
  return (
    <section aria-label={t("socConn.tab")}>
      <SocConnectors initialData={initialData} />
    </section>
  )
}
