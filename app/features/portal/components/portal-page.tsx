// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 服务门户（旧页 src/features/portal/index.tsx 的移植）。
 *
 * 面向报单人的独立页面：从服务目录提单、看自己提的单。后端对这个角色是
 * fail-closed 的（server/middleware/reporter-guard.ts），这页只碰
 * /api/templates 与 /api/tickets。不加角色拦截：内部人员也能打开看客户视角。
 *
 * 三块拼：目录是 list-9，提交抽屉是 sheet-1，我的工单是 settings-14 的壳。
 */

import { useState } from "react"
import { getRouteApi } from "@tanstack/react-router"
import { PlusIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import { PageHeader } from "@/features/shared/page-header"

import {
  useCatalog,
  useMyTickets,
  type CatalogItem,
  type TicketListResult,
} from "../api"
import { MyTicketsGrid } from "./my-tickets-grid"
import { ServiceCatalog } from "./service-catalog"
import { SubmitTicketSheet } from "./submit-ticket-sheet"

// 当前用户取自 _app 的 loader（SSR 期间 auth store 还是空的）
const appRoute = getRouteApi("/_app")

export function PortalPage({
  initialCatalog,
  initialTickets,
}: {
  initialCatalog: CatalogItem[]
  initialTickets: TicketListResult
}) {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const reporter = user?.role === "CUSTOMER_USER"
  const catalog = useCatalog(initialCatalog)
  const tickets = useMyTickets(user?.userId ?? "", initialTickets)

  const [sheetOpen, setSheetOpen] = useState(false)
  const [picked, setPicked] = useState<CatalogItem | null>(null)

  const myTickets = tickets.data?.items ?? []

  function openSheet(item: CatalogItem | null) {
    setPicked(item)
    setSheetOpen(true)
  }

  return (
    <div className="@container mx-auto flex w-full max-w-[71rem] flex-col gap-5">
      {/* 报单人的「首页」就是门户：面包屑只有一项「服务门户」；内部人员照旧「仪表盘 / 服务门户」 */}
      <PageHeader
        portalHome={reporter}
        page={reporter ? undefined : t("portal.title")}
        action={
          <Button onClick={() => openSheet(null)}>
            <PlusIcon aria-hidden="true" />
            {t("portal.submitTicket")}
          </Button>
        }
      />
      <ServiceCatalog
        items={catalog.data ?? []}
        isLoading={catalog.isPending}
        onPick={openSheet}
      />
      <MyTicketsGrid rows={myTickets} isLoading={tickets.isPending} />
      <SubmitTicketSheet open={sheetOpen} item={picked} onOpenChange={setSheetOpen} />
    </div>
  )
}
