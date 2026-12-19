// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `kanban-board-6`.
 * Source: https://reui.io/r/base-nova/kanban-board-6.json (components/data.tsx)
 * Preview: https://reui.io/preview/base/kanban-board-6
 *
 * Why a board and not a fourth table: Pulse already ships three DataGrids
 * (Escalation Queue, Contacts, Team) that read alike. Tickets is the flagship
 * page of a help desk, and a fourth grid would be the same page of work sold
 * again. The board is a different surface for the same job.
 *
 * The type union, the six columns, the field shape and the SLA vocabulary are
 * the block's. Changed, all of it seed data:
 *
 *   1. Requesters and companies come from the universe Pulse already has —
 *      the same accounts the Escalation Queue and Contacts hold, so a customer
 *      is one customer across the product. Made true on 2026-08-19: the board
 *      had been carrying a second cast of ten companies (Aster Goods, Beacon
 *      Cycle, Casa Verde, Field and Frame, Glow Market, MetroFit Labs,
 *      Northline Studio, Northwind Apparel, Ridge Supply, Urban Pantry) that
 *      appeared on no other page, while its requesters were already the
 *      Contacts people — so Priya Raman sat at Brightwave Media on Contacts
 *      and at Aster Goods here. Every ticket now names the requester's real
 *      account. Three consequences the board holds to:
 *        - one company, one plan, on every card it appears on;
 *        - one company, one product, matching its Contacts row, so the
 *          header's product switcher never splits an account across pages;
 *        - all eleven accounts appear, and the subject of a ticket still
 *          decides its product (see features/shared/product.tsx).
 *   2. Assignees are real Team members with local avatars. The block hotlinked
 *      five Unsplash faces; one person keeps one file here.
 *   3. `queue` uses Pulse's four queues (Technical, Billing, Onboarding,
 *      Account) instead of the block's ad-hoc ones, so the board agrees with
 *      the dashboard's Queue Load card.
 *   4. Ticket references are `TCK-` like every other ticket in the template,
 *      not the block's `SUP-`.
 *   5. `product` is the one added field: every page under the shell filters by
 *      the header's product switcher, and this page is no exception.
 *
 * The `Engineering` column is `Escalated` here — Pulse hands off to Tier 2 and
 * an Escalations team, it has no engineering org. Label only; the column id,
 * its icon and its colour are the block's.
 */

import { type ReactNode } from "react"

import { type BadgeProps } from "@/components/reui/badge"
import {
  CircleCheckIcon,
  CircleDotIcon,
  ClockIcon,
  MessageSquareIcon,
  TriangleAlertIcon,
  WrenchIcon,
} from "lucide-react"

/**
 * The four subscription tiers a customer can be on. The board already carried
 * these four strings on every card and nothing else, but the field was typed
 * `string`, so a typo was a runtime surprise rather than a compile error. The
 * Contacts grid now reads a company's plan from these rows, which makes the
 * union load bearing: one company, one plan, one spelling.
 */
export type Plan = "Starter" | "Growth" | "Scale" | "Enterprise"

/**
 * One badge tone per tier, rising with the tier, mirroring the way the
 * Escalation Queue's `HANDLING_BADGE_VARIANT` gives one tone per handling
 * level. Kept beside the union so a new tier cannot ship without a tone.
 */
export const PLAN_BADGE_VARIANT: Record<Plan, BadgeProps["variant"]> = {
  // `invert-light`, not `secondary`. Measured on /contacts: the other three
  // plan badges are `*-light`, which paint a 10% tint with a VISIBLE 15% border
  // — Starter alone was `secondary`, a solid `oklch(0.97)` fill with
  // `border-color: transparent`. Same height, radius, padding and weight, but
  // the missing border made it read as a different kind of chip in a column of
  // four tiers. `invert-light` is the only neutral member of the `-light`
  // family, so the tier ladder still runs neutral -> info -> success -> primary.
  // Design decision.
  Starter: "invert-light",
  Growth: "info-light",
  Scale: "success-light",
  Enterprise: "primary-light",
}

export type SupportPriority = "low" | "normal" | "high" | "urgent"
export type SupportSlaState = "normal" | "watch" | "risk" | "paused" | "cleared"
export type SupportTicketSource =
  "chat" | "email" | "incident" | "phone" | "portal"

export type SupportColumn = {
  id: string
  title: string
  description: string
  iconClassName: string
  addLabel: string
  icon: ReactNode
}

export type SupportAssignee = {
  id: string
  name: string
  initials: string
  role: string
  avatar: string
}

export type SupportTicket = {
  id: string
  ticketId: string
  subject: string
  requester: string
  company: string
  queue: string
  plan: Plan
  priority: SupportPriority
  slaTimer: string
  slaState: SupportSlaState
  assigneeId: string
  source: SupportTicketSource
  lastReply: string
  activityCount: number
  /**
   * 卡片所属的作用域。
   *
   * 模板这里是产品 id，SignalDesk 没有产品这个维度，作用域切换器按工单分类走，
   * 而且过滤是在查询参数里做的，不在渲染期。字段留着是因为模板的演示数据还在用它，
   * 类型放宽成字符串：分类是租户自定义数据，穷举不了。
   */
  product: string
  /**
   * 处理人随卡片一起带过来。
   *
   * 模板是从 SUPPORT_ASSIGNEES 这张写死的表按 id 查的，真实工单的处理人来自
   * 数据库，穷举不了。带在卡片上，查表那条路留给模板自己的演示数据兜底。
   */
  assignee?: SupportAssignee
}

export const BOARD_TITLE = "Ticket Board"

export const SUPPORT_COLUMNS: SupportColumn[] = [
  {
    id: "new",
    title: "New",
    description: "New intake",
    iconClassName: "text-sky-600 dark:text-sky-300",
    addLabel: "Add a new ticket",
    icon: <CircleDotIcon aria-hidden="true" />,
  },
  {
    id: "needsReply",
    title: "Needs Reply",
    description: "Reply due",
    iconClassName: "text-indigo-600 dark:text-indigo-300",
    addLabel: "Add a ticket awaiting reply",
    icon: <MessageSquareIcon aria-hidden="true" />,
  },
  {
    id: "engineeringEscalation",
    title: "Escalated",
    description: "Handed to Tier 2",
    iconClassName: "text-violet-600 dark:text-violet-300",
    addLabel: "Add an escalated ticket",
    icon: <WrenchIcon aria-hidden="true" />,
  },
  {
    id: "waitingCustomer",
    title: "Waiting Customer",
    description: "Customer wait",
    iconClassName: "text-cyan-600 dark:text-cyan-300",
    addLabel: "Add a ticket waiting on the customer",
    icon: <ClockIcon aria-hidden="true" />,
  },
  {
    id: "slaRisk",
    title: "SLA Risk",
    description: "Breach risk",
    iconClassName: "text-red-600 dark:text-red-300",
    addLabel: "Add a ticket at SLA risk",
    icon: <TriangleAlertIcon aria-hidden="true" />,
  },
  {
    id: "resolved",
    title: "Resolved",
    description: "Closed today",
    iconClassName: "text-emerald-600 dark:text-emerald-300",
    addLabel: "Add a resolved ticket",
    icon: <CircleCheckIcon aria-hidden="true" />,
  },
]

/**
 * The five agents who carry the board. Ids, names, roles and avatars all match
 * the Team directory — Jamal Reid really is the Escalation Engineer there.
 */
export const SUPPORT_ASSIGNEES: SupportAssignee[] = [
  {
    id: "sana",
    name: "Sana Qureshi",
    initials: "SQ",
    role: "Technical Support Lead",
    avatar: "",
  },
  {
    id: "omar",
    name: "Omar Haddad",
    initials: "OH",
    role: "Support Analyst",
    avatar: "",
  },
  {
    id: "priya",
    name: "Priya Patel",
    initials: "PP",
    role: "Billing Support",
    avatar: "",
  },
  {
    id: "jamal",
    name: "Jamal Reid",
    initials: "JR",
    role: "Escalation Engineer",
    avatar: "",
  },
  {
    id: "diego",
    name: "Diego Ramos",
    initials: "DR",
    role: "Support Agent",
    avatar: "",
  },
]

export const INITIAL_SUPPORT_TICKETS: Record<string, SupportTicket[]> = {
  new: [
    {
      id: "ticket-5012",
      ticketId: "TCK-5012",
      subject: "Checkout fails with a card error the bank cannot see",
      requester: "Aisha Bello",
      company: "Atlas Freight",
      queue: "Billing",
      plan: "Enterprise",
      priority: "high",
      slaTimer: "3h 40m",
      slaState: "normal",
      assigneeId: "priya",
      source: "email",
      lastReply: "First reply not sent yet",
      activityCount: 1,
      product: "web-app",
    },
    {
      id: "ticket-5019",
      ticketId: "TCK-5019",
      subject: "Push notifications stopped after the 4.2 release",
      requester: "Ryan Mercer",
      company: "Orbit Software",
      queue: "Technical",
      plan: "Scale",
      priority: "normal",
      slaTimer: "5h 10m",
      slaState: "normal",
      assigneeId: "diego",
      source: "portal",
      lastReply: "Awaiting triage",
      activityCount: 2,
      product: "mobile-app",
    },
    {
      id: "ticket-5024",
      ticketId: "TCK-5024",
      subject: "App signs staff out mid-shift on iOS 19",
      requester: "Hana Kim",
      company: "Meridian Retail",
      queue: "Technical",
      plan: "Scale",
      priority: "high",
      slaTimer: "2h 15m",
      slaState: "watch",
      assigneeId: "sana",
      source: "email",
      lastReply: "Asked for the build number",
      activityCount: 3,
      product: "mobile-app",
    },
  ],
  needsReply: [
    {
      id: "ticket-5031",
      ticketId: "TCK-5031",
      subject: "Offline orders never sync once the phone reconnects",
      requester: "Marcus Hale",
      company: "Apex Manufacturing",
      queue: "Technical",
      plan: "Growth",
      priority: "high",
      slaTimer: "1h 40m",
      slaState: "watch",
      assigneeId: "diego",
      source: "chat",
      lastReply: "Sent the diagnostic steps",
      activityCount: 4,
      product: "mobile-app",
    },
    {
      id: "ticket-5003",
      ticketId: "TCK-5003",
      subject: "Weekly digest email arrives with an empty ticket list",
      requester: "Priya Raman",
      company: "Brightwave Media",
      queue: "Technical",
      plan: "Growth",
      priority: "low",
      slaTimer: "6h 05m",
      slaState: "normal",
      assigneeId: "sana",
      source: "email",
      lastReply: "Asked which timezone they expect",
      activityCount: 4,
      product: "web-app",
    },

    {
      id: "ticket-4988",
      ticketId: "TCK-4988",
      subject: "Bulk import maps the wrong column to customer email",
      requester: "Tom Whitfield",
      company: "Cedar & Co",
      queue: "Onboarding",
      plan: "Starter",
      priority: "normal",
      slaTimer: "1h 25m",
      slaState: "watch",
      assigneeId: "diego",
      source: "chat",
      lastReply: "Customer sent the sample file",
      activityCount: 7,
      product: "admin-panel",
    },
    {
      id: "ticket-4995",
      ticketId: "TCK-4995",
      subject: "Invoice total still wrong after the plan downgrade",
      requester: "David Okafor",
      company: "Vertex Health",
      queue: "Billing",
      plan: "Growth",
      priority: "high",
      slaTimer: "48m",
      slaState: "watch",
      assigneeId: "priya",
      source: "email",
      lastReply: "Finance confirmed the credit",
      activityCount: 11,
      product: "web-app",
    },
  ],
  engineeringEscalation: [
    {
      id: "ticket-4966",
      ticketId: "TCK-4966",
      subject: "Webhook retries stop after the first 5xx from our endpoint",
      requester: "Carla Ferreira",
      company: "Quanta Devices",
      queue: "Technical",
      plan: "Enterprise",
      priority: "high",
      slaTimer: "1h 05m",
      slaState: "watch",
      assigneeId: "jamal",
      source: "portal",
      lastReply: "Tier 2 asked for the delivery log",
      activityCount: 14,
      product: "admin-panel",
    },

    {
      id: "ticket-4960",
      ticketId: "TCK-4960",
      subject: "Data export has failed on three consecutive nightly runs",
      requester: "Elena Sokolova",
      company: "Cobalt Logistics",
      queue: "Technical",
      plan: "Enterprise",
      priority: "urgent",
      slaTimer: "36m",
      slaState: "risk",
      assigneeId: "jamal",
      source: "incident",
      lastReply: "Tier 2 reproduced it on staging",
      activityCount: 23,
      product: "admin-panel",
    },
    {
      id: "ticket-4971",
      ticketId: "TCK-4971",
      subject: "Search omits projects migrated in the last 24 hours",
      requester: "Ben Travers",
      company: "Ridgeline Energy",
      queue: "Technical",
      plan: "Scale",
      priority: "high",
      slaTimer: "2h 15m",
      slaState: "watch",
      assigneeId: "sana",
      source: "email",
      lastReply: "Query trace attached",
      activityCount: 18,
      product: "web-app",
    },
  ],
  waitingCustomer: [
    {
      id: "ticket-5038",
      ticketId: "TCK-5038",
      subject: "Barcode scanner opens the camera but never reads a code",
      requester: "Hana Kim",
      company: "Meridian Retail",
      queue: "Technical",
      plan: "Scale",
      priority: "normal",
      slaTimer: "6h 05m",
      slaState: "normal",
      assigneeId: "jamal",
      source: "portal",
      lastReply: "Waiting on a screen recording",
      activityCount: 2,
      product: "mobile-app",
    },
    {
      id: "ticket-4937",
      ticketId: "TCK-4937",
      subject: "Confirm the maintenance window before we rotate the API key",
      requester: "Elena Sokolova",
      company: "Cobalt Logistics",
      queue: "Account",
      plan: "Enterprise",
      priority: "normal",
      slaTimer: "Paused",
      slaState: "paused",
      assigneeId: "sana",
      source: "email",
      lastReply: "Waiting on the customer's change board",
      activityCount: 9,
      product: "admin-panel",
    },
    {
      id: "ticket-4944",
      ticketId: "TCK-4944",
      subject: "Approve the temporary allowlist for the partner sandbox",
      requester: "Carla Ferreira",
      company: "Quanta Devices",
      queue: "Account",
      plan: "Enterprise",
      priority: "low",
      slaTimer: "Paused",
      slaState: "paused",
      assigneeId: "omar",
      source: "portal",
      lastReply: "Their security owner is reviewing",
      activityCount: 3,
      product: "admin-panel",
    },
  ],
  slaRisk: [
    {
      id: "ticket-4979",
      ticketId: "TCK-4979",
      subject: "Refund still not visible three days after approval",
      requester: "David Okafor",
      company: "Vertex Health",
      queue: "Billing",
      plan: "Growth",
      priority: "urgent",
      slaTimer: "12m",
      slaState: "risk",
      assigneeId: "priya",
      source: "chat",
      lastReply: "Customer asked for a manager",
      activityCount: 27,
      product: "web-app",
    },

    {
      id: "ticket-4972",
      ticketId: "TCK-4972",
      subject: "Admins locked out after the enforced SSO change",
      requester: "Aisha Bello",
      company: "Atlas Freight",
      queue: "Account",
      plan: "Enterprise",
      priority: "urgent",
      slaTimer: "18m",
      slaState: "risk",
      assigneeId: "jamal",
      source: "phone",
      lastReply: "Live bridge is open",
      activityCount: 31,
      product: "web-app",
    },
    {
      id: "ticket-4976",
      ticketId: "TCK-4976",
      subject: "First response missed on a Business Critical account",
      requester: "Sofia Marchetti",
      company: "Summit Financial",
      queue: "Onboarding",
      plan: "Starter",
      priority: "high",
      slaTimer: "41m",
      slaState: "risk",
      assigneeId: "omar",
      source: "incident",
      lastReply: "Escalation manager notified",
      activityCount: 19,
      product: "mobile-app",
    },
  ],
  resolved: [
    {
      id: "ticket-4870",
      ticketId: "TCK-4870",
      subject: "Seat count was wrong after the workspace merge",
      requester: "Ben Travers",
      company: "Ridgeline Energy",
      queue: "Account",
      plan: "Scale",
      priority: "normal",
      slaTimer: "Met",
      slaState: "cleared",
      assigneeId: "priya",
      source: "chat",
      lastReply: "Customer confirmed the corrected totals",
      activityCount: 12,
      product: "web-app",
    },
    {
      id: "ticket-4881",
      ticketId: "TCK-4881",
      subject: "Password reset email landed in the spam folder",
      requester: "Tom Whitfield",
      company: "Cedar & Co",
      queue: "Technical",
      plan: "Starter",
      priority: "low",
      slaTimer: "Met",
      slaState: "cleared",
      assigneeId: "diego",
      source: "email",
      lastReply: "Sender domain re-verified",
      activityCount: 6,
      product: "admin-panel",
    },
  ],
}
