// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute, getRouteApi } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { DEFAULT_LIST_PARAMS, fetchAssets } from "@/features/assets/api"
import { AssetLedger } from "@/features/assets/components/asset-ledger"
import { isManager } from "@/lib/roles"

// 角色取自 _app 的 loader 而不是 auth store：store 是客户端 effect 才填的，
// SSR 期间是空的，用它判断会让管理员先看到一次低权界面再被纠正。
const appRoute = getRouteApi("/_app")

export const Route = createFileRoute("/_app/assets")({
  // 402 / 403 在 fetchAssets 里吞成 forbidden，社区版打开不会把 loader 打崩。
  // 参数必须与组件第一次 useQuery 逐字一致，否则 SSR 预取白取
  loader: () => fetchAssets(DEFAULT_LIST_PARAMS),
  component: AssetsPage,
})

function AssetsPage() {
  const { t } = useLanguage()
  const { user } = appRoute.useLoaderData()
  const assets = Route.useLoaderData()
  return (
    <section aria-label={t("asset.title")}>
      <AssetLedger initialAssets={assets} canManage={isManager(user?.role)} />
    </section>
  )
}
