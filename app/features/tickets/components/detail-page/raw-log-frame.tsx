// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 原始日志：旧页 raw-log-section.tsx 的移植。把关联告警的 rawPayload（没有告警
 * 时退回工单自己的 rawPayload）展平成 key = value 的日志行，按关键词粗分
 * info / warn / error 三档着色，右上角一个过滤框。没有真实原始载荷（手工建单）
 * 就是空态，绝不用工单字段拼造假「日志」。
 * 外壳换成 solution-agents-3 的 `Frame stacked spacing="sm"`，行本身沿用旧页的
 * 等宽字体日志排版。
 */

import { useMemo, useState } from "react"
import { FileCodeIcon, SearchIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { cn } from "@/lib/utils"
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { DISPLAY_TIMEZONE } from "@/features/shared/date-time"

import type { RelatedAlert, TicketDetail } from "../../api"

type Level = "info" | "warn" | "error"

interface LogLine {
  time: string
  key: string
  value: string
  level: Level
}

/** 时分秒，跟 formatDateTime 同一个时区，免得服务端与浏览器算出两个字符串 */
function timeOf(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  return date.toLocaleTimeString("en-GB", {
    timeZone: DISPLAY_TIMEZONE,
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })
}

/** 将 JSON 对象展平为日志行，每行 = { time, key, value, level } */
function flatten(data: unknown, baseTime: string): LogLine[] {
  const lines: LogLine[] = []
  const time = timeOf(baseTime)

  function walk(node: unknown, prefix: string) {
    if (node === null || node === undefined) return
    if (typeof node !== "object") {
      const value = String(node)
      const combined = (prefix + value).toLowerCase()
      const level: Level = /error|critical|fail|breach/.test(combined)
        ? "error"
        : /warn|high|alert/.test(combined)
          ? "warn"
          : "info"
      // 用来源（告警 / 工单）的真实时间，不伪造递增时间戳：这是原始载荷，不是时序日志流
      lines.push({ time, key: prefix, value, level })
      return
    }
    if (Array.isArray(node)) {
      if (node.length === 0) return
      // 短数组直接合并为一行
      if (node.every((v) => typeof v !== "object")) {
        walk(node.join(", "), prefix)
        return
      }
      node.forEach((item, i) => walk(item, `${prefix}[${i}]`))
      return
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      walk(v, prefix ? `${prefix}.${k}` : k)
    }
  }

  walk(data, "")
  return lines
}

const LEVEL_BAR: Record<Level, string> = {
  info: "bg-primary",
  warn: "bg-amber-500",
  error: "bg-destructive",
}
const LEVEL_TEXT: Record<Level, string> = {
  info: "text-foreground",
  warn: "text-amber-600",
  error: "text-destructive",
}

export function RawLogFrame({
  alerts,
  ticket,
}: {
  alerts: RelatedAlert[]
  ticket: Pick<TicketDetail, "rawPayload" | "source" | "createdAt">
}) {
  const { t } = useLanguage()
  const [filter, setFilter] = useState("")

  const lines = useMemo(() => {
    const sources = alerts.map((alert) => ({ time: alert.alertTime, data: alert.rawPayload }))
    if (
      sources.length === 0 &&
      ticket.rawPayload &&
      typeof ticket.rawPayload === "object" &&
      Object.keys(ticket.rawPayload as object).length > 0
    ) {
      sources.push({ time: ticket.createdAt, data: ticket.rawPayload })
    }
    return sources.flatMap((src) => flatten(src.data, src.time))
  }, [alerts, ticket.rawPayload, ticket.createdAt])

  const needle = filter.trim().toLowerCase()
  const filtered = needle
    ? lines.filter(
        (line) =>
          line.key.toLowerCase().includes(needle) || line.value.toLowerCase().includes(needle)
      )
    : lines

  return (
    <Frame stacked spacing="sm" className="w-full">
      <FrameHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <FrameTitle className="flex items-center gap-2">
            <FileCodeIcon className="size-4 text-muted-foreground" aria-hidden />
            {t("detail.rawLogs")}
          </FrameTitle>
          <FrameDescription className="hidden truncate sm:block">
            {t("detail.rawLogsSummary", String(alerts.length), String(lines.length))}
          </FrameDescription>
        </div>
        <InputGroup className="w-full sm:w-56">
          <InputGroupAddon align="inline-start">
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            value={filter}
            placeholder={t("detail.filterLogs")}
            className="font-mono text-xs"
            onChange={(e) => setFilter(e.target.value)}
          />
        </InputGroup>
      </FrameHeader>

      <FramePanel className="p-0">
        {filtered.length === 0 ? (
          <p className="py-8 text-center text-xs text-muted-foreground">
            {needle ? t("detail.noMatch") : t("detail.noLogs")}
          </p>
        ) : (
          <div className="max-h-[480px] overflow-y-auto font-mono text-xs">
            {filtered.map((line, i) => (
              <div
                key={i}
                className="group flex items-start border-b border-border/40 py-1 transition-colors last:border-b-0 hover:bg-accent/50"
              >
                <div className="flex w-3 shrink-0 justify-center pt-1.5">
                  <div className={cn("h-3 w-0.5 rounded-full", LEVEL_BAR[line.level])} />
                </div>
                <div className="w-20 shrink-0 pt-0.5 text-muted-foreground tabular-nums select-none">
                  {line.time}
                </div>
                <div className="min-w-0 flex-1 pt-0.5 pr-4 break-all">
                  <span className="text-muted-foreground">{line.key}</span>
                  {line.key ? <span className="mx-1 text-muted-foreground">=</span> : null}
                  <span className={LEVEL_TEXT[line.level]}>{line.value}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </FramePanel>
    </Frame>
  )
}
