// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { DEFAULT_LIST_PARAMS, fetchPlaybooks, type PlaybooksResult } from "@/features/playbooks/api"
import { PlaybooksPanel } from "@/features/playbooks/playbooks-panel"

export const Route = createFileRoute("/_app/playbooks")({
  // 列表在 loader 里取，SSR 那一趟就渲染出有内容的网格；402 / 403 在 fetchPlaybooks 里吞成 forbidden
  loader: async (): Promise<{ playbooks: PlaybooksResult }> => ({
    playbooks: await fetchPlaybooks(DEFAULT_LIST_PARAMS),
  }),
  component: PlaybooksPage,
})

// PageHeader 在 PlaybooksPanel 里渲染（同知识库）：页头「新建剧本」开的抽屉状态归它管
function PlaybooksPage() {
  const { t } = useLanguage()
  const { playbooks } = Route.useLoaderData()
  return (
    <section
      aria-label={t("pb.title")}
      className="@container mx-auto flex w-full max-w-[71rem] flex-col gap-5"
    >
      <PlaybooksPanel initialData={playbooks} />
    </section>
  )
}
