// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { BOARD_PARAMS, DEFAULT_TABLE_PARAMS, fetchItsmList, type ItsmKind } from "@/features/itsm/api"
import { ItsmPage, type ItsmView } from "@/features/itsm/components/itsm-page"

export const Route = createFileRoute("/_app/itsm")({
  /**
   * 记录类型与视图都进 URL。问题与看板是默认值，对应「没有这个参数」，
   * 跟工单页 ?view=table 同一套规矩；旧页也是 ?view=changes 切类型。
   */
  validateSearch: (search: Record<string, unknown>): { kind?: "changes"; view?: "table" } => ({
    ...(search.kind === "changes" ? { kind: "changes" as const } : {}),
    ...(search.view === "table" ? { view: "table" as const } : {}),
  }),
  loaderDeps: ({ search }) => ({ kind: search.kind, view: search.view }),
  // 看板一次取完（上限同工单看板），表格只预取第一页；参数要跟 ItsmPage 第一次
  // useQuery 逐字一致预取才命中。403 在 fetchItsmList 里吞成 forbidden，报单人
  // 打开不会把 loader 打崩
  loader: async ({ deps }) => {
    const kind: ItsmKind = deps.kind === "changes" ? "changes" : "problems"
    const view: ItsmView = deps.view === "table" ? "table" : "board"
    return { kind, view, list: await fetchItsmList(kind, view === "table" ? DEFAULT_TABLE_PARAMS : BOARD_PARAMS) }
  },
  component: ItsmRoute,
})

function ItsmRoute() {
  const { t } = useLanguage()
  const { kind, view, list } = Route.useLoaderData()
  return (
    <section aria-label={t("itsm.title")}>
      <ItsmPage kind={kind} view={view} initialList={list} />
    </section>
  )
}
