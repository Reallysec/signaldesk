// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { PageStatsCard, PagesPanel } from "@/features/oncall/components/pages-panel"

export const Route = createFileRoute("/_app/oncall/pages")({
  component: PagesPage,
})

function PagesPage() {
  const { t } = useLanguage()
  return (
    <section aria-label={t("oncall.page.title")} className="flex flex-col gap-5">
      <PageStatsCard />
      <PagesPanel />
    </section>
  )
}
