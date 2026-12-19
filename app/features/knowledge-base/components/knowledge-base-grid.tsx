// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `card-20`.
 * Source: https://reui.io/r/base-nova/card-20.json
 *   (components/card-grid.tsx + components/card-item.tsx, merged)
 * Preview: https://reui.io/preview/base/card-20
 *
 * The icon tile, title, summary and guide rows carry the block's classNames
 * verbatim (Prettier reorders them; the sets are identical). Changes:
 *
 * Mechanical
 *   1. `IconPlaceholder` resolved to its `lucide` prop.
 *   2. The block's two files are one here: `CardGrid` was a nine-line wrapper
 *      around `CardItem`, and splitting them bought nothing.
 *   3. `guide.label` → `guide.title`, and the React key is `guide.id` rather
 *      than the label. `aria-label="Guides"` names its own card now, since four
 *      of these navs land on one page.
 *
 * Behaviour — the block ships both of its links as `href="#"`:
 *   4. Each guide is a real link again, `<Link to="/knowledge-base"
 *      search={{ article: id }}>`, and the article it names is what the open
 *      sheet is read from. It was a `<button>` over local state until
 *      2026-08-19; the state is now the URL, so the row goes back to being an
 *      anchor and gets what an anchor gives for free — middle-click, open in a
 *      new tab, Back closes the sheet, and an address the sheet's Copy link
 *      can hand out. The `search` updater is the function form, so the
 *      header's `?product=` survives the click. `text-left` stays: it was
 *      added for the button and costs an anchor nothing.
 *   5. The category title is a heading, not a link. The block anchors it, but
 *      there is no per-category route in this product, so linking it would
 *      just be a second `href="#"`. The guides under it are the navigation.
 *
 * Design — two changes, both requested, both away from what the block ships:
 *   6. Card shell. The block nests four `Frame stacked` panels inside one
 *      wrapper `Frame` — `<Frame stacked className="bg-background gap-0
 *      overflow-hidden p-0">` inside `<Frame className="@container w-full">` —
 *      which draws a single slab split by 1px seams. The owner asked for the
 *      card surface to be fixed, so each category is now its own
 *      `<Frame dense>` + `<FramePanel>`, the shell every other card in this
 *      template uses. The panel is what carries the surface: `bg-card`, not
 *      the block's `bg-background`. The two are the same white in light mode
 *      and differ in dark (`--card: oklch(0.205)` vs `--background:
 *      oklch(0.145)`).
 *   7. Grid. The block is three-up and gapless — `grid gap-1 @2xl:grid-cols-3`.
 *      The column count is kept at the block's three; only the gap and the
 *      middle step change, to `grid auto-rows-fr items-stretch gap-5
 *      @2xl:grid-cols-2 @5xl:grid-cols-3`. `gap-5` is the template standard for
 *      the space between cards. The `@2xl` step to two columns exists because
 *      six categories over three columns leaves a card stranded on its own row
 *      at the sidebar-open widths this app actually renders at. `auto-rows-fr
 *      items-stretch` only matters once the cards are separate surfaces —
 *      inside the block's single slab there was nothing to level.
 *
 * Data — 接真实接口后的改动：
 *   8. 卡片从 /api/knowledge 的列表按分类分组得来（`groupByCategory`），不再是
 *      写死的六张。首屏数据由路由 loader 预取传进来做 initialData，SSR 直接
 *      出有内容的网格。
 *   9. 卡片的 description 去掉了。模板每张卡有一句手写的分类说明，真实分类
 *      是自由文本，没有对应字段，编一句不如不写。
 *  10. 文章行加状态徽章。PUBLISHED 是常态不标，DRAFT 与 ARCHIVED 才显示，
 *      ARCHIVED 整行 `text-muted-foreground`，跟工单表的状态徽章同一套档位。
 *  11. 新建、编辑、删除。PageHeader 挪进这里跟 ticket-board 一样，因为页头的
 *      「新建文章」按钮要开的编辑抽屉状态在这个组件里；文章抽屉的编辑按钮也开
 *      同一个抽屉，只是带上 id。删除在文章抽屉里做，删完这里清掉 ?article。
 *  12. `?view=table` 表格视图（knowledge-table.tsx）。视图切换器照工单页：卡片
 *      视图放页头「新建文章」左边，表格视图放表格卡头右侧。两个视图共用同一份
 *      列表与同一组抽屉，所以切换器与视图分支都在这里。
 */

import { useState } from "react"
import { Link, useNavigate, useSearch } from "@tanstack/react-router"
import { Frame, FramePanel } from "@/components/reui/frame"

import { cn } from "@/lib/utils"
import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import { Item, ItemMedia } from "@/components/ui/item"
import { ArticleEditorSheet } from "./article-editor-sheet"
import { ArticleSheet, ArticleStatusBadge } from "./article-sheet"
import { groupByCategory, type ICard } from "./data"
import { useKnowledgeCategories, useKnowledgeList, type KnowledgeListResult } from "../api"
import { ArrowUpRightIcon, LayoutGridIcon, PlusIcon, TableIcon } from "lucide-react"
import { PageHeader } from "@/features/shared/page-header"
import { ViewToggle } from "@/features/shared/view-toggle"
import { KnowledgeTable } from "./knowledge-table"

function CardItem({ card }: { card: ICard }) {
  return (
    /* template standard: the Frame card surface — the block ships this as
       `<Frame stacked className="bg-background gap-0 overflow-hidden p-0">`
       inside a wrapper Frame. See change 6 in the header. */
    <Frame dense className="h-full">
      <FramePanel className="flex flex-col gap-0 p-0">
        <div className="flex flex-col gap-4 px-5 py-5">
          <Item
            className={cn(
              "p-0",
              "flex size-11 items-center justify-center border-2 border-background shadow-[0_1px_3px_0_rgba(0,0,0,0.14)] dark:border [&_svg]:size-5 [&_svg]:text-white",
              card.iconBg
            )}
          >
            <ItemMedia variant="icon" className="size-auto">
              {card.icon}
            </ItemMedia>
          </Item>
          <h2 className="block text-sm leading-tight font-medium text-foreground">
            {card.title}
          </h2>
        </div>
        <div className="w-full">
          <nav className="flex flex-col" aria-label={`${card.title} guides`}>
            {card.guides.map((guide) => (
              <div key={guide.id} className="group border-t border-border/60">
                <Link
                  from="/knowledge-base"
                  to="."
                  search={(prev) => ({ ...prev, article: guide.id })}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 px-5 py-3 text-left text-[0.8125rem] leading-relaxed text-foreground transition-colors group-hover:bg-muted/60 group-hover:text-primary",
                    guide.status === "ARCHIVED" && "text-muted-foreground"
                  )}
                >
                  <span className="min-w-0 flex-1">{guide.title}</span>
                  {guide.status !== "PUBLISHED" ? (
                    <ArticleStatusBadge status={guide.status} />
                  ) : null}
                  <ArrowUpRightIcon
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary"
                  />
                </Link>
              </div>
            ))}
          </nav>
        </div>
      </FramePanel>
    </Frame>
  )
}

export function KnowledgeBaseGrid({
  initialList,
  view = "cards",
}: {
  /** 路由 loader 预取的列表，SSR 那一趟就带着内容渲染：卡片视图是全量，表格视图是第一页 */
  initialList?: KnowledgeListResult
  view?: "cards" | "table"
}) {
  const { t } = useLanguage()
  // 表格视图的 initialList 是 loader 预取的第一页，不能喂给全量列表的缓存；
  // 表格视图不拉全量列表，分类全集走 /api/knowledge/categories（当前页凑不齐分类）
  const { data } = useKnowledgeList(view === "cards" ? initialList : undefined, view === "cards")
  const categoryList = useKnowledgeCategories(view === "table")
  const items = data?.items ?? []
  const cards = groupByCategory(items)
  const categories = view === "table" ? (categoryList.data ?? []) : cards.map((card) => card.title)
  // 一次只取 LIST_LIMIT 条，超出的分类下会少文章，页头得说一声（表格视图分页，不适用）
  const truncated = view === "cards" && data && data.total > items.length
    ? t("common.listTruncated", String(items.length), String(data.total))
    : null

  /**
   * The open article is the URL, never `useState`.
   *
   * 路由只校验 `?article=` 是非空字符串，不再对着清单查；抽屉自己拉详情，
   * 拿到 404 就显示不存在。分类跟着列表项走，列表里找不到（比如刚被删）就没有。
   */
  const articleId = useSearch({
    from: "/_app/knowledge-base",
    select: (search) => search.article,
  })
  const navigate = useNavigate({ from: "/knowledge-base" })
  const openSummary = articleId
    ? items.find((item) => item.id === articleId)
    : undefined

  /** 编辑抽屉：undefined 关着，null 新建，字符串是在编辑的文章 id */
  const [editing, setEditing] = useState<string | null | undefined>(undefined)
  const openArticle = (id: string | undefined) =>
    navigate({
      to: ".",
      search: (prev) => ({ ...prev, article: id }),
      replace: true,
    })

  const toggle = (
    <ViewToggle
      ariaLabel={t("board.viewSwitch")}
      value={view}
      items={[
        { id: "cards", label: t("kb.viewCards"), icon: LayoutGridIcon, search: undefined },
        { id: "table", label: t("board.viewTable"), icon: TableIcon, search: "table" },
      ]}
    />
  )

  return (
    /* 页头与网格之间的 gap-5 原来由路由那层的 flex-col 容器给。页头挪进这个组件
       之后两者被同一个 section 包住，容器的 gap 作用不到它们之间，副标题就贴到了
       卡片上。这里自己排，间距跟模板其他页面一致 */
    <div className="flex w-full flex-col gap-5">
      <PageHeader
        page={t("kb.title")}
        note={truncated ?? undefined}
        action={
          <div className="flex items-center gap-2">
            {view === "cards" ? toggle : null}
            <Button onClick={() => setEditing(null)}>
              <PlusIcon data-icon="inline-start" aria-hidden="true" />
              {t("kb.create")}
            </Button>
          </div>
        }
      />

      {view === "table" ? (
        <KnowledgeTable
          initialPage={initialList}
          categories={categories}
          viewToggle={toggle}
          onEdit={(id) => setEditing(id)}
          onDeleted={(id) => {
            if (id === articleId) void openArticle(undefined)
          }}
        />
      ) : (
      <div className="@container w-full">
        {/* template standard: gap-5 between cards — the block ships this grid
            as `grid gap-1 @2xl:grid-cols-3`. See change 7 in the header. */}
        {cards.length ? (
          <div className="grid auto-rows-fr items-stretch gap-5 @2xl:grid-cols-2 @5xl:grid-cols-3">
            {cards.map((card) => (
              <CardItem key={card.title} card={card} />
            ))}
          </div>
        ) : (
          <Frame dense>
            <FramePanel className="flex flex-col items-center gap-1 py-10 text-center">
              <p className="text-sm font-medium text-foreground">
                {t("kb.empty")}
              </p>
              <p className="text-sm text-muted-foreground">{t("kb.emptyHint")}</p>
            </FramePanel>
          </Frame>
        )}
      </div>
      )}

      {/* Closing drops the param rather than pushing a second entry: opening
          an article is the navigation worth a Back button, and closing it is
          undoing that. `replace` keeps Back on the page the reader came from
          instead of reopening the sheet they just shut. The category travels
          with the article because the placement path in the sheet's chrome bar
          belongs to the card, not to the article. */}
      <ArticleSheet
        articleId={articleId ?? null}
        category={openSummary?.category ?? null}
        onOpenChange={(next) => {
          if (next) return
          void openArticle(undefined)
        }}
        onEdit={(id) => setEditing(id)}
        onDeleted={() => void openArticle(undefined)}
      />

      {/* 新建成功后直接打开新文章；编辑成功后详情缓存已 invalidate，抽屉自己刷新 */}
      <ArticleEditorSheet
        open={editing !== undefined}
        articleId={editing ?? null}
        categories={categories}
        onOpenChange={(next) => {
          if (!next) setEditing(undefined)
        }}
        onSaved={(saved) => {
          setEditing(undefined)
          if (saved.id !== articleId) void openArticle(saved.id)
        }}
      />
    </div>
  )
}
