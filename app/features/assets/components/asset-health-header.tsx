// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `solution-inventory-2` (components/stats-header.tsx).
 * Preview: https://reui.io/preview/base/solution-inventory-2
 *
 * 改了什么：
 *   1. 左格 Total Stock Value 换成在用率（在用 / 总数），右格 SKU 数换成资产数。
 *   2. 健康条按后端 ASSET_STATUSES 分段：在用 / 维护中 / 停用 / 已退役，block 是
 *      三段，这里跟枚举走四段；颜色表在 ../data.ts。
 *   3. 文案走 useLanguage()。
 *   4. 计数来自 GET /api/assets 带回的 summary（整本台账），不从当前页算。
 */
import { Frame, FramePanel } from "@/components/reui/frame"
import { Separator } from "@/components/ui/separator"
import { useLanguage } from "@/context/language-provider"

import { ASSET_STATUSES, type AssetSummary } from "../api"
import { STATUS_BAR_CLASS, statusLabelKey } from "../data"

export function AssetHealthHeader({ summary }: { summary: AssetSummary }) {
  const { t } = useLanguage()
  const total = summary.total
  const counts = ASSET_STATUSES.map((status) => ({
    status,
    count: summary.byStatus[status] ?? 0,
  }))
  const active = counts[0].count
  const activePct = total === 0 ? 0 : Math.round((active / total) * 100)

  return (
    <Frame dense className="w-full">
      <FramePanel>
        <div className="flex flex-col items-stretch sm:flex-row">
          {/* Left: active ratio */}
          <div className="flex shrink-0 flex-col justify-center sm:basis-1/3 sm:pe-6">
            <span className="text-muted-foreground text-xs">
              {t("asset.activeRatio")}
            </span>
            <span className="text-foreground mt-1 text-2xl font-semibold tabular-nums">
              {activePct}%
            </span>
          </div>

          <Separator orientation="vertical" className="hidden self-stretch sm:block" />

          {/* Right: asset count + segmented bar + legend */}
          <div className="flex flex-1 flex-col justify-center gap-2 sm:ps-6">
            <div>
              <span className="text-foreground text-xl font-semibold tabular-nums">
                {total}
              </span>{" "}
              <span className="text-muted-foreground text-xs">
                {t("asset.countUnit")}
              </span>
            </div>

            <div
              className="bg-muted flex h-1.5 w-full items-center gap-0.5 overflow-hidden rounded-full"
              role="img"
              aria-label={counts
                .map((c) => `${t(statusLabelKey(c.status))} ${c.count}`)
                .join(", ")}
            >
              {counts.map((c) => (
                <span
                  key={c.status}
                  className={`h-full ${STATUS_BAR_CLASS[c.status]}`}
                  style={{ width: `${total === 0 ? 0 : (c.count / total) * 100}%` }}
                />
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs">
              {counts.map((c) => (
                <div
                  key={c.status}
                  className="text-muted-foreground inline-flex items-center gap-1.5"
                >
                  <span
                    className={`inline-block size-2 rounded-full ${STATUS_BAR_CLASS[c.status]}`}
                    aria-hidden="true"
                  />
                  <span>
                    {t(statusLabelKey(c.status))}:{" "}
                    <span className="text-foreground font-semibold tabular-nums">
                      {c.count}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </FramePanel>
    </Frame>
  )
}
