// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `card-20`.
 * Source: https://reui.io/r/base-nova/card-20.json (components/data.tsx)
 * Preview: https://reui.io/preview/base/card-20
 *
 * 这个文件原来是 2000 行假数据：六张手配的分类卡，每张卡的图标、底色与文章都
 * 写死。真实数据来自 /api/knowledge，分类是自由文本，穷举不了，所以这里只剩
 * 卡片的形状（`ICard` 仍是 block 的）、把列表按分类分组的函数，以及
 * `?article=` 这个搜索参数的三处共用：路由校验、网格链接、抽屉的复制链接。
 */

import type { ReactNode } from "react"

import type { KnowledgeArticleSummary } from "../api"
import {
  BugIcon,
  FishIcon,
  NetworkIcon,
  ServerIcon,
  ShieldAlertIcon,
  WorkflowIcon,
} from "lucide-react"

export interface ICard {
  title: string
  icon: ReactNode
  iconBg: string
  guides: KnowledgeArticleSummary[]
}

/**
 * 分类到图标与底色的轮换表。
 *
 * 模板里每张卡的图标是按 Billing、Technical 这些固定分类手配的，真实分类是
 * 自由文本，配不完。按分类名哈希取模轮换：同名分类每次都落同一格，不同分类
 * 大概率错开。底色只从模板那六张卡用过的类名里选，不新造颜色。
 */
const CATEGORY_STYLES: { icon: ReactNode; iconBg: string }[] = [
  { icon: <NetworkIcon aria-hidden="true" />, iconBg: "bg-sky-600" },
  { icon: <WorkflowIcon aria-hidden="true" />, iconBg: "bg-violet-600" },
  { icon: <ServerIcon aria-hidden="true" />, iconBg: "bg-amber-600" },
  { icon: <BugIcon aria-hidden="true" />, iconBg: "bg-rose-600" },
  { icon: <FishIcon aria-hidden="true" />, iconBg: "bg-emerald-600" },
  { icon: <ShieldAlertIcon aria-hidden="true" />, iconBg: "bg-indigo-600" },
]

function categoryStyle(name: string) {
  let hash = 0
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0
  }
  return CATEGORY_STYLES[hash % CATEGORY_STYLES.length]
}

/**
 * 列表按分类分组成卡片。分类顺序按首次出现，列表本身按 updatedAt 倒序，
 * 所以最近有人动过的分类排在前面。
 */
export function groupByCategory(items: KnowledgeArticleSummary[]): ICard[] {
  const cards = new Map<string, ICard>()
  for (const item of items) {
    let card = cards.get(item.category)
    if (!card) {
      card = { title: item.category, ...categoryStyle(item.category), guides: [] }
      cards.set(item.category, card)
    }
    card.guides.push(item)
  }
  return [...cards.values()]
}

/**
 * The name of the search param that names an open article.
 *
 * Declared here so the route validator, the grid and the sheet's Copy link
 * cannot drift onto three different spellings.
 */
export const ARTICLE_SEARCH_PARAM = "article"

/** The in-app path that opens one article, which is what the sheet copies. */
export function articleHref(id: string): string {
  return `/knowledge-base?${ARTICLE_SEARCH_PARAM}=${encodeURIComponent(id)}`
}

/**
 * The `/_app/knowledge-base` route's search validator.
 *
 * 原来对着写死的 ARTICLE_INDEX 校验 id 是否真实存在；文章现在在数据库里，
 * 路由校验阶段没有清单可查，非空字符串就放行，不存在的 id 由抽屉拿到 404
 * 后自己显示。Absent rather than `?article=` when nothing is open, the same
 * rule the product filter follows: the default view keeps a clean address.
 */
export function validateArticleSearch(search: Record<string, unknown>): {
  article?: string
} {
  const value = search[ARTICLE_SEARCH_PARAM]
  return typeof value === "string" && value !== "" ? { article: value } : {}
}
