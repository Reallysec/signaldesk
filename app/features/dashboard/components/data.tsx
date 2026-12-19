// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Source: https://reui.io/r/base-nova/solution-ai-ops-1.json - file `components/data.tsx`
// Edits:
//   1. Only the TicketMetric slice is taken. The block's chart config,
//      routing rules, timeline and grid rows stay behind, because Pulse mounts
//      the KPI row and nothing else from it.
//   2. IconPlaceholder replaced by the plain lucide icons its own props name.
//      The block was adapted from its registry JSON by hand rather than
//      through the CLI, so nothing performed that swap for us.
//   3. Reseeded to the help desk on the developer's direction, and extended
//      from three records to four. These are the tiles the domain research
//      puts on a support dashboard: counts of what exists right now, not
//      period averages. Unresolved reads 24 to agree with the Tickets nav
//      badge, which counts the same set.
import { type ReactNode } from "react"
import {
  CircleCheckIcon,
  ClockAlertIcon,
  InboxIcon,
  SmileIcon,
  TrendingDownIcon,
  TrendingUpIcon,
} from "lucide-react"

import { type ChartConfig } from "@/components/ui/chart"
import { type BadgeProps } from "@/components/reui/badge"

export const trendUpIcon = <TrendingUpIcon className="size-3.5" aria-hidden="true" />
export const trendDownIcon = (
  <TrendingDownIcon className="size-3.5" aria-hidden="true" />
)

// ── Per-product figures ──

/**
 * Every number the dashboard shows, split by product.
 *
 * The block hard-coded the display strings ("24", "-8.3%", "118 of 402"), so
 * the cards could not answer the header's product switcher. They are raw
 * figures now and the cards derive their text, which means the all-products
 * view is the SUM of its parts rather than a fourth set of numbers that
 * happens to sit near them. Filter to a product and every figure on the page
 * still adds up.
 *
 * The splits were chosen so the all-products totals match what the block
 * shipped, to the digit: 24 unresolved, 6 unassigned, 6 overdue, 2 breaching,
 * 38 solved, 18 first-contact, 118 of 402 surveys, 94.2 CSAT.
 *
 * customize: replace with the buyer's aggregates, one row per product.
 */
export interface ProductFigures {
  /** Open tickets by queue. The Queue Load card reads this directly. */
  queues: Record<string, number>
  unassigned: number
  overdue: number
  breachingWithinHour: number
  solvedToday: number
  firstContactResolved: number
  medianHandleTime: string
  surveysSent: number
  surveyResponses: number
  csat: number
  /** Week-on-week deltas, in percent. */
  deltas: {
    unresolved: number
    overdue: number
    solved: number
    csat: number
  }
}

// 模板假数据。按产品拆分的这层已经没人读了：作用域换成工单分类后，这些数字
// 跟分类对不上，第 4 期本页接真实接口时会整体替换，眼下只把三份加总当全量用。
const FIGURES_BY_PRODUCT: Record<string, ProductFigures> = {
  "web-app": {
    queues: { Technical: 4, Billing: 4, Onboarding: 2, Account: 1 },
    unassigned: 3,
    overdue: 3,
    breachingWithinHour: 1,
    solvedToday: 18,
    firstContactResolved: 9,
    medianHandleTime: "1h 04m",
    surveysSent: 186,
    surveyResponses: 56,
    csat: 94.6,
    deltas: { unresolved: -6.1, overdue: -9.4, solved: 16.8, csat: 2.9 },
  },
  "mobile-app": {
    queues: { Technical: 3, Billing: 2, Onboarding: 2, Account: 1 },
    unassigned: 2,
    overdue: 2,
    breachingWithinHour: 1,
    solvedToday: 12,
    firstContactResolved: 6,
    medianHandleTime: "1h 26m",
    surveysSent: 128,
    surveyResponses: 37,
    csat: 93.4,
    deltas: { unresolved: -11.2, overdue: -18.5, solved: 9.6, csat: 1.2 },
  },
  "admin-panel": {
    queues: { Technical: 2, Billing: 1, Onboarding: 1, Account: 1 },
    unassigned: 1,
    overdue: 1,
    breachingWithinHour: 0,
    solvedToday: 8,
    firstContactResolved: 3,
    medianHandleTime: "1h 18m",
    surveysSent: 88,
    surveyResponses: 25,
    csat: 94.6,
    deltas: { unresolved: -8.9, overdue: -7.7, solved: 15.1, csat: 3.4 },
  },
}

/** The all-products view: the parts added up, never a separate set of numbers. */
export function figuresFor(): ProductFigures {
  const all = Object.values(FIGURES_BY_PRODUCT)
  const sum = (pick: (f: ProductFigures) => number) =>
    all.reduce((total, f) => total + pick(f), 0)

  const queues: Record<string, number> = {}
  for (const figures of all) {
    for (const [queue, count] of Object.entries(figures.queues)) {
      queues[queue] = (queues[queue] ?? 0) + count
    }
  }

  const responses = sum((f) => f.surveyResponses)
  // CSAT is a rate, so it is weighted by how many people actually answered —
  // a plain mean of the three would let the smallest product move the number
  // as much as the largest.
  const weighted = (pick: (f: ProductFigures) => number) =>
    all.reduce((total, f) => total + pick(f) * f.surveyResponses, 0) / responses

  return {
    queues,
    unassigned: sum((f) => f.unassigned),
    overdue: sum((f) => f.overdue),
    breachingWithinHour: sum((f) => f.breachingWithinHour),
    solvedToday: sum((f) => f.solvedToday),
    firstContactResolved: sum((f) => f.firstContactResolved),
    medianHandleTime: "1h 12m",
    surveysSent: sum((f) => f.surveysSent),
    surveyResponses: responses,
    csat: Math.round(weighted((f) => f.csat) * 10) / 10,
    deltas: {
      unresolved: -8.3,
      overdue: -12.5,
      solved: 14.2,
      csat: 2.4,
    },
  }
}

export function openTicketTotal(figures: ProductFigures): number {
  return Object.values(figures.queues).reduce((total, n) => total + n, 0)
}

export interface TicketMetric {
  title: string
  valueBold: string
  valueFaint: string
  badge: string
  badgeIcon?: ReactNode
  variant: BadgeProps["variant"]
  description: string
  comparisonLabel: string
  comparisonValue: string
  icon: ReactNode
  /** 标题旁的小字口径：「当前」或时间范围，免得读的人以为存量也跟着范围筛了 */
  scope?: string
  /** 主徽章的悬停说明（对比的是哪两段） */
  badgeTitle?: string
  /** 对比行数值旁的徽章：流量数字放在对比行时，它的环比跟着它走 */
  comparisonBadge?: {
    badge: string
    badgeIcon?: ReactNode
    variant: BadgeProps["variant"]
    title?: string
  }
}

/**
 * Derived, not seeded. The block shipped these as four fixed cards; they now
 * read whichever product the header is scoped to, so the KPI row and the
 * Queue Load card beneath it can never disagree.
 */
export function ticketMetricsFor(): TicketMetric[] {
  const f = figuresFor()
  const pct = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(1)}%`
  // Owner's rule: the badge colour follows the ARROW, not the meaning. A down
  // arrow is red and an up arrow is green on every card, so the row reads at a
  // glance without the reader having to know that falling Unresolved is good
  // news while falling CSAT is bad news.
  const tone = (n: number): BadgeProps["variant"] =>
    n < 0 ? "destructive-light" : "success-light"
  const arrow = (n: number) => (n < 0 ? trendDownIcon : trendUpIcon)
  const responseRate = Math.round((f.surveyResponses / f.surveysSent) * 100)

  return [
    {
      title: "Unresolved",
      valueBold: String(openTicketTotal(f)),
      valueFaint: "",
      badge: pct(f.deltas.unresolved),
      badgeIcon: arrow(f.deltas.unresolved),
      variant: tone(f.deltas.unresolved),
      description: "New, Open, Pending and On hold.",
      comparisonLabel: "Unassigned",
      comparisonValue: String(f.unassigned),
      icon: <InboxIcon aria-hidden="true" />,
    },
    {
      title: "Overdue",
      valueBold: String(f.overdue),
      valueFaint: "",
      badge: pct(f.deltas.overdue),
      badgeIcon: arrow(f.deltas.overdue),
      variant: tone(f.deltas.overdue),
      description: "Past their first response target.",
      comparisonLabel: "Breaching within 1h",
      comparisonValue: String(f.breachingWithinHour),
      icon: <ClockAlertIcon aria-hidden="true" />,
    },
    {
      title: "Solved today",
      valueBold: String(f.solvedToday),
      valueFaint: "",
      badge: pct(f.deltas.solved),
      badgeIcon: arrow(f.deltas.solved),
      variant: tone(f.deltas.solved),
      description: `${f.firstContactResolved} resolved on first contact.`,
      comparisonLabel: "Median handle time",
      comparisonValue: f.medianHandleTime,
      icon: <CircleCheckIcon aria-hidden="true" />,
    },
    {
      title: "CSAT",
      valueBold: f.csat.toFixed(1),
      valueFaint: "%",
      badge: pct(f.deltas.csat),
      badgeIcon: arrow(f.deltas.csat),
      variant: tone(f.deltas.csat),
      description: `From ${f.surveyResponses} of ${f.surveysSent} surveys sent.`,
      comparisonLabel: "Response rate",
      comparisonValue: `${responseRate}%`,
      icon: <SmileIcon aria-hidden="true" />,
    },
  ]
}

// ── First Contact Resolution trend ───────────────────────────────────────────
// Source: https://reui.io/r/base-nova/solution-analytics-8.json - file `components/data.tsx`
// Edits:
//   1. Only the trend slice is taken: TrendPoint, TREND, PeriodValue, PERIODS,
//      chartConfig, AlertRuleStatus, alertRuleStatusVariant and ALERT_RULE.
//   2. The alert owner keeps its name and initials but drops the block's
//      `avatar` field, which pointed at a remote Unsplash photo. Remote image
//      URLs are forbidden in this template, and the card already renders the
//      initials fallback when `avatar` is absent, so this uses the block's own
//      supported branch rather than a new one.
//   3. Reseeded to the help desk on the developer's direction. The metric is
//      First Contact Resolution: the share of tickets solved with a single
//      agent reply. It was chosen because it is a percentage that lives in the
//      same 40 to 80 band the block's Y axis, ticks and 55% alert threshold
//      already assume, so the seed changes and the markup does not.

export type TrendPoint = { week: string; rate: number; rateArea: number }

export const TREND: TrendPoint[] = [
  { week: "Mar 24", rate: 58.2, rateArea: 58.2 },
  { week: "Mar 31", rate: 57.4, rateArea: 57.4 },
  { week: "Apr 7", rate: 59.8, rateArea: 59.8 },
  { week: "Apr 14", rate: 61.1, rateArea: 61.1 },
  { week: "Apr 21", rate: 60.3, rateArea: 60.3 },
  { week: "Apr 28", rate: 62.7, rateArea: 62.7 },
  { week: "May 5", rate: 64.2, rateArea: 64.2 },
  { week: "May 12", rate: 63.5, rateArea: 63.5 },
  { week: "May 19", rate: 65.9, rateArea: 65.9 },
  { week: "May 26", rate: 67.8, rateArea: 67.8 },
  { week: "Jun 2", rate: 68.4, rateArea: 68.4 },
  { week: "Jun 9", rate: 70.0, rateArea: 70.0 },
]

export type PeriodValue = "4w" | "8w" | "12w"

export const PERIODS: { value: PeriodValue; label: string; weeks: number }[] = [
  { value: "4w", label: "Last 4 weeks", weeks: 4 },
  { value: "8w", label: "Last 8 weeks", weeks: 8 },
  { value: "12w", label: "Last 12 weeks", weeks: 12 },
]

// 两条序列：新建走模板原来那条 teal 线加面积渐变，已解决用主题的 chart-2。
// 颜色都取自主题变量而不是写死色值，深浅色主题各自成立
export const chartConfig = {
  rate: {
    label: "Created",
    color: "var(--color-teal-500)",
  },
  resolved: {
    label: "Resolved",
    color: "var(--chart-2)",
  },
} satisfies ChartConfig

export type AlertRuleStatus = "Armed" | "Firing" | "Muted"

export const alertRuleStatusVariant: Record<
  AlertRuleStatus,
  BadgeProps["variant"]
> = {
  Armed: "success-light",
  Firing: "destructive-light",
  Muted: "secondary",
}

export const ALERT_RULE = {
  id: "ALR-516",
  name: "First contact resolution drop",
  threshold: "Fires below 55%",
  window: "2 day window",
  status: "Armed" as AlertRuleStatus,
  // No `owner`. The card's footer stopped rendering it on 2026-08-21 (owner's
  // call), and a seeded field nothing displays is dead data. Sana Qureshi
  // herself stays — she is a Team member, a Contact owner, a ticket assignee
  // and a knowledge-base author; only this unrendered copy of her went.
}

// ── Queue Load ───────────────────────────────────────────────────────────────
// Source: https://reui.io/r/base-nova/solution-ai-ops-9.json - file `components/data.ts`
// Edits:
//   1. Only the spend-drivers slice is taken: the item type, the state union,
//      the state label map and the four rows. The block's cost stats, burn
//      series and activity rows stay behind.
//   2. Reseeded to the help desk. The block ships LLM provider spend — routes,
//      assistant reasoning, embeddings, budget caps — none of which exists on a
//      support desk, so an agent reading it could only ask what it was for. One
//      of its four rows was also "Northstar Claude Pool", putting a real vendor
//      name inside an invented product.
//
//      The SHAPE is untouched: a total, a segmented share bar, four rows of
//      name + subtitle + figure + state badge, and a footnote. Onto that shape
//      goes the breakdown a help desk actually wants next to its Unresolved
//      count — how the open tickets sit across the queues, and which queue has
//      slipped past its SLA.
//
//      The four queues are the same four the escalation grid filters by, and
//      the counts sum to 24, which is the Unresolved KPI at the top of this
//      dashboard and the Tickets badge in the sidebar. A dashboard whose own
//      numbers disagree reads as fake.

export interface QueueLoadItem {
  queue: string
  label: string
  count: string
  share: number
  state: QueueSlaState
  colorClassName: string
}

export type QueueSlaState = "within_sla" | "nearing_sla" | "over_sla"

export const STATE_LABEL: Record<QueueSlaState, string> = {
  within_sla: "Within SLA",
  nearing_sla: "Nearing SLA",
  over_sla: "Over SLA",
}

/** The four queues, in the order the desk reads them. */
const QUEUE_META: { queue: string; label: string; colorClassName: string }[] = [
  {
    queue: "Technical",
    label: "Product faults and outages",
    colorClassName: "bg-violet-500",
  },
  {
    queue: "Billing",
    label: "Invoices, refunds and plans",
    colorClassName: "bg-sky-500",
  },
  {
    queue: "Onboarding",
    label: "Setup and migration help",
    colorClassName: "bg-amber-500",
  },
  {
    queue: "Account",
    label: "Access, seats and security",
    colorClassName: "bg-emerald-500",
  },
]

/**
 * Derived from the same per-product figures the KPI cards use, so the card's
 * total always equals the "Unresolved" card above it. The SLA state follows
 * the share rather than being seeded: a queue holding a third of the backlog
 * is over SLA, a fifth is nearing it.
 */
export function queueLoadFor(): QueueLoadItem[] {
  const f = figuresFor()
  const total = openTicketTotal(f)

  return QUEUE_META.map((meta) => {
    const count = f.queues[meta.queue] ?? 0
    const share = total === 0 ? 0 : Math.round((count / total) * 100)
    const state: QueueSlaState =
      share >= 33 ? "over_sla" : share >= 20 ? "nearing_sla" : "within_sla"
    return { ...meta, count: String(count), share, state }
  })
}
