// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 服务端分页列表的公共状态：页码 / 每页条数 + 防抖搜索 + 「换条件回第一页」。
 *
 * why：团队 / 资产 / 剧本 / 审批 / ITSM / 知识库六张表此前一次取 100 到 200 条在
 * 客户端筛，超出上限的搜不到；改成后端分页后每张表都要这四十行同样的状态机
 * （ticket-table.tsx 那套），收口到这里只留一份。排序也在这里：sorting 是表格的
 * 状态形状，sortBy / sortOrder 是发给后端的形状；列 id 是否可排由各表列头
 * enableSorting 与后端白名单共同决定，这里不校验。
 */

import { useCallback, useEffect, useState } from "react"
import type { PaginationState, SortingState } from "@tanstack/react-table"

export function useServerList(pageSize = 10) {
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize })
  const [sorting, setSortingState] = useState<SortingState>([])
  const [searchInput, setSearchInput] = useState("")
  const [search, setSearch] = useState("")

  const resetToFirstPage = useCallback(() => {
    setPagination((current) =>
      current.pageIndex === 0 ? current : { ...current, pageIndex: 0 }
    )
  }, [])

  // 搜索防抖：每敲一个字符打一次后端，几千行就是每次击键一次全表扫描
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch((current) => {
        const next = searchInput.trim()
        if (next !== current) resetToFirstPage()
        return next
      })
    }, 300)
    return () => clearTimeout(timer)
  }, [searchInput, resetToFirstPage])

  // 换排序回第一页：第 3 页按状态排出来的是全表第 3 页，与用户看到的第 1 页不接
  const setSorting = useCallback(
    (updater: SortingState | ((old: SortingState) => SortingState)) => {
      setSortingState((old) => (typeof updater === "function" ? updater(old) : updater))
      resetToFirstPage()
    },
    [resetToFirstPage]
  )

  const clearSearch = useCallback(() => {
    setSearchInput("")
    setSearch("")
    resetToFirstPage()
  }, [resetToFirstPage])

  return {
    pagination,
    setPagination,
    /** 输入框里的即时值 */
    searchInput,
    setSearchInput,
    /** 防抖后真正发给后端的值 */
    search,
    clearSearch,
    resetToFirstPage,
    sorting,
    setSorting,
    /** 发给后端的排序；没点过列头时 undefined，后端用各自默认序 */
    sortBy: sorting[0]?.id,
    sortOrder: (sorting[0] ? (sorting[0].desc ? "desc" : "asc") : undefined) as "asc" | "desc" | undefined,
    page: pagination.pageIndex + 1,
    limit: pagination.pageSize,
    /** 还停在默认那一页、没搜过、没排过：loader 预取的数据才用得上 */
    isDefault:
      pagination.pageIndex === 0 && pagination.pageSize === pageSize && !search && !sorting.length,
  }
}

/** 拼 query string，跳过 undefined / "" / false / 空数组；数组按逗号连接（后端 split(',')） */
export type QueryValue = string | number | boolean | readonly string[] | undefined

export function toQueryString(params: object): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params) as Array<[string, QueryValue]>) {
    if (value === undefined || value === "" || value === false) continue
    if (Array.isArray(value)) {
      if (value.length) query.set(key, value.join(","))
      continue
    }
    query.set(key, String(value))
  }
  const text = query.toString()
  return text ? `?${text}` : ""
}
