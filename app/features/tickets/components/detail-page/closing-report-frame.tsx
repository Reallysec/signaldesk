// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * AI 结案报告：旧页 closing-report.tsx 的移植。仅在已解决 / 已关闭时出现。
 * 点一下让 AI 基于工单全过程生成结构化报告草稿，分析师改完一键存为评论归档。
 * 外壳换成 solution-agents-3 的 `Frame stacked spacing="sm"`。
 */

import { useState } from "react"
import { FileTextIcon, RefreshCwIcon, SaveIcon, SparklesIcon } from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"

import { useAddComment, useClosingReport } from "../../api"
import { CustomerVisibleBadge } from "../detail/comments-panel"

export function ClosingReportFrame({ ticketId, status }: { ticketId: string; status: string }) {
  const { t } = useLanguage()
  const generate = useClosingReport(ticketId)
  const addComment = useAddComment(ticketId)
  const [content, setContent] = useState("")
  const [generated, setGenerated] = useState(false)
  // AI 写的报告默认存成内部评论：对外的话报单人在门户里直接看得到，是否发给客户由人决定
  const [customerVisible, setCustomerVisible] = useState(false)

  // 仅在已解决 / 关闭时展示
  if (status !== "RESOLVED" && status !== "CLOSED") return null

  function run() {
    generate.mutate(undefined, {
      onSuccess: (data) => {
        setContent(data?.content ?? "")
        setGenerated(true)
      },
      onError: (e) =>
        toast.error(t("detail.reportFailed"), {
          description: e instanceof Error ? e.message : undefined,
        }),
    })
  }

  function save() {
    addComment.mutate(
      { content: content.trim(), isInternal: !customerVisible, mentions: [] },
      {
        onSuccess: () => {
          toast.success(t("detail.reportSaved"))
          setGenerated(false)
          setContent("")
        },
        onError: (e) => toast.error(e instanceof Error ? e.message : t("detail.reportFailed")),
      }
    )
  }

  return (
    <Frame stacked spacing="sm" className="w-full">
      <FrameHeader className="flex-row items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <FrameTitle className="flex items-center gap-2">
            <FileTextIcon className="size-4 text-muted-foreground" aria-hidden />
            {t("detail.reportTitle")}
          </FrameTitle>
          {!generated ? (
            <FrameDescription className="hidden truncate sm:block">
              {t("detail.reportHint")}
            </FrameDescription>
          ) : null}
        </div>
        <Button
          type="button"
          size="default"
          variant={generated ? "outline" : "default"}
          disabled={generate.isPending}
          onClick={run}
        >
          {generated ? (
            <RefreshCwIcon className={generate.isPending ? "animate-spin" : undefined} aria-hidden />
          ) : (
            <SparklesIcon className={generate.isPending ? "animate-pulse" : undefined} aria-hidden />
          )}
          {generate.isPending
            ? t("detail.reportGenerating")
            : generated
              ? t("detail.reportRegenerate")
              : t("detail.reportBtn")}
        </Button>
      </FrameHeader>

      {generated ? (
        <FramePanel className="flex flex-col gap-3">
          <Textarea
            value={content}
            rows={16}
            className="min-h-80 font-mono text-xs leading-relaxed"
            onChange={(e) => setContent(e.target.value)}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Switch
                id="report-customer-visible"
                checked={customerVisible}
                onCheckedChange={(checked) => setCustomerVisible(checked === true)}
              />
              <Label htmlFor="report-customer-visible" className="cursor-pointer text-sm text-muted-foreground">
                {t("detail.reportCustomerVisible")}
              </Label>
              {customerVisible ? <CustomerVisibleBadge hint /> : null}
            </div>
            <Button
              type="button"
              size="default"
              disabled={addComment.isPending || !content.trim()}
              onClick={save}
            >
              <SaveIcon aria-hidden />
              {t("detail.reportSaveComment")}
            </Button>
          </div>
        </FramePanel>
      ) : null}
    </Frame>
  )
}
