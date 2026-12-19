// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { useState } from "react"
import { createFileRoute, Link } from "@tanstack/react-router"
import { PlusIcon, XIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import { TicketBoard } from "@/features/tickets/components/ticket-board"
import { TicketTable } from "@/features/tickets/components/ticket-table"
import { AddTicketSheet } from "@/features/tickets/components/add-ticket-sheet"
import {
  TicketsViewToggle,
  type TicketsView,
} from "@/features/tickets/components/view-toggle"
import {
  boardQueryParams,
  fetchTicketList,
  tableQueryParams,
} from "@/features/tickets/api"

export const Route = createFileRoute("/_app/tickets")({
  /**
   * 视图选择进 URL。看板是默认值，所以它对应「没有这个参数」而不是 ?view=board，
   * 跟作用域切换器同一套规矩：默认视图有个干净的地址。
   *
   * assigneeId 是团队页负载表的下钻入口：人名链到 /tickets?assigneeId=<id>，
   * 可分享、可刷新、可后退，跟其它筛选走同一套机制。只要求非空字符串，
   * 不存在的人由后端筛出空表。
   */
  validateSearch: (
    search: Record<string, unknown>
  ): { view?: "table"; assigneeId?: string } => ({
    ...(search.view === "table" ? { view: "table" as const } : {}),
    ...(typeof search.assigneeId === "string" && search.assigneeId
      ? { assigneeId: search.assigneeId }
      : {}),
  }),
  // loaderDeps 而不是在 loader 里读 location：声明了依赖，切换作用域或视图时
  // loader 才会重跑，否则换了 scope 还端着上一份数据
  loaderDeps: ({ search }) => ({
    scope: search.scope,
    view: search.view,
    assigneeId: search.assigneeId,
  }),
  /**
   * 看板的首屏工单在 loader 里取，不留给客户端。
   *
   * why：loader 在 SSR 那一趟就跑，且 apiFetch 会把请求里的 Cookie 转发给 Hono，
   * 所以服务端渲染出来的就是有数据的看板。交给 React Query 在浏览器里再拉一次的话，
   * SSR 只能吐出七个空栏，用户先看到一块空板子再看它跳成有内容的。
   *
   * 表格视图同样预取，取的是它的默认那一页：默认筛选与默认排序恰好就是组件
   * 第一次渲染时的状态，两边的 queryKey 对得上。用户一改筛选或翻页，key 就变了，
   * 预取的数据自然不再命中，后面交给 React Query 正常拉。
   */
  loader: async ({ deps }) => ({
    tickets: await fetchTicketList(
      deps.view === "table"
        ? tableQueryParams(deps.scope, deps.assigneeId)
        : boardQueryParams(deps.scope, deps.assigneeId)
    ),
    scope: deps.scope,
  }),
  component: TicketsPage,
})

function TicketsPage() {
  const { t } = useLanguage()
  const { tickets, scope } = Route.useLoaderData()
  const { view, assigneeId } = Route.useSearch()
  const current: TicketsView = view === "table" ? "table" : "board"
  // 表格视图的「新建工单」：看板每栏自带加号，表格此前没有入口
  const [addOpen, setAddOpen] = useState(false)
  const toggle = (
    <div className="flex flex-wrap items-center gap-2">
      {/* 下钻进来的负责人筛选只在 URL 里，表格的筛选条里没有它，这里给个
          看得见的出口，不然用户看着一张短表不知道少了什么 */}
      {assigneeId ? (
        <Button
          type="button"
          size="default"
          variant="outline"
          render={
            <Link
              to="."
              search={(current: Record<string, unknown>) => {
                const { assigneeId: _dropped, ...rest } = current
                return rest
              }}
            />
          }
        >
          <XIcon aria-hidden="true" />
          {t("tickets.clearAssignee")}
        </Button>
      ) : null}
      <TicketsViewToggle view={current} />
      {current === "table" ? (
        <Button type="button" size="default" onClick={() => setAddOpen(true)}>
          <PlusIcon aria-hidden="true" />
          {t("tickets.create")}
        </Button>
      ) : null}
    </div>
  )

  return current === "table" ? (
    <>
      <TicketTable
        viewToggle={toggle}
        initialTickets={tickets}
        initialScope={scope}
        baseParams={assigneeId ? { assigneeId } : undefined}
      />
      <AddTicketSheet
        open={addOpen}
        onOpenChange={setAddOpen}
        columnId="new"
        onCreate={() => setAddOpen(false)}
      />
    </>
  ) : (
    <TicketBoard
      initialTickets={tickets}
      initialScope={scope}
      viewToggle={toggle}
      assigneeId={assigneeId}
    />
  )
}
