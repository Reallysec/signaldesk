// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 读当前作用域。
 *
 * why 和 scope.tsx 分开放：root 路由从 scope.tsx 引 validateScopeSearch，而这个
 * hook 的类型要经过路由树生成的 Register 才推得出来。两者写一个文件会形成
 * `__root.tsx → scope → 路由类型 → __root.tsx` 的循环类型引用，TypeScript 会把
 * 整个 router 类型塌成 never。路由文件不许 import 本文件。
 *
 * 没有配套的 useSetScope：改作用域是导航，切换器用 `<Link to="." search={...}>`，
 * 这也是 TanStack 对「渲染在很多路由上的组件」给的写法。
 */

import { useSearch } from "@tanstack/react-router"

import type { ScopeFilter } from "./scope"

/** 全站按它过滤的工单分类。只读 URL，不读本地 state。 */
export function useScope(): ScopeFilter {
  return useSearch({ from: "/_app", select: (search) => search.scope })
}
