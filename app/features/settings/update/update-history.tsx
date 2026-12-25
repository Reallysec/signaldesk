// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 更新记录：最近三次更新，最近一次默认展开。还没有记录时（全新安装，或刚升级到带此功能的
 * 版本）改为显示最近三个版本的说明，不显示时间和结果。
 */
import type { ReactNode } from "react"
import { ArrowUpRightIcon, ChevronRightIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import { Frame, FrameFooter, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
import { buttonVariants } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"
import { cn } from "@/lib/utils"

import { useUpdateHistory, type UpdateRecord } from "./api"
import { ReleaseNotes } from "./release-notes"

const RELEASES_URL = "https://github.com/Reallysec/signaldesk/releases"

const RESULT_BADGE = {
  SUCCESS: "success-light",
  FAILED: "destructive-light",
  ROLLED_BACK: "warning-light",
} as const

function Row({ open, header, children }: { open: boolean; header: ReactNode; children: ReactNode }) {
  return (
    <FramePanel className="p-0">
      <Collapsible defaultOpen={open}>
        <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 px-4 py-3 text-start text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <ChevronRightIcon
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90"
          />
          {header}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="flex flex-col gap-4 border-t px-4 py-4">{children}</div>
        </CollapsibleContent>
      </Collapsible>
    </FramePanel>
  )
}

function RecordDetail({ record }: { record: UpdateRecord }) {
  const { t } = useLanguage()
  const facts: Array<[string, string | null]> = [
    [t("settings.update.operator"), record.operator],
    [t("settings.update.method"), record.method ? t(`settings.update.method.${record.method}`) : null],
    [t("settings.update.stillRunning"), record.result === "SUCCESS" ? null : record.running],
    [t("settings.update.reason"), record.message],
  ]
  const shown = facts.filter(([, value]) => value)
  return (
    <>
      {shown.length ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          {shown.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 break-words">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {/* 手动回滚到旧版本，没有「新增内容」可列，不是没取到 */}
      {record.result === "ROLLED_BACK" && !record.notes.length ? null : (
        <ReleaseNotes notes={record.notes} />
      )}
    </>
  )
}

export function UpdateHistory() {
  const { t } = useLanguage()
  const dateLocale = useDateLocale()
  const { data, isError } = useUpdateHistory()
  const records = data?.records ?? []

  return (
    <Frame dense className="w-full" data-testid="update-history">
      <FrameHeader>
        <FrameTitle>{t("settings.update.history")}</FrameTitle>
      </FrameHeader>
      {!data ? (
        <FramePanel>
          <p className="text-sm text-muted-foreground">
            {isError ? t("settings.update.historyError") : t("common.loading")}
          </p>
        </FramePanel>
      ) : records.length ? (
        records.map((r, i) => (
          <Row
            key={r.id}
            open={i === 0}
            header={
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-mono font-medium">
                  {r.from ? `${r.from} → ${r.to}` : r.to}
                </span>
                <span className="text-xs text-muted-foreground">
                  {formatDateTime(r.finishedAt, dateLocale)}
                </span>
                <Badge variant={RESULT_BADGE[r.result]} size="default" className="ms-auto">
                  {t(`settings.update.result.${r.result}`)}
                </Badge>
              </span>
            }
          >
            <RecordDetail record={r} />
          </Row>
        ))
      ) : data.recent.length ? (
        data.recent.map((n, i) => (
          <Row
            key={n.version}
            open={i === 0}
            header={<span className="font-mono font-medium">{n.version}</span>}
          >
            <ReleaseNotes notes={[n]} />
          </Row>
        ))
      ) : (
        <FramePanel>
          <ReleaseNotes notes={[]} />
        </FramePanel>
      )}
      <FrameFooter className="flex flex-row justify-end">
        <a
          href={RELEASES_URL}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(buttonVariants({ variant: "outline", size: "default" }))}
        >
          {t("settings.update.viewAll")}
          <ArrowUpRightIcon aria-hidden="true" />
        </a>
      </FrameFooter>
    </Frame>
  )
}
