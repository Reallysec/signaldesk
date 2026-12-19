// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * SLA 进度：旧页 sla-progress.tsx 的移植。四个节点（首响 / 首处 / 解决 / 关闭）
 * 各一条进度，完成变绿，过 80% 变黄，超时变红；暂停时给一行提示。
 * 外壳换成 solution-agents-3 的 `Frame stacked spacing="sm"`，进度条同负载网格那根。
 *
 * 「现在」必须来自 state，不能在渲染期直接调 Date.now()：渲染要求是纯函数，
 * 否则同一次渲染里的多个节点可能算到不同的「现在」。每分钟走一次，倒计时是活的。
 * 服务端渲染那一趟拿不到浏览器的时钟，初值用挂载 SLA 的时间，客户端挂载后
 * 立刻校正，避免水合错位。
 */

import { useEffect, useState } from "react"
import { PauseCircleIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { cn } from "@/lib/utils"
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"

import type { TicketSla } from "../../api"

const TICK_MS = 60_000

interface SlaLike extends TicketSla {
  attachedAt?: string | null
  firstHandleDue?: string | null
  firstHandleAt?: string | null
}

export function SlaProgress({ sla }: { sla: TicketSla | null }) {
  const { t } = useLanguage()
  const status = (sla ?? {}) as SlaLike
  const attachedAt = status.attachedAt ?? null

  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(id)
  }, [])

  if (!status.slaRuleName || !attachedAt) return null

  const nodes = [
    { key: "firstResponse", label: t("detail.slaFirstResponse"), due: status.firstResponseDue, done: status.firstResponseAt },
    { key: "firstHandle", label: t("detail.slaFirstHandle"), due: status.firstHandleDue, done: status.firstHandleAt },
    { key: "resolve", label: t("detail.slaResolve"), due: status.resolveDue, done: status.resolvedAt },
    { key: "close", label: t("detail.slaClose"), due: status.closeDue, done: status.closedAt },
  ].filter((node) => node.due)

  if (nodes.length === 0) return null

  const start = new Date(attachedAt).getTime()
  const clock = now ?? start

  return (
    <Frame stacked spacing="sm" className="w-full">
      <FrameHeader>
        <div className="flex min-w-0 flex-col gap-0.5">
          <FrameTitle>{t("detail.slaProgress")}</FrameTitle>
          <FrameDescription className="hidden truncate sm:block">{status.slaRuleName}</FrameDescription>
        </div>
      </FrameHeader>
      <FramePanel className="flex flex-col gap-3">
        {nodes.map((node) => {
          const end = new Date(node.due as string).getTime()
          const done = Boolean(node.done)
          const remaining = end - clock
          const overdue = !done && remaining <= 0
          const percent = done
            ? 100
            : Math.min(100, Math.max(0, Math.round(((clock - start) / (end - start)) * 100)))
          const label = done
            ? t("detail.slaDone")
            : overdue
              ? t("detail.slaOverdue", String(Math.round(Math.abs(remaining) / 60_000)))
              : remaining < 3_600_000
                ? t("detail.slaRemainMin", String(Math.round(remaining / 60_000)))
                : t("detail.slaRemainHour", String(Math.round(remaining / 3_600_000)))
          const tone = done
            ? "bg-emerald-500"
            : overdue
              ? "bg-destructive"
              : percent > 80
                ? "bg-amber-500"
                : "bg-primary"
          return (
            <div key={node.key} className="flex flex-col gap-1">
              <div className="flex w-full items-center justify-between text-xs">
                <span className={overdue ? "font-medium text-destructive" : "text-muted-foreground"}>
                  {node.label}
                </span>
                <span className={cn("tabular-nums", overdue ? "text-destructive" : "text-muted-foreground")}>
                  {label}
                </span>
              </div>
              {/* 同负载网格的 WipCell：h-1.5 的圆角条，不上 Progress 组件（它自带一条轨道） */}
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className={cn("h-full rounded-full transition-all", tone)}
                  style={{ width: `${percent}%` }}
                />
              </div>
            </div>
          )
        })}
        {status.pausedAt ? (
          <div className="flex items-center gap-1.5 text-xs font-medium text-amber-600">
            <PauseCircleIcon className="size-3.5" aria-hidden="true" />
            {t("detail.slaPaused")}
          </div>
        ) : null}
      </FramePanel>
    </Frame>
  )
}
