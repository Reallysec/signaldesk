// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { useState, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

/**
 * React Query 的宿主。
 *
 * why 用 useState 而不是模块级单例：SSR 下模块作用域是整个 Node 进程共享的，
 * 一个 QueryClient 单例会让所有并发请求共用同一份缓存，甲租户的工单列表可能被
 * 乙租户的请求读到。每次渲染各建一个，缓存就跟着请求走。
 *
 * 目前只有 SSE 在用它做失效通知，页面数据还是演示假数据，第 4 期逐页接真实接口。
 */
export function QueryProvider({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // SSR 渲染出来的数据到客户端立刻又被判定过期重拉一次，是纯浪费。
            // 给一分钟的新鲜期，实时性由 SSE 的 invalidateQueries 兜。
            staleTime: 60_000,
            retry: 1,
          },
        },
      })
  )

  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}
