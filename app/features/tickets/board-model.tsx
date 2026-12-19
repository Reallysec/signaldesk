// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 看板的视图模型：真实工单到模板卡片的映射。
 *
 * 模板那块看板的分栏是六个演示阶段（New / Needs Reply / Escalated / Waiting
 * Customer / SLA Risk / Resolved），SignalDesk 的工单状态是七个，且有一张状态机
 * 管着谁能跳到谁。分栏必须是真实状态，否则拖动就没有对应的后端动作。
 *
 * 图标、配色、描述位沿用模板，重新配给七个状态。
 * 卡片、分栏、拖拽、抽屉全部还是模板的组件，这里只换数据。
 *
 * 人工建单永远落在 NEW（见 POST /api/tickets 的 status: 'NEW'）。
 * 只有这一列提供新建入口，其它列的加号会让人以为单子建在当前状态里。
 *
 * SLA Risk 在模板里是一个分栏，这里不是。SLA 是否临期是工单的派生属性而不是状态，
 * 一张 IN_PROGRESS 的工单可以同时 SLA 告急。它落在卡片的 SLA 徽章上，模板卡片
 * 本来就有 slaState 与 slaTimer 两个字段接它。
 */
import {
  CircleCheckIcon,
  CircleDotIcon,
  ClockIcon,
  MessageSquareIcon,
  RotateCcwIcon,
  SearchIcon,
  WrenchIcon,
} from "lucide-react"

import {
  TICKET_STATUSES,
  type Ticket,
  type TicketPriority,
  type TicketStatus,
} from "./api"
import type {
  SupportColumn,
  SupportPriority,
  SupportSlaState,
  SupportTicket,
  SupportTicketSource,
} from "./components/data"

/** 人工建单能落进去的列。状态机不允许直接建成其它状态。 */
export function columnCanCreateTicket(status: string): boolean {
  return status === "NEW"
}

export const STATUS_COLUMNS: {
  id: TicketStatus
  titleKey: string
  descriptionKey: string
  iconClassName: string
  icon: SupportColumn["icon"]
}[] = [
  {
    id: "NEW",
    titleKey: "status.NEW",
    descriptionKey: "board.newDesc",
    iconClassName: "text-sky-600 dark:text-sky-300",
    icon: <CircleDotIcon aria-hidden="true" />,
  },
  {
    id: "TRIAGE",
    titleKey: "status.TRIAGE",
    descriptionKey: "board.triageDesc",
    iconClassName: "text-indigo-600 dark:text-indigo-300",
    icon: <SearchIcon aria-hidden="true" />,
  },
  {
    id: "IN_PROGRESS",
    titleKey: "status.IN_PROGRESS",
    descriptionKey: "board.inProgressDesc",
    iconClassName: "text-violet-600 dark:text-violet-300",
    icon: <WrenchIcon aria-hidden="true" />,
  },
  {
    id: "PENDING",
    titleKey: "status.PENDING",
    descriptionKey: "board.pendingDesc",
    iconClassName: "text-cyan-600 dark:text-cyan-300",
    icon: <ClockIcon aria-hidden="true" />,
  },
  {
    id: "RESOLVED",
    titleKey: "status.RESOLVED",
    descriptionKey: "board.resolvedDesc",
    iconClassName: "text-emerald-600 dark:text-emerald-300",
    icon: <CircleCheckIcon aria-hidden="true" />,
  },
  {
    id: "CLOSED",
    titleKey: "status.CLOSED",
    descriptionKey: "board.closedDesc",
    iconClassName: "text-muted-foreground",
    icon: <MessageSquareIcon aria-hidden="true" />,
  },
  {
    id: "REOPENED",
    titleKey: "status.REOPENED",
    descriptionKey: "board.reopenedDesc",
    iconClassName: "text-amber-600 dark:text-amber-300",
    icon: <RotateCcwIcon aria-hidden="true" />,
  },
]

/**
 * P1..P4 到卡片优先级词汇的映射。
 *
 * 模板卡片的四档 urgent / high / normal / low 各有一套徽章配色，跟 P1..P4 是
 * 一一对应的四档，直接对上即可，不必为此改卡片。
 */
const PRIORITY_BY_LEVEL: Record<TicketPriority, SupportPriority> = {
  P1: "urgent",
  P2: "high",
  P3: "normal",
  P4: "low",
}

/** 后端来源枚举到模板卡片来源词汇。SIEM 与 API 都是机器来的，归到 incident */
const SOURCE_MAP: Record<string, SupportTicketSource> = {
  SIEM: "incident",
  API: "incident",
  MANUAL: "portal",
  CUSTOMER: "chat",
  EMAIL: "email",
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** 把毫秒差写成模板卡片那种紧凑写法：3h 40m / 48m / 2d 4h */
function formatDuration(ms: number): string {
  const abs = Math.abs(ms)
  if (abs >= DAY) {
    const days = Math.floor(abs / DAY)
    const hours = Math.floor((abs % DAY) / HOUR)
    return hours ? `${days}d ${hours}h` : `${days}d`
  }
  if (abs >= HOUR) {
    const hours = Math.floor(abs / HOUR)
    const minutes = Math.floor((abs % HOUR) / MINUTE)
    return minutes ? `${hours}h ${minutes.toString().padStart(2, "0")}m` : `${hours}h`
  }
  return `${Math.max(1, Math.floor(abs / MINUTE))}m`
}

/**
 * SLA 的四档取值。
 *
 * 判定顺序有讲究：先看暂停，再看已违约，最后才按剩余时间分档。一张已经违约的
 * 工单如果恰好处在暂停态，用户要先知道它停着，因为违约既成事实、而暂停是可以
 * 现在就动手改的那一个。
 *
 * 阈值取一小时与四小时：与仪表盘「一小时内即将违约」的口径对齐，两处说的是同一件事。
 */
function slaStateOf(ticket: Ticket, now: number | null): {
  state: SupportSlaState
  timer: string
} {
  const sla = ticket.slaStatus
  if (!sla) return { state: "cleared", timer: "" }
  if (sla.pausedAt) return { state: "paused", timer: "" }
  if (sla.breached) return { state: "risk", timer: "" }

  // 取最近的那个未完成节点作为倒计时对象：先响应后解决，响应做完了就看解决
  const due = !sla.firstResponseAt
    ? sla.firstResponseDue
    : (sla.resolveDue ?? sla.closeDue)
  if (!due) return { state: "cleared", timer: "" }
  // 没有「现在」（SSR 与首次水合）就不算倒计时，先按正常态渲染占位
  if (now === null) return { state: "normal", timer: "" }

  const remaining = new Date(due).getTime() - now
  if (remaining <= 0) return { state: "risk", timer: formatDuration(remaining) }
  if (remaining <= HOUR) return { state: "risk", timer: formatDuration(remaining) }
  if (remaining <= 4 * HOUR)
    return { state: "watch", timer: formatDuration(remaining) }
  return { state: "normal", timer: formatDuration(remaining) }
}

/**
 * 真实工单转成模板卡片的视图模型。
 *
 * why 保留模板的 SupportTicket 形状而不是让卡片直接吃 Ticket：卡片、拖拽层、
 * 抽屉是模板原样的组件，换掉它们的入参就等于改模板组件。多一层映射，模板那侧
 * 一行不用动，将来上游更新也还能 diff。
 *
 * `now` 由调用方从 state 传进来，这里不调 Date.now()：渲染期取当前时间会让 SSR
 * 与水合那次算出不同的文本（跨分钟边界、1h/4h 档位），React 19 会整棵看板重渲；
 * 而且只在数据变化时重算，页面挂着不动倒计时也不走。null 表示还没有浏览器时钟。
 */
export function toBoardTicket(ticket: Ticket, now: number | null): SupportTicket {
  const { state, timer } = slaStateOf(ticket, now)
  return {
    id: ticket.id,
    ticketId: ticket.ticketNumber,
    subject: ticket.title,
    requester: ticket.customerName ?? "",
    company: ticket.category ?? "",
    queue: ticket.assignmentGroup ?? ticket.category ?? "",
    // 模板卡片的 plan 是客户订阅档位，SignalDesk 没有这个维度。放工单级别
    // （L1/L2/L3），它在卡片上占的是同一个位置：一枚说明这张工单分量的徽章。
    plan: (ticket.currentLevel ?? "Starter") as SupportTicket["plan"],
    priority: PRIORITY_BY_LEVEL[ticket.priority] ?? "normal",
    slaTimer: timer,
    slaState: state,
    assigneeId: ticket.assigneeId ?? "",
    source: SOURCE_MAP[ticket.source] ?? "portal",
    lastReply: now === null ? "" : formatDuration(now - new Date(ticket.updatedAt).getTime()),
    activityCount: ticket.relatedAlertIds.length,
    // scope 过滤在查询参数里做，不在渲染期做，所以这里不需要真实的分组维度
    product: (ticket.category ?? "") as SupportTicket["product"],
    assignee: ticket.assignee
      ? {
          id: ticket.assignee.id,
          name: ticket.assignee.name,
          initials: initialsOf(ticket.assignee.name),
          role: ticket.currentLevel ?? "",
          avatar: ticket.assignee.avatar ?? "",
        }
      : undefined,
  }
}

/**
 * 头像兜底用的缩写。
 *
 * 中文名没有空格分词，按空格取首字母会得到整个名字。中日韩字符取末两字（姓名里
 * 「徐云 (L3)」这种带后缀的先剥掉括号部分），其余按词首字母取两位。
 */
export function initialsOf(name: string): string {
  const clean = name.replace(/[（(].*?[)）]/g, "").trim()
  if (!clean) return "?"
  if (/[㐀-鿿豈-﫿]/.test(clean)) return clean.slice(-2)
  return clean
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("")
}

/** 按状态分栏。空状态的栏也要留着，否则看板会随数据忽多忽少地抖 */
export function groupByStatus(
  tickets: Ticket[],
  now: number | null
): Record<TicketStatus, SupportTicket[]> {
  const grouped = Object.fromEntries(
    TICKET_STATUSES.map((status) => [status, [] as SupportTicket[]])
  ) as Record<TicketStatus, SupportTicket[]>

  for (const ticket of tickets) {
    const bucket = grouped[ticket.status]
    if (bucket) bucket.push(toBoardTicket(ticket, now))
  }
  return grouped
}
