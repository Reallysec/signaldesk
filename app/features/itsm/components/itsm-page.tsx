// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 问题与变更页：看板 + 表格双视图，两个记录类型（问题 / 变更）。
 * 形态照工单页（app/routes/_app/tickets.tsx + ticket-board.tsx）：页头一个主按钮，
 * 卡头右侧两个 ViewToggle（左 问题 | 变更 写 ?kind=，右 看板 | 表格 写 ?view=）。
 *
 * 旧页 src/features/itsm/index.tsx 的能力逐项对齐：列表、Tabs 切换（换成 ViewToggle
 * 进 URL）、新建、详情、流转与校验。写权限按后端 WRITE_ROLES 隐藏入口。
 */

import { useMemo, useState } from "react"
import { getRouteApi } from "@tanstack/react-router"
import { GitPullRequestArrowIcon, KanbanIcon, PlusIcon, SearchXIcon, TableIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { Button } from "@/components/ui/button"
import { PageHeader } from "@/features/shared/page-header"
import { useServerList } from "@/features/shared/server-list"
import { ViewToggle } from "@/features/shared/view-toggle"

import {
  BOARD_PARAMS,
  DEFAULT_TABLE_PARAMS,
  canWriteItsm,
  useItsmList,
  type ItsmItem,
  type ItsmKind,
  type ItsmListParams,
  type ItsmListResult,
} from "../api"
import { AddItsmSheet } from "./add-itsm-sheet"
import { ItsmBoard } from "./itsm-board"
import { ItsmDetailSheet } from "./itsm-detail-sheet"
import { ItsmTable } from "./itsm-table"
import { TransitionDialog, type TransitionTarget } from "./transition-dialog"

export type ItsmView = "board" | "table"

// 角色取自 _app 的 loader：SSR 期间 auth store 是空的
const appRoute = getRouteApi("/_app")

export function ItsmPage({
  kind,
  view,
  initialList,
}: {
  kind: ItsmKind
  view: ItsmView
  initialList?: ItsmListResult
}) {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const canWrite = canWriteItsm(user?.role)

  // 表格走服务端分页 + 搜索 + 状态筛选，看板一次取完；同一个 query，按视图换参数集
  const list = useServerList(DEFAULT_TABLE_PARAMS.limit)
  const [statusFilter, setStatusFilter] = useState("all")
  const params = useMemo<ItsmListParams>(
    () =>
      view === "table"
        ? {
            page: list.page,
            limit: list.limit,
            search: list.search || undefined,
            status: statusFilter === "all" ? undefined : statusFilter,
            sortBy: list.sortBy,
            sortOrder: list.sortOrder,
          }
        : BOARD_PARAMS,
    [view, list.page, list.limit, list.search, statusFilter, list.sortBy, list.sortOrder]
  )
  // 预取的那页只在「没动过筛选」时命中：参数要跟 loader 用的常量逐字一致
  const prefetchHit = view === "board" || (list.isDefault && statusFilter === "all")
  const { data, isLoading, isError, error } = useItsmList(kind, params, prefetchHit ? initialList : undefined)

  const [addOpen, setAddOpen] = useState(false)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [transition, setTransition] = useState<TransitionTarget | null>(null)

  const items = data?.items ?? []
  // 抽屉拿列表里的那一条：PATCH 之后列表重拉，抽屉跟着刷新
  const detailItem = items.find((item) => item.id === detailId) ?? null
  const isProblem = kind === "problems"

  const toggles = (
    <div className="flex flex-wrap items-center gap-2">
      <ViewToggle
        ariaLabel={t("itsm.title")}
        value={kind}
        param="kind"
        items={[
          { id: "problems", label: t("itsm.tabProblems"), icon: SearchXIcon, search: undefined },
          { id: "changes", label: t("itsm.tabChanges"), icon: GitPullRequestArrowIcon, search: "changes" },
        ]}
      />
      <ViewToggle
        ariaLabel={t("board.viewSwitch")}
        value={view}
        items={[
          { id: "board", label: t("board.viewBoard"), icon: KanbanIcon, search: undefined },
          { id: "table", label: t("board.viewTable"), icon: TableIcon, search: "table" },
        ]}
      />
    </div>
  )

  const blocked = data?.forbidden ?? (isError ? (error instanceof Error ? error.message : t("itsm.fetchError")) : null)

  const openTransition = (item: ItsmItem, toStatus?: string) => setTransition({ item, toStatus })

  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <PageHeader
        page={t("itsm.title")}
        action={
          <div className="flex items-center gap-2">
            {view === "board" ? toggles : null}
            {canWrite ? (
              <Button onClick={() => setAddOpen(true)}>
                <PlusIcon data-icon="inline-start" aria-hidden="true" />
                {isProblem ? t("itsm.newProblem") : t("itsm.newChange")}
              </Button>
            ) : null}
          </div>
        }
      />

      {view === "table" ? (
        <ItsmTable
          kind={kind}
          items={items}
          total={data?.total ?? 0}
          totalPages={data?.totalPages ?? 0}
          isLoading={isLoading}
          blocked={blocked}
          action={toggles}
          list={list}
          statusFilter={statusFilter}
          onStatusFilterChange={(next) => {
            setStatusFilter(next)
            list.resetToFirstPage()
          }}
          onOpen={(item) => setDetailId(item.id)}
        />
      ) : blocked ? (
        <Alert variant="warning">
          <AlertTitle>{t("itsm.fetchError")}</AlertTitle>
          <AlertDescription>{blocked}</AlertDescription>
        </Alert>
      ) : (
        <ItsmBoard
          kind={kind}
          items={items}
          canWrite={canWrite}
          onOpen={(item) => setDetailId(item.id)}
          onAdd={() => setAddOpen(true)}
          onMove={openTransition}
        />
      )}

      <AddItsmSheet kind={kind} open={addOpen} onOpenChange={setAddOpen} />

      <ItsmDetailSheet
        kind={kind}
        item={detailItem}
        canWrite={canWrite}
        onOpenChange={(open) => {
          if (!open) setDetailId(null)
        }}
        onTransition={(item) => openTransition(item)}
      />

      <TransitionDialog
        kind={kind}
        target={transition}
        onOpenChange={(open) => {
          if (!open) setTransition(null)
        }}
      />
    </div>
  )
}
