// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * AI 分析面板：旧页 ai Tab 的移植。有摘要就渲染 Markdown（与知识库同一套映射），
 * 没有就给一个「开始分析」的空态；分析中显示脉动图标。结果落在 ticket.aiSummary
 * 上，mutation 成功后详情回源即可，不用本地再存一份。
 */

import { SparklesIcon } from "lucide-react"
import Markdown from "react-markdown"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"
import { MARKDOWN_COMPONENTS } from "@/features/shared/markdown"

import { useAiAnalyze } from "../../api"
import { PanelEmpty, Section } from "./section"

export function AiPanel({
  ticketId,
  summary,
  generatedAt,
  frame,
}: {
  ticketId: string
  summary: string | null
  generatedAt: string | null
  /** 详情页用：渲染成 Frame 卡片 */
  frame?: boolean
}) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()
  const analyze = useAiAnalyze(ticketId)

  function run() {
    analyze.mutate(undefined, {
      onSuccess: (data) =>
        toast.success(t("detail.aiSuccess"), {
          description: data ? `${data.model} · ${data.tokensUsed} tokens · ${data.durationMs}ms` : undefined,
        }),
      onError: (e) =>
        toast.error(t("detail.aiFailed"), {
          description: e instanceof Error ? e.message : undefined,
        }),
    })
  }

  const action = (
    <Button type="button" size="default" variant="outline" disabled={analyze.isPending} onClick={run}>
      <SparklesIcon aria-hidden className={analyze.isPending ? "animate-pulse" : undefined} />
      {analyze.isPending
        ? t("detail.aiAnalyzing")
        : summary
          ? t("detail.aiReanalyze")
          : t("detail.aiStart")}
    </Button>
  )

  return (
    <Section frame={frame} label={t("detail.aiTitle")} action={action}>
      {analyze.isPending ? (
        <div className="flex flex-col items-center gap-2 py-8 text-muted-foreground">
          <SparklesIcon className="size-8 animate-pulse text-primary" aria-hidden />
          <p className="text-sm">{t("detail.aiLoading")}</p>
        </div>
      ) : summary ? (
        <div className="flex flex-col gap-3">
          {generatedAt ? (
            <p className="text-xs text-muted-foreground">
              {formatDateTime(generatedAt, dateLocale)}
            </p>
          ) : null}
          <div className="flex flex-col gap-3">
            <Markdown components={MARKDOWN_COMPONENTS}>{summary}</Markdown>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          <PanelEmpty>{t("detail.aiEmpty")}</PanelEmpty>
          <p className="text-xs text-muted-foreground">{t("detail.aiEmptyHint")}</p>
        </div>
      )}
    </Section>
  )
}
