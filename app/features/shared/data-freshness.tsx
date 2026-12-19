// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * How fresh the dashboard is.
 *
 * This sits where a page's primary button would go. On the owner's direction
 * every page header except the Tickets board carries information rather than
 * an action: each create action already has a home inside the card it belongs
 * to, and a second copy in the header would be the same button twice.
 *
 * It is the one fact about a page that no card shows. Every card answers "how
 * is the desk doing"; none answers "is this current?" — which is the first
 * thing you need to know before trusting any of them.
 *
 * 「多久前」取自仪表盘 stats query 的 dataUpdatedAt，不是模板那个 0~59 循环的
 * 假计时器：SSE 事件或 staleTime 到期触发回源时它会真的归零。
 * 「现在」放 state、挂载后才起（同 sla-progress 的规则）：SSR 拿不到浏览器时钟，
 * 先渲染不带时间的占位，避免水合错位。
 */

import { useEffect, useState } from "react"

import { useLanguage } from "@/context/language-provider"
import { cn } from "@/lib/utils"
import { useDashboardStats, type DashboardStats } from "@/features/dashboard/api"

/** How often the desk refreshes. Quoted in the tooltip, and it drives the stale threshold. */
const REFRESH_SECONDS = 60

export function DataFreshness({ initialStats }: { initialStats?: DashboardStats }) {
  const { t } = useLanguage()
  // 传 initialData 是为了和指标卡共用同一条 query 的初始值：这里先于指标卡挂载，
  // 若不带 initialData，query 会被建成空的，指标卡那份 initialData 就落不进去。
  const { dataUpdatedAt } = useDashboardStats(initialStats)

  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  const seconds = now && dataUpdatedAt ? Math.max(0, Math.floor((now - dataUpdatedAt) / 1000)) : null
  const stale = seconds !== null && seconds > REFRESH_SECONDS - 10

  return (
    <div
      className="flex items-center gap-2 text-sm text-muted-foreground"
      title={t("dashboard.freshnessHint")}
    >
      <span className="relative flex size-2 shrink-0" aria-hidden="true">
        <span
          className={cn(
            "absolute inline-flex size-full animate-ping rounded-full opacity-60",
            stale ? "bg-warning" : "bg-success"
          )}
        />
        <span
          className={cn(
            "relative inline-flex size-2 rounded-full",
            stale ? "bg-warning" : "bg-success"
          )}
        />
      </span>
      <span className="whitespace-nowrap">
        {t("dashboard.updatedAt")}{" "}
        <span className="font-medium text-foreground tabular-nums">
          {seconds === null ? "…" : relative(seconds, t)}
        </span>
      </span>
    </div>
  )
}

function relative(seconds: number, t: (key: string, ...args: string[]) => string): string {
  if (seconds < 10) return t("notification.justNow")
  if (seconds < 60) return t("dashboard.secondsAgo", String(seconds))
  return t("notification.minutesAgo", String(Math.floor(seconds / 60)))
}
