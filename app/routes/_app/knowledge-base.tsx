// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { DEFAULT_TABLE_PARAMS, fetchKnowledgeList } from "@/features/knowledge-base/api"
import { validateArticleSearch } from "@/features/knowledge-base/components/data"
import { KnowledgeBaseGrid } from "@/features/knowledge-base/components/knowledge-base-grid"

export const Route = createFileRoute("/_app/knowledge-base")({
  /**
   * Which article is open, in the URL.
   *
   * The product filter is validated at the root because the switcher fires
   * from every page; this one belongs to exactly one route, so it is declared
   * here and the root's `product` is still inherited alongside it.
   *
   * `validateArticleSearch` 只要求非空字符串：文章在数据库里，路由这一层没有
   * 清单可查，不存在的 id 由抽屉拿到 404 后自己显示。Absent means nothing is
   * open — there is no `?article=none`, the same rule the product filter
   * follows.
   *
   * `?view=table` 是表格视图，缺省是卡片，跟工单页同一套规矩。
   */
  validateSearch: (search: Record<string, unknown>): { article?: string; view?: "table" } => ({
    ...validateArticleSearch(search),
    ...(search.view === "table" ? { view: "table" as const } : {}),
  }),
  /**
   * 列表在 loader 里取，SSR 那一趟就渲染出有内容的网格。
   *
   * why：loader 在服务端跑，apiFetch 会把请求里的 Cookie 转发给 Hono，所以
   * 服务端吐出来的就是分好类的卡片。留给客户端拉的话，用户先看到一块空板子。
   * 列表不含正文，抽屉里的文章详情按需在客户端拉，见 ArticleSheet。
   *
   * 卡片视图预取全量（按分类分组要全集），表格视图预取服务端分页的第一页：
   * 参数与 KnowledgeTable 第一次 useQuery 的 DEFAULT_TABLE_PARAMS 逐字一致才命中缓存。
   * 用 loaderDeps 声明对 view 的依赖，切视图时 loader 才会重跑。
   */
  loaderDeps: ({ search }) => ({ view: search.view }),
  loader: async ({ deps }) => ({
    list: await (deps.view === "table"
      ? fetchKnowledgeList(DEFAULT_TABLE_PARAMS)
      : fetchKnowledgeList()),
  }),
  component: KnowledgeBasePage,
})

/**
 * The knowledge base, grouped by category.
 *
 * Not scoped by the header's product switcher, on purpose: an article about
 * refunds is true whichever product the customer is writing in about. Team and
 * Settings are workspace-wide for the same reason.
 */
function KnowledgeBasePage() {
  const { t } = useLanguage()
  const { list } = Route.useLoaderData()
  const { view } = Route.useSearch()

  // PageHeader 在 KnowledgeBaseGrid 里渲染：页头的「新建文章」按钮开的抽屉状态归它管，
  // 页头与网格之间的间距也由它自己排
  return (
    <section
      aria-label={t("kb.title")}
      className="@container mx-auto w-full max-w-[71rem]"
    >
      <KnowledgeBaseGrid initialList={list} view={view === "table" ? "table" : "cards"} />
    </section>
  )
}
