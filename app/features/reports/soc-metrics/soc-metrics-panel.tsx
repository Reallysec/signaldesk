// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 报表页「SOC 指标」视图：MTTA / MTTR、误报率、建单率、AI 与人工一致率、调查抽检、处置误封，
 * 以及结案码分布、按告警来源 / 规则的告警量。
 *
 * 外壳与审计视图同一款：Frame 卡头左标题、右侧放时间窗 + 导出 + 视图切换器。
 * 指标卡沿用概览页 OperationalMetrics 的 `Frame dense` + 小标题 + 大数字，不画走势
 * （后端只给区间汇总，没有逐日序列，不编数据）。
 * 分母为 0 的比率后端给 null，这里显示「暂无数据」，不显示 0%。
 */
import { useState, type ReactNode } from "react"
import { FileDownIcon, ShieldCheckIcon } from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Frame, FrameHeader, FramePanel, FrameTitle, FrameDescription } from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { formatDate, useDateLocale } from "@/features/shared/date-time"

import { formatAvgMinutes } from "../components/data"
import {
  DEFAULT_SOC_RANGE,
  SOC_METRICS_RANGES,
  downloadSocMetricsCsv,
  useSocMetrics,
  type SocAlertGroup,
  type SocMetrics,
  type SocMetricsRange,
} from "./api"

function isRange(v: unknown): v is SocMetricsRange {
  return (SOC_METRICS_RANGES as readonly number[]).includes(Number(v))
}

export function SocMetricsPanel({
  initialData,
  viewToggle,
}: {
  initialData?: SocMetrics
  viewToggle: ReactNode
}) {
  const { t } = useLanguage()
  const dateLocale = useDateLocale()
  const [days, setDays] = useState<SocMetricsRange>(DEFAULT_SOC_RANGE)
  const [busy, setBusy] = useState(false)
  const { data, isLoading, isError } = useSocMetrics(days, initialData)

  const noData = t("common.noData")
  const pctText = (v: number | null | undefined) => (v === null || v === undefined ? noData : `${v.toFixed(1)}%`)
  const minText = (v: number | null | undefined) => (v === null || v === undefined ? noData : formatAvgMinutes(v, t))

  async function exportCsv() {
    setBusy(true)
    try {
      const filename = await downloadSocMetricsCsv(days)
      toast.success(t("report.download"), { description: filename })
    } catch (error) {
      toast.error(t("report.genError"), { description: error instanceof Error ? error.message : undefined })
    } finally {
      setBusy(false)
    }
  }

  const period = data
    ? `${formatDate(data.period.start, dateLocale)} – ${formatDate(data.period.end, dateLocale)}`
    : ""

  const kpis: Array<{ id: string; title: string; value: string; hint: string }> = data
    ? [
        {
          id: "mtta",
          title: t("socMetrics.mtta"),
          value: minText(data.tickets.mttaMinutes),
          hint: t("socMetrics.medianHint", minText(data.tickets.mttaMedianMinutes)),
        },
        {
          id: "mttr",
          title: t("socMetrics.mttr"),
          value: minText(data.tickets.mttrMinutes),
          hint: t("socMetrics.medianHint", minText(data.tickets.mttrMedianMinutes)),
        },
        {
          id: "fp",
          title: t("socMetrics.falsePositiveRate"),
          value: pctText(data.tickets.falsePositiveRate),
          hint: t("socMetrics.closedHint", String(data.tickets.closed)),
        },
        {
          id: "ticket-rate",
          title: t("socMetrics.ticketRate"),
          value: pctText(data.alerts.ticketRate),
          hint: t("socMetrics.alertsHint", String(data.alerts.withTicket), String(data.alerts.total)),
        },
        {
          id: "ai-agree",
          title: t("socMetrics.aiAgreement"),
          value: pctText(data.ai.agreementRate),
          hint: t(
            "socMetrics.aiAgreementHint",
            String(data.ai.agree),
            String(data.ai.agree + data.ai.disagree + data.ai.undetermined)
          ),
        },
        {
          id: "review",
          title: t("socMetrics.reviewCorrect"),
          value: pctText(data.ai.reviews.correctRate),
          hint: t("socMetrics.reviewHint", String(data.ai.reviews.correct), String(data.ai.reviews.total)),
        },
        {
          id: "misblock",
          title: t("socMetrics.misblockRate"),
          value: pctText(data.actions.misblockRate),
          hint: t("socMetrics.misblockHint", String(data.actions.rolledBackEarly), String(data.actions.executedWithTtl)),
        },
        {
          id: "rejected",
          title: t("socMetrics.actionsRejected"),
          value: String(data.actions.rejected),
          hint: t("socMetrics.actionsRejectedHint", String(data.actions.expired), String(data.actions.total)),
        },
      ]
    : []

  const closureEntries = data
    ? Object.entries(data.tickets.byClosureCode).sort((a, b) => b[1] - a[1])
    : []

  return (
    <div className="flex flex-col gap-5">
      <Frame dense variant="default" spacing="sm" className="w-full">
        <FrameHeader className="flex-row flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <FrameTitle className="flex items-center gap-2 text-balance">
              <ShieldCheckIcon className="size-4 text-muted-foreground" aria-hidden />
              {t("socMetrics.title")}
            </FrameTitle>
            <FrameDescription>{period || t("socMetrics.desc")}</FrameDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={String(days)} onValueChange={(v) => isRange(v) && setDays(Number(v) as SocMetricsRange)}>
              <SelectTrigger className="w-36" aria-label={t("socMetrics.range")}>
                <SelectValue>{t("socMetrics.lastDays", String(days))}</SelectValue>
              </SelectTrigger>
              <SelectContent align="end">
                <SelectGroup>
                  {SOC_METRICS_RANGES.map((d) => (
                    <SelectItem key={d} value={String(d)}>
                      {t("socMetrics.lastDays", String(d))}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <Button type="button" variant="outline" disabled={busy || !data} onClick={exportCsv}>
              <FileDownIcon aria-hidden="true" />
              {t("socMetrics.exportCsv")}
            </Button>
            {viewToggle}
          </div>
        </FrameHeader>
        <FramePanel>
          {isLoading ? (
            <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
          ) : isError || !data ? (
            <p className="text-sm text-destructive">{t("common.loadError")}</p>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {kpis.map((k) => (
                <div key={k.id} className="flex flex-col gap-1 rounded-lg border p-3">
                  <span className="text-xs text-muted-foreground">{k.title}</span>
                  <span className="text-xl font-semibold tracking-tight">{k.value}</span>
                  <span className="text-xs text-muted-foreground">{k.hint}</span>
                </div>
              ))}
            </div>
          )}
        </FramePanel>
      </Frame>

      {data ? (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Frame dense spacing="sm" className="w-full">
            <FrameHeader>
              <FrameTitle>{t("socMetrics.closureCodes")}</FrameTitle>
            </FrameHeader>
            <FramePanel className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("closure.code")}</TableHead>
                    <TableHead className="text-right">{t("socMetrics.count")}</TableHead>
                    <TableHead className="text-right">{t("socMetrics.share")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {closureEntries.length === 0 ? (
                    <EmptyRow cols={3} text={noData} />
                  ) : (
                    closureEntries.map(([code, n]) => (
                      <TableRow key={code}>
                        <TableCell>
                          {code === "UNSET" ? t("socMetrics.unset") : t(`closure.codes.${code}`, code)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{n}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {data.tickets.closed > 0 ? `${((n / data.tickets.closed) * 100).toFixed(1)}%` : noData}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </FramePanel>
          </Frame>

          <Frame dense spacing="sm" className="w-full">
            <FrameHeader>
              <FrameTitle>{t("socMetrics.aiTitle")}</FrameTitle>
            </FrameHeader>
            <FramePanel className="p-0">
              <Table>
                <TableBody>
                  <StatRow label={t("socMetrics.aiJudged")} value={data.ai.judged} />
                  <StatRow label={t("socMetrics.aiAgree")} value={data.ai.agree} />
                  <StatRow label={t("socMetrics.aiDisagree")} value={data.ai.disagree} />
                  <StatRow label={t("socMetrics.aiUndetermined")} value={data.ai.undetermined} />
                  <StatRow label={t("socMetrics.aiNotComparable")} value={data.ai.notComparable} />
                  <StatRow label={t("socMetrics.reviewTotal")} value={data.ai.reviews.total} />
                  <StatRow
                    label={t("socMetrics.reviewBreakdown")}
                    value={`${data.ai.reviews.correct} / ${data.ai.reviews.partial} / ${data.ai.reviews.wrong}`}
                  />
                  <StatRow label={t("socMetrics.actionsTotal")} value={data.actions.total} />
                  <StatRow label={t("socMetrics.actionsShadow")} value={data.actions.shadow} />
                  <StatRow label={t("socMetrics.actionsExecuted")} value={data.actions.executed} />
                  <StatRow label={t("socMetrics.actionsRolledBack")} value={data.actions.rolledBack} />
                  <StatRow label={t("socMetrics.actionsManualRevoked")} value={data.actions.manualRevoked} />
                </TableBody>
              </Table>
            </FramePanel>
          </Frame>

          <AlertGroupTable title={t("socMetrics.bySource")} keyLabel={t("socMetrics.source")} rows={data.alerts.bySource} />
          <AlertGroupTable title={t("socMetrics.byRule")} keyLabel={t("socMetrics.rule")} rows={data.alerts.byRule} />
        </div>
      ) : null}
    </div>
  )
}

function StatRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <TableRow>
      <TableCell className="text-muted-foreground">{label}</TableCell>
      <TableCell className="text-right tabular-nums">{value}</TableCell>
    </TableRow>
  )
}

function EmptyRow({ cols, text }: { cols: number; text: string }) {
  return (
    <TableRow>
      <TableCell colSpan={cols} className="text-center text-muted-foreground">
        {text}
      </TableCell>
    </TableRow>
  )
}

function AlertGroupTable({ title, keyLabel, rows }: { title: string; keyLabel: string; rows: SocAlertGroup[] }) {
  const { t } = useLanguage()
  const noData = t("common.noData")
  return (
    <Frame dense spacing="sm" className="w-full">
      <FrameHeader>
        <FrameTitle>{title}</FrameTitle>
      </FrameHeader>
      <FramePanel className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{keyLabel}</TableHead>
              <TableHead className="text-right">{t("socMetrics.alerts")}</TableHead>
              <TableHead className="text-right">{t("socMetrics.ticketRate")}</TableHead>
              <TableHead className="text-right">{t("socMetrics.falsePositive")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <EmptyRow cols={4} text={noData} />
            ) : (
              rows.map((r) => (
                <TableRow key={r.key || "__none__"}>
                  <TableCell className="max-w-64 truncate" title={r.key}>
                    {r.key || <span className="text-muted-foreground">{t("socMetrics.unnamed")}</span>}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{r.total}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {r.total > 0 ? `${((r.withTicket / r.total) * 100).toFixed(1)}%` : noData}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{r.falsePositive}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </FramePanel>
    </Frame>
  )
}
