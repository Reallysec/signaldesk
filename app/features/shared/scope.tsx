// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 全站作用域：当前只看哪个工单分类。
 *
 * 模板原来切的是「产品」，SignalDesk 没有产品这个概念，工单分类才是租户真正用来
 * 分工的维度，所以整套机制保留、语义换掉。
 *
 * 两条规则不变：
 *
 *   1. URL 是唯一真源。选择是 root 路由 validateSearch 过的 search param，
 *      shell 下每个页面都继承得到，筛过的视图能直接发给同事。用 useState 会让
 *      「漏洞管理的工单」变成一个发不出去的状态。
 *   2. undefined 表示全部分类，此时 URL 里干脆没有这个参数，而不是 ?scope=all。
 */

/** `undefined` 是「全部分类」，不是一个叫 all 的分类。 */
export type ScopeFilter = string | undefined

/**
 * root 路由的 search 校验器。
 *
 * why 只校验「非空字符串」：分类是租户自己建的数据，前端没有可穷举的值域，
 * 校验不了就别假装校验；分类真被删掉时页面自己会查不到数据，比在这里把人扔进
 * 错误边界好。
 */
export function validateScopeSearch(search: Record<string, unknown>): {
  scope?: string
} {
  return typeof search.scope === "string" && search.scope.length > 0
    ? { scope: search.scope }
    : {}
}
