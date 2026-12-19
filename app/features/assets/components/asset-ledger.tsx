// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `solution-inventory-2` (components/stock-ledger.tsx).
 * Preview: https://reui.io/preview/base/solution-inventory-2
 *
 * 改了什么：KPI 行与健康条吃后端随列表带回的 `summary`（整本台账的计数，不受
 * 筛选影响），这里订阅默认参数那一页拿它：跟网格第一次 useQuery 同一个 key，
 * 翻页后网格换 key 了，这份 summary 也不会变。402 / 403 时 KPI 与健康条不渲染，
 * 只留网格那张降级 Alert。`@container` 保留：block 的 `@` 变体靠它解析。
 * ponytail: 在非默认页增删资产会多打一次默认页请求（两个 key 都失效），
 * 要省就把列表状态提到这层。
 */
import { useLanguage } from "@/context/language-provider"
import { PageHeader } from "@/features/shared/page-header"

import { DEFAULT_LIST_PARAMS, useAssets, type AssetListResult } from "../api"
import { AssetHealthHeader } from "./asset-health-header"
import { AssetLedgerGrid } from "./asset-ledger-grid"
import { AssetMetricsRow } from "./asset-metrics-row"

export function AssetLedger({
  initialAssets,
  canManage,
}: {
  initialAssets?: AssetListResult
  canManage: boolean
}) {
  const { t } = useLanguage()
  const { data } = useAssets(DEFAULT_LIST_PARAMS, initialAssets)
  const summary = data?.summary ?? null

  return (
    <div className="@container mx-auto flex w-full max-w-7xl flex-col gap-6">
      <PageHeader page={t("asset.title")} description={t("asset.subtitle")} />
      {summary ? (
        <div className="flex flex-col gap-4">
          <AssetMetricsRow summary={summary} />
          <AssetHealthHeader summary={summary} />
        </div>
      ) : null}
      <AssetLedgerGrid initialAssets={initialAssets} canManage={canManage} />
    </div>
  )
}
