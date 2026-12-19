// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { useState } from "react"
import { createFileRoute, getRouteApi } from "@tanstack/react-router"
import { InboxIcon, ListIcon, PlusIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import { PageHeader } from "@/features/shared/page-header"
import { ViewToggle } from "@/features/shared/view-toggle"

import { DEFAULT_LIST_PARAMS, fetchApprovals, type ApprovalView } from "@/features/approvals/api"
import { ApprovalGrid } from "@/features/approvals/components/approval-grid"

// 当前用户取自 _app 的 loader 而不是 auth store：store 是客户端 effect 才填的，
// SSR 期间是空的，用它判断「轮到我」会先渲染一次没有动作条的抽屉
const appRoute = getRouteApi("/_app")

export const Route = createFileRoute("/_app/approvals")({
  /**
   * 两个视图进 URL：待我审批是默认值，对应「没有这个参数」；?view=all 看全部。
   * 旧页同样是 ?view=all。
   */
  validateSearch: (search: Record<string, unknown>): { view?: "all" } =>
    search.view === "all" ? { view: "all" } : {},
  loaderDeps: ({ search }) => ({ view: search.view }),
  loader: async ({ deps }) => {
    const view: ApprovalView = deps.view === "all" ? "all" : "mine"
    // 参数要与 ApprovalGrid 第一次 useApprovals 逐字一致，否则 SSR 预取白取
    return { view, approvals: await fetchApprovals({ view, ...DEFAULT_LIST_PARAMS }) }
  },
  component: ApprovalsPage,
})

function ApprovalsPage() {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const { view, approvals } = Route.useLoaderData()
  const [createOpen, setCreateOpen] = useState(false)

  const toggle = (
    <ViewToggle
      ariaLabel={t("approval.title")}
      value={view}
      items={[
        { id: "mine", label: t("approval.tabMine"), icon: InboxIcon, search: undefined },
        { id: "all", label: t("approval.tabAll"), icon: ListIcon, search: "all" },
      ]}
    />
  )

  return (
    <div className="@container mx-auto flex w-full max-w-[71rem] flex-col gap-5">
      <PageHeader
        page={t("approval.title")}
        description={t("approval.subtitle")}
        action={
          <Button type="button" onClick={() => setCreateOpen(true)}>
            <PlusIcon aria-hidden="true" />
            {t("approval.create")}
          </Button>
        }
      />
      <section aria-label={t("approval.title")}>
        <ApprovalGrid
          view={view}
          initialRows={approvals}
          me={user ? { userId: user.userId, role: user.role } : null}
          viewToggle={toggle}
          addOpen={createOpen}
          onAddOpenChange={setCreateOpen}
        />
      </section>
    </div>
  )
}
