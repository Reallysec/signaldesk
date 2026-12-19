// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Reports → Export.
 *
 * The page header's action slot held the "Updated just now" freshness dot until
 * 2026-08-21, when the owner scoped that indicator to the Dashboard and asked
 * for an Export menu here instead. Reports answers "how did we do last month",
 * so an export is what a manager actually wants from a monthly view.
 *
 * 两个菜单项都是后端生成的 CSV：GET /api/dashboard/reports/monthly|weekly?format=csv，
 * 口径与页面上的指标卡、定时报告同一份 services/report-metrics.ts。模板原来在前端把
 * 演示种子序列化成 CSV，那两项（Agent scorecard / Monthly performance）后端没有
 * 对应导出，去掉；记分卡网格本身还在页面上，要导出人员维度的数据走团队页。
 */

import { useCallback, useState } from "react"

import { ChevronDownIcon, FileDownIcon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useLanguage } from "@/context/language-provider"

import { downloadReportCsv, type ReportType } from "../api"

export function ReportsExportMenu() {
  const { t } = useLanguage()
  const [busy, setBusy] = useState(false)

  const download = useCallback(
    async (type: ReportType) => {
      setBusy(true)
      try {
        const filename = await downloadReportCsv(type)
        toast.success(t("report.download"), { description: filename })
      } catch (error) {
        toast.error(t("report.genError"), {
          description: error instanceof Error ? error.message : undefined,
        })
      } finally {
        setBusy(false)
      }
    },
    [t]
  )

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          /* The dark primary button, not an outline one: the page header's
             action slot is "the dark primary button" on every page. */
          <Button type="button" disabled={busy}>
            <FileDownIcon aria-hidden="true" />
            {t("common.download")}
            <ChevronDownIcon aria-hidden="true" data-icon="inline-end" />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={() => download("monthly")}>
            <FileDownIcon aria-hidden="true" />
            {t("report.downloadMonthlyCsv")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => download("weekly")}>
            <FileDownIcon aria-hidden="true" />
            {t("report.downloadWeeklyCsv")}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
