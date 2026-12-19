// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 四张 KPI 卡的取值。
 *
 * 模板那四张是 Unresolved / Overdue / Solved today / CSAT，配的是一套演示数据。
 * SignalDesk 是安全运营，后端能给的是工单存量、SLA 违约、告警未处置与严重度分布，
 * 满意度调查这条链路根本不存在，硬留一张 CSAT 卡只能填一个编的数。
 *
 * 卡片组件一行没改：它只是把这里返回的数组摊开渲染，所以换的是数据不是版式。
 */
import {
  ClockAlertIcon,
  InboxIcon,
  ShieldAlertIcon,
  TriangleAlertIcon,
} from "lucide-react"

import type { BadgeProps } from "@/components/reui/badge"

import {
  percentChange,
  type DashboardStats,
  type DashboardTrends,
} from "./api"
import {
  trendDownIcon,
  trendUpIcon,
  type QueueLoadItem,
  type TicketMetric,
} from "./components/data"

type Translate = (key: string, ...args: string[]) => string

/**
 * 徽章配色跟着箭头走，不跟着含义走。
 *
 * 这是模板定的规矩，这里照搬：一行四张卡，向下的箭头一律红、向上一律绿，读的人
 * 不用逐张回想「未处置降了是好事、解决量降了是坏事」。真正的好坏由卡片标题
 * 自己说明。
 */
const tone = (n: number): BadgeProps["variant"] =>
  n < 0 ? "destructive-light" : "success-light"

const arrow = (n: number) => (n < 0 ? trendDownIcon : trendUpIcon)

const percent = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(1)}%`

const share = (part: number, whole: number) =>
  whole === 0 ? "0%" : `${Math.round((part / whole) * 100)}%`

/**
 * 一个周期的显示名：1 天是「今天」，其余「近 N 天」。
 * 取自数据里的 period.days 而不是 URL：切换范围、新数据还没到的那一下，
 * 标签和数字永远出自同一份响应，不会出现「近 7 天」配着 30 天的数。
 */
export function rangeLabel(days: number, t: Translate): string {
  return days === 1 ? t("dashboard.range.today") : t("dashboard.range.lastDays", String(days))
}

export function dashboardMetrics(
  stats: DashboardStats | undefined,
  trends: DashboardTrends | undefined,
  t: Translate
): TicketMetric[] {
  const tickets = stats?.tickets
  const alerts = stats?.alerts
  const period = trends?.period
  const current = t("dashboard.current")
  const range = period ? rangeLabel(period.days, t) : ""
  const vsPrevious = period
    ? period.days === 1
      ? t("dashboard.vsYesterday")
      : t("dashboard.vsPreviousDays", String(period.days))
    : undefined

  // 对比只看后端截好的两段（等长、截到同一时刻）。上一周期为 0 或旧后端没回 period
  // 时不放徽章，而不是填一个 0% 假装持平
  const badge = (pick: (c: NonNullable<typeof period>["current"]) => number) => {
    if (!period) return undefined
    const delta = percentChange(pick(period.current), pick(period.previous))
    if (delta === null) return undefined
    // 持平不配箭头、不上色：一个绿色上箭头写着 0.0% 读起来像在涨
    if (delta === 0) {
      return { badge: percent(0), badgeIcon: undefined, variant: "secondary" as const, title: vsPrevious }
    }
    return {
      badge: percent(delta),
      badgeIcon: arrow(delta),
      variant: tone(delta),
      title: vsPrevious,
    }
  }
  const flow = (pick: (c: NonNullable<typeof period>["current"]) => number) =>
    period ? String(pick(period.current)) : "—"

  const noBadge = { badge: "", badgeIcon: undefined, variant: "secondary" as const }
  const criticalBadge = badge((c) => c.criticalAlerts)

  return [
    {
      // 存量：标「当前」，流量（这段时间新建了多少）放对比行，环比徽章跟着它
      title: t("dashboard.openTickets"),
      scope: current,
      valueBold: String(tickets?.open ?? 0),
      valueFaint: "",
      ...noBadge,
      description: t("dashboard.openTicketsDesc"),
      comparisonLabel: t("dashboard.createdIn", range),
      comparisonValue: flow((c) => c.ticketsCreated),
      comparisonBadge: badge((c) => c.ticketsCreated),
      icon: <InboxIcon aria-hidden="true" />,
    },
    {
      title: t("dashboard.slaBreached"),
      scope: current,
      valueBold: String(tickets?.breached ?? 0),
      valueFaint: "",
      ...noBadge,
      description: t("dashboard.slaBreachedDesc"),
      comparisonLabel: t("dashboard.shareOfOpen"),
      comparisonValue: share(tickets?.breached ?? 0, tickets?.open ?? 0),
      icon: <ClockAlertIcon aria-hidden="true" />,
    },
    {
      title: t("dashboard.unprocessedAlerts"),
      scope: current,
      valueBold: String(alerts?.unprocessed ?? 0),
      valueFaint: "",
      ...noBadge,
      description: t("dashboard.unprocessedAlertsDesc"),
      comparisonLabel: t("dashboard.receivedIn", range),
      comparisonValue: flow((c) => c.alertsReceived),
      comparisonBadge: badge((c) => c.alertsReceived),
      icon: <ShieldAlertIcon aria-hidden="true" />,
    },
    {
      // 这张本来就是流量：选定范围内接入的严重告警。此前显示的是建库以来的累计数，
      // 挪到对比行并写明「累计」，免得跟范围内的数混成一个
      title: t("dashboard.criticalAlerts"),
      scope: range || undefined,
      valueBold: flow((c) => c.criticalAlerts),
      valueFaint: "",
      // 逐个字段取，不整体展开：徽章对象里的 title 是悬停说明，展开会盖掉卡片标题
      badge: criticalBadge?.badge ?? noBadge.badge,
      badgeIcon: criticalBadge?.badgeIcon,
      variant: criticalBadge?.variant ?? noBadge.variant,
      badgeTitle: criticalBadge?.title,
      description: t("dashboard.criticalAlertsDesc"),
      comparisonLabel: t("dashboard.criticalAllTime"),
      comparisonValue: String(alerts?.bySeverity?.CRITICAL ?? 0),
      icon: <TriangleAlertIcon aria-hidden="true" />,
    },
  ]
}

/**
 * 未处置工单按状态的分布，喂给原来的 Queue Load 卡。
 *
 * 模板那张卡分的是四条队列（Technical / Billing / ...），SignalDesk 的工单没有
 * 队列这个维度，最接近的是状态：同样是把一个总数拆成几条、每条一个占比条。
 * 卡片的版式、色点、占比条、右侧徽章全部照旧，换的是行的含义。
 *
 * 徽章上的三档配色沿用模板自己的算法（占比三分之一以上算重、五分之一以上算次重），
 * 但文案改成占比本身：模板那三档写的是 SLA 状态，而一条状态里的工单是不是快
 * 违约跟它占多大比例没有关系，照抄文案会是一句看着专业的假话。
 */
const STATUS_COLOR: Record<string, string> = {
  NEW: "bg-sky-500",
  TRIAGE: "bg-indigo-500",
  IN_PROGRESS: "bg-violet-500",
  PENDING: "bg-cyan-500",
  REOPENED: "bg-amber-500",
}

export function statusLoad(
  stats: DashboardStats | undefined,
  t: Translate
): QueueLoadItem[] {
  const byStatus = stats?.tickets.byStatus ?? {}
  // 只列未结案的：已解决与已关闭不占人手，混进来会让「未处置」这张卡的总数
  // 跟上面 KPI 那张对不上
  const openStatuses = ["NEW", "TRIAGE", "IN_PROGRESS", "PENDING", "REOPENED"]
  const total = openStatuses.reduce((sum, key) => sum + (byStatus[key] ?? 0), 0)

  return openStatuses.map((status) => {
    const count = byStatus[status] ?? 0
    const percent = total === 0 ? 0 : Math.round((count / total) * 100)
    return {
      // queue 这个字段在卡片上直接当行标题渲染，所以放译名而不是枚举值。
      // 行的 React key 用的也是它，状态名在一次渲染内唯一，够用
      queue: t(`status.${status}`),
      label: t(`board.${statusDescKey(status)}`),
      count: String(count),
      share: percent,
      state:
        percent >= 33 ? "over_sla" : percent >= 20 ? "nearing_sla" : "within_sla",
      colorClassName: STATUS_COLOR[status] ?? "bg-muted-foreground",
    }
  })
}

function statusDescKey(status: string): string {
  switch (status) {
    case "NEW":
      return "newDesc"
    case "TRIAGE":
      return "triageDesc"
    case "IN_PROGRESS":
      return "inProgressDesc"
    case "PENDING":
      return "pendingDesc"
    default:
      return "reopenedDesc"
  }
}
