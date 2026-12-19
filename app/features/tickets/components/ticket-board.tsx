// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import {
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from "react"
import { Badge } from "@/components/reui/badge"
import {
  Kanban,
  KanbanColumn,
  KanbanColumnContent,
  KanbanColumnHandle,
  KanbanItem,
  KanbanItemHandle,
  KanbanOverlay,
  type KanbanMoveEvent,
} from "@/components/reui/kanban"
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area"
import {
  horizontalListSortingStrategy,
  SortableContext,
} from "@dnd-kit/sortable"

import { toast } from "sonner"

import { cn } from "@/lib/utils"
import { PageHeader } from "@/features/shared/page-header"
import { useScope } from "@/features/shared/use-scope"
import { Link } from "@tanstack/react-router"
import { useLanguage } from "@/context/language-provider"
import {
  BOARD_LIMIT,
  boardQueryParams,
  canTransition,
  useDeleteTicket,
  useTickets,
  type Ticket,
  useUpdateTicketStatus,
  type TicketListResult,
  type TicketStatus,
} from "../api"
import { STATUS_COLUMNS, columnCanCreateTicket, groupByStatus } from "../board-model"
import { AddTicketSheet } from "./add-ticket-sheet"
import { useClosureGate } from "./close-ticket-dialog"
import { TicketDetailSheet } from "./ticket-detail-sheet"
import { ClockIcon, FilterIcon, GripVerticalIcon, PlusIcon } from "lucide-react"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { AvatarImage } from "@/features/shared/avatar-image"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemHeader,
  ItemTitle,
} from "@/components/ui/item"

import {
  SUPPORT_ASSIGNEES,
  type SupportAssignee,
  type SupportColumn,
  type SupportPriority,
  type SupportSlaState,
  type SupportTicket,
} from "./data"

const SUPPORT_ASSIGNEE_BY_ID = new Map(
  SUPPORT_ASSIGNEES.map((assignee) => [assignee.id, assignee])
)

const FALLBACK_ASSIGNEE: SupportAssignee = {
  id: "unassigned",
  name: "Unassigned",
  initials: "?",
  role: "Queue",
  avatar: "",
}

// 卡片与筛选菜单共用的优先级文案，走 P1..P4 字典键
const PRIORITY_KEY: Record<SupportPriority, string> = {
  urgent: "priority.P1",
  high: "priority.P2",
  normal: "priority.P3",
  low: "priority.P4",
}

const PRIORITY_DOT_CLASSNAME: Record<SupportPriority, string> = {
  low: "bg-muted-foreground",
  normal: "bg-sky-500",
  high: "bg-amber-500",
  urgent: "bg-red-500",
}

const SLA_STATE_CLASSNAME: Record<SupportSlaState, string> = {
  normal:
    "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300",
  watch:
    "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-400/35 dark:bg-amber-400/10 dark:text-amber-300",
  risk: "border-red-300 bg-red-50 text-red-700 dark:border-red-400/35 dark:bg-red-400/10 dark:text-red-300",
  // Green, not the block's grey. A paused SLA is the clock STOPPED while the
  // customer thinks — nothing is at risk and nobody has to act — so it reads
  // as good news, the same tone as a met SLA. Design decision.
  paused:
    "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-400/35 dark:bg-emerald-400/10 dark:text-emerald-300",
  cleared:
    "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-400/35 dark:bg-emerald-400/10 dark:text-emerald-300",
}

const SLA_STATE_LABEL: Record<SupportSlaState, string> = {
  cleared: "SLA met",
  normal: "Response due",
  paused: "Paused",
  risk: "Breach risk",
  watch: "Response due",
}

const CARD_STATE_CLASSNAME: Record<SupportSlaState, string> = {
  normal: "",
  watch: "border-amber-300/70 dark:border-amber-400/35",
  risk: "border-red-300/90 bg-red-50/20 dark:border-red-400/40 dark:bg-red-950/10",
  paused: "",
  cleared: "",
}

const COLUMN_CARD_CLASSNAME =
  "bg-muted/40 group/column w-full gap-0 overflow-hidden p-0"

const COLUMN_ICON_CLASSNAME =
  "flex size-4 shrink-0 items-center justify-center leading-none [&>svg]:block [&>svg]:size-4"

// `font-medium`, not the block's `font-semibold`. On the owner's direction:
// a card carries one subject and nothing competes with it, so 600 was heavier
// than the line needed. The column headings keep 600 — they are the level
// above these.
const TICKET_TITLE_CLASSNAME =
  "line-clamp-2 w-auto text-sm leading-5 font-medium"

const TICKET_KEY_CLASSNAME =
  "text-muted-foreground text-[0.6875rem] leading-none font-medium tabular-nums"

function BoardScrollArea({ children }: { children: ReactNode }) {
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className="relative w-full pb-3"
    >
      <ScrollAreaPrimitive.Viewport
        data-slot="scroll-area-viewport"
        className="w-full rounded-lg transition-[color,box-shadow] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1"
      >
        <ScrollAreaPrimitive.Content
          data-slot="scroll-area-content"
          className="min-w-max"
        >
          {children}
        </ScrollAreaPrimitive.Content>
      </ScrollAreaPrimitive.Viewport>
      <ScrollAreaPrimitive.Scrollbar
        data-slot="scroll-area-scrollbar"
        data-orientation="horizontal"
        orientation="horizontal"
        className="flex touch-none p-px transition-colors select-none data-horizontal:h-2.5 data-horizontal:flex-col data-horizontal:border-t data-horizontal:border-t-transparent"
      >
        <ScrollAreaPrimitive.Thumb
          data-slot="scroll-area-thumb"
          className="relative flex-1 rounded-full bg-foreground/15"
        />
      </ScrollAreaPrimitive.Scrollbar>
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  )
}

/**
 * What is left of the block's toolbar.
 *
 * The block put the board title and a primary "Ticket" button here. Both moved
 * into the shared `PageHeader`, on the owner's direction that every page opens
 * with the same band and carries exactly one primary button. Filters stays: it
 * is a secondary control and belongs beside the board it filters.
 */
function BoardToolbar({
  priority,
  onPriorityChange,
}: {
  priority: SupportPriority | "all"
  onPriorityChange: (value: SupportPriority | "all") => void
}) {
  const { t } = useLanguage()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button type="button" variant="outline" size="default">
            <FilterIcon data-icon="inline-start" aria-hidden="true" />
            {priority === "all" ? t("common.filter") : t(PRIORITY_KEY[priority])}
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-44">
        {/* Base UI needs the Label and its Items inside a Group. Without it
            `MenuGroupContext is missing` throws and takes the whole page
            down — and typecheck and lint both pass either way, so only
            opening the menu finds it. */}
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t("common.priority")}</DropdownMenuLabel>
          <DropdownMenuItem onClick={() => onPriorityChange("all")}>
            {t("tickets.allPriority")}
          </DropdownMenuItem>
          {/* The same `PriorityBadge` the cards wear, not the bare label the
              block ships here. Design decision. A priority is a
              closed set with a colour per value, and the board shows it as a
              dotted pill on every card — a menu that prints "Urgent" in plain
              text makes the reader match a word to a colour they can see two
              inches away. Mirroring the sibling is also the standard: the
              component already exists in this file and needed no new shape. */}
          {(["urgent", "high", "normal", "low"] as SupportPriority[]).map(
            (value) => (
              <DropdownMenuItem
                key={value}
                onClick={() => onPriorityChange(value)}
              >
                <PriorityBadge priority={value} />
              </DropdownMenuItem>
            )
          )}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function PriorityBadge({ priority }: { priority: SupportPriority }) {
  const { t } = useLanguage()
  return (
    /* template standard: every Badge is size="default" (h-5) — the block
       ships this priority pill at size="sm" */
    <Badge variant="outline" size="default">
      <span
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          PRIORITY_DOT_CLASSNAME[priority]
        )}
        aria-hidden="true"
      />
      {t(PRIORITY_KEY[priority])}
    </Badge>
  )
}

function SlaChip({
  ticket,
  className,
}: {
  ticket: SupportTicket
  className?: string
}) {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-1 text-[0.6875rem] leading-none font-medium",
        SLA_STATE_CLASSNAME[ticket.slaState],
        className
      )}
      aria-label={`${SLA_STATE_LABEL[ticket.slaState]} in ${ticket.slaTimer}`}
      title={`${SLA_STATE_LABEL[ticket.slaState]} in ${ticket.slaTimer}`}
    >
      <ClockIcon className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="shrink-0 font-semibold tabular-nums">
        {ticket.slaTimer}
      </span>
    </span>
  )
}

function AssigneeLine({ assignee }: { assignee: SupportAssignee }) {
  const { t } = useLanguage()
  const name = assignee.id === FALLBACK_ASSIGNEE.id ? t("tickets.unassigned") : assignee.name
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <Avatar className="size-5">
        <AvatarImage src={assignee.avatar} alt={name} />
        <AvatarFallback className="text-[0.5625rem] font-semibold">
          {assignee.initials}
        </AvatarFallback>
      </Avatar>
      <div
        className="min-w-0 truncate text-xs font-medium"
        title={name}
      >
        {name}
      </div>
    </div>
  )
}

/** 模板是 "requester at company"；这里 requester 是客户名、company 是分类，都可能为空 */
function CustomerLine({ ticket }: { ticket: SupportTicket }) {
  const text = [ticket.requester, ticket.company].filter(Boolean).join(" · ")
  if (!text) return null
  return (
    <span className="min-w-0 truncate" title={text}>
      {text}
    </span>
  )
}

function TicketItem({
  ticket,
  assignee,
  isOverlay,
}: {
  ticket: SupportTicket
  assignee: SupportAssignee
  isOverlay?: boolean
}) {
  return (
    <Item
      variant="outline"
      size="sm"
      className={cn(
        "items-stretch gap-3 bg-card transition-[border-color,box-shadow] hover:border-foreground/20 hover:shadow-sm",
        CARD_STATE_CLASSNAME[ticket.slaState],
        isOverlay && "shadow-lg"
      )}
    >
      <ItemHeader className="min-w-0 flex-col items-stretch gap-1.5">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <ItemDescription className={TICKET_KEY_CLASSNAME}>
            {/* 卡片本身点开速览抽屉；编号单独直达详情页，stopPropagation 免得同时开抽屉 */}
            <Link
              to="/tickets/$ticketId"
              params={{ ticketId: ticket.id }}
              className="whitespace-nowrap hover:text-foreground hover:underline"
              onClick={(event) => event.stopPropagation()}
            >
              {ticket.ticketId}
            </Link>
          </ItemDescription>

          <ItemActions className="shrink-0">
            <PriorityBadge priority={ticket.priority} />
          </ItemActions>
        </div>

        <ItemContent className="min-w-0 gap-1">
          <ItemTitle className={TICKET_TITLE_CLASSNAME} title={ticket.subject}>
            {ticket.subject}
          </ItemTitle>
          <ItemDescription className="line-clamp-1 text-xs">
            <CustomerLine ticket={ticket} />
          </ItemDescription>
        </ItemContent>
      </ItemHeader>

      <ItemFooter className="min-w-0 items-center gap-3">
        <AssigneeLine assignee={assignee} />
        <SlaChip ticket={ticket} className="ml-auto" />
      </ItemFooter>
    </Item>
  )
}

function TicketCard({ ticket, isOverlay, onOpen, ...props }: TicketCardProps) {
  const assignee =
    ticket.assignee ??
    SUPPORT_ASSIGNEE_BY_ID.get(ticket.assigneeId) ??
    FALLBACK_ASSIGNEE
  const item = (
    <TicketItem ticket={ticket} assignee={assignee} isOverlay={isOverlay} />
  )

  return (
    <KanbanItem value={ticket.id} {...props}>
      {isOverlay ? (
        item
      ) : (
        /* The handle carries `role="button"` and `tabindex="0"` from the
           Kanban primitive, so it already announces itself as pressable —
           it just had nothing behind it. Click and Enter/Space now open the
           ticket; dragging still works because dnd-kit only claims the
           pointer once you move past its activation distance. */
        <KanbanItemHandle
          className="block cursor-pointer text-left"
          onClick={() => onOpen(ticket)}
          onKeyDown={(event: KeyboardEvent) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault()
              onOpen(ticket)
            }
          }}
        >
          {item}
        </KanbanItemHandle>
      )}
    </KanbanItem>
  )
}

function EmptyColumn({
  column,
  onAdd,
}: {
  column: SupportColumn
  onAdd: (columnId: string) => void
}) {
  const { t } = useLanguage()
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={() => onAdd(column.id)}
      className="h-8 w-full justify-center border border-transparent bg-transparent px-2 font-normal text-muted-foreground hover:border-border! hover:bg-background! hover:text-foreground"
      aria-label={column.addLabel}
    >
      <PlusIcon data-icon="inline-start" aria-hidden="true" />
      {t("tickets.create")}
    </Button>
  )
}

function ColumnIcon({ column }: { column: SupportColumn }) {
  return (
    <span
      className={cn(COLUMN_ICON_CLASSNAME, column.iconClassName)}
      aria-hidden="true"
    >
      {column.icon}
    </span>
  )
}

interface SupportColumnProps extends Omit<
  ComponentProps<typeof KanbanColumn>,
  "value" | "children"
> {
  column: SupportColumn
  tickets: SupportTicket[]
  isOverlay?: boolean
  /** Opens the New ticket sheet pre-set to this column. */
  onAdd: (columnId: string) => void
  /** Opens a ticket's detail panel. */
  onOpen: (ticket: SupportTicket) => void
}

function SupportBoardColumn({
  column,
  onAdd,
  onOpen,
  tickets,
  isOverlay,
  ...props
}: SupportColumnProps) {
  return (
    <KanbanColumn
      value={column.id}
      className="w-64 shrink-0 self-start"
      {...props}
    >
      <Card
        size="sm"
        className={cn(COLUMN_CARD_CLASSNAME, isOverlay && "shadow-lg")}
        aria-label={`${column.title}: ${column.description}`}
      >
        <CardHeader className="flex min-h-9 flex-row items-center gap-2 px-2 py-2">
          <ColumnIcon column={column} />

          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span
              className="truncate text-sm leading-5 font-semibold"
              title={column.title}
            >
              {column.title}
            </span>
            <span className="inline-flex shrink-0 items-center self-center text-xs leading-none font-medium text-muted-foreground tabular-nums">
              {tickets.length}
            </span>
          </div>

          {columnCanCreateTicket(column.id) && !isOverlay ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={column.addLabel}
              onClick={() => onAdd(column.id)}
              className="border border-transparent bg-transparent text-muted-foreground hover:border-border! hover:bg-background! hover:text-foreground"
            >
              <PlusIcon aria-hidden="true" />
            </Button>
          ) : null}
          <div
            className={cn(
              "flex items-center gap-1 opacity-0 transition-opacity group-focus-within/column:opacity-100 group-hover/column:opacity-100",
              isOverlay && "hidden"
            )}
          >
            <KanbanColumnHandle
              className="group-focus-within/kanban-column:opacity-100"
              render={({ className, ...handleProps }) => (
                <Button
                  {...handleProps}
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Move ${column.title} column`}
                  className={cn(
                    "cursor-grab border border-transparent bg-transparent text-muted-foreground hover:border-border! hover:bg-background! hover:text-foreground active:cursor-grabbing",
                    className
                  )}
                >
                  <GripVerticalIcon aria-hidden="true" />
                </Button>
              )}
            />
          </div>
        </CardHeader>

        <CardContent className="flex flex-col gap-3 px-2 pt-0 pb-2">
          <KanbanColumnContent value={column.id} className="gap-3">
            {tickets.map((ticket) => (
              <TicketCard
                key={ticket.id}
                ticket={ticket}
                isOverlay={isOverlay}
                onOpen={onOpen}
              />
            ))}
          </KanbanColumnContent>

          {columnCanCreateTicket(column.id) && !isOverlay ? (
            <EmptyColumn column={column} onAdd={onAdd} />
          ) : null}
        </CardContent>
      </Card>
    </KanbanColumn>
  )
}

interface TicketCardProps extends Omit<
  ComponentProps<typeof KanbanItem>,
  "value" | "children"
> {
  ticket: SupportTicket
  isOverlay?: boolean
  /** Opens the ticket's detail panel. */
  onOpen: (ticket: SupportTicket) => void
}

function findTicket(
  columns: Record<string, SupportTicket[]>,
  ticketId: string
) {
  for (const [columnId, tickets] of Object.entries(columns)) {
    const ticket = tickets.find((item) => item.id === ticketId)

    if (ticket) {
      return { columnId, ticket }
    }
  }

  return null
}

export function TicketBoard({
  initialTickets,
  initialScope,
  viewToggle,
  assigneeId,
}: {
  /** 团队页负载表下钻带来的负责人，锁死后只看他名下的卡 */
  assigneeId?: string
  /** 看板与表格的切换控件，由页面塞进来，两个视图各自摆在自己的头部 */
  viewToggle?: ReactNode
  /** 路由 loader 在 SSR 那一趟已经取好的首屏数据 */
  initialTickets?: TicketListResult
  /** loader 取数时用的作用域。跟当前 URL 不一致说明用户刚切了作用域，此时不能拿旧数据当初值 */
  initialScope?: string
}) {
  const { t } = useLanguage()
  const scope = useScope()
  const [priority, setPriority] = useState<SupportPriority | "all">("all")
  const [addOpen, setAddOpen] = useState(false)
  const [addColumnId, setAddColumnId] = useState<TicketStatus>("NEW")
  // 抽屉拿的是原始工单而不是卡片视图模型：抽屉要展示分类、级别、关联告警、
  // 创建时间这些卡片上没有的字段，再从视图模型反查一遍纯属绕路
  // 只存 id。打开时的那一栏不是工单状态：转走之后徽章和菜单都要跟当前状态走。
  const [detailId, setDetailId] = useState<string | null>(null)

  const params = useMemo(
    () => boardQueryParams(scope, assigneeId),
    [scope, assigneeId]
  )
  const { data, isLoading, isError, error } = useTickets(
    params,
    scope === initialScope ? initialTickets : undefined
  )

  const updateStatus = useUpdateTicketStatus()
  const closureGate = useClosureGate()
  const deleteTicket = useDeleteTicket()

  const tickets = data?.items ?? []
  const detailTicket =
    tickets.find((ticket) => ticket.id === detailId) ?? null
  // 卡片上的 SLA 倒计时与「上次更新 xx 前」用的「现在」来自 state，挂载后才有，
  // 每分钟走一次；SSR 与首次水合都渲染不带时间的占位（规则同 sla-progress.tsx）
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(id)
  }, [])
  const ticketsByColumn = useMemo(() => groupByStatus(tickets, now), [tickets, now])

  /**
   * 优先级筛选在渲染期做，不进 state：筛掉的卡片仍然在数据里，清掉筛选就回来，
   * 拖动也只会重排看得见的那些。这条是模板原本的规矩，接真实数据后照旧。
   */
  const visibleByColumn = useMemo(() => {
    const next: Record<string, SupportTicket[]> = {}
    for (const [columnId, columnTickets] of Object.entries(ticketsByColumn)) {
      next[columnId] = columnTickets.filter(
        (ticket) => priority === "all" || ticket.priority === priority
      )
    }
    return next
  }, [ticketsByColumn, priority])

  const columns = useMemo(
    () =>
      STATUS_COLUMNS.map((column) => ({
        id: column.id,
        title: t(column.titleKey),
        description: t(column.descriptionKey),
        addLabel: columnCanCreateTicket(column.id) ? t("board.addNew") : "",
        iconClassName: column.iconClassName,
        icon: column.icon,
      })),
    [t]
  )
  const columnById = useMemo(
    () => new Map(columns.map((column) => [column.id, column])),
    [columns]
  )

  /**
   * 拖动落下时把状态改到目标栏。
   *
   * 走 Kanban 的 onMove 而不是 onValueChange：后者在拖动悬停到别的栏时就会触发，
   * 卡片还没松手就发了 PATCH，划过两栏会连发两次、第二次被乐观锁 409；onMove 只在
   * 松手时触发一次，同 ITSM 看板的接法。
   *
   * why 不做乐观更新：状态流转有一张状态机管着（server/services/ticket-state-machine.ts），
   * 非法的跳转后端会回 400。先把卡片挪过去再弹回来，比原地不动更让人困惑，何况
   * 「为什么弹回去」还得再解释一次。这里先用同一张表在本地判一次，不合法就当场
   * 说清楚哪一步不允许，合法才发请求，请求失败再由 invalidate 把真相拉回来。
   */
  const handleBoardMove = ({
    activeContainer,
    overContainer,
    event,
  }: KanbanMoveEvent) => {
    if (activeContainer === overContainer) return
    const source = tickets.find((ticket) => ticket.id === event.active.id)
    const target = overContainer as TicketStatus
    if (!source || source.status === target) return

    const fromLabel = t(`status.${source.status}`)
    const toLabel = t(`status.${target}`)

    if (!canTransition(source.status, target)) {
      toast.error(t("board.invalidTransition", fromLabel, toLabel))
      return
    }

    // 拖进「已解决 / 已关闭」先弹结案码；取消弹框卡片留在原栏（没做乐观更新，见上）
    closureGate.request(
      { status: target, subject: source.ticketNumber, defaultCode: source.closureCode },
      (closure) =>
        updateStatus.mutate(
          { id: source.id, status: target, closure },
          {
            onSuccess: () =>
              toast.success(t("board.moved", source.ticketNumber, toLabel)),
            onError: (mutationError: unknown) =>
              toast.error(
                t(
                  "board.moveFailed",
                  mutationError instanceof Error
                    ? mutationError.message
                    : String(mutationError)
                )
              ),
          }
        )
    )
  }

  const handleDelete = (ticket: Ticket) => {
    setDetailId(null)
    deleteTicket.mutate(ticket.id, {
      onSuccess: () => toast.success(t("tickets.deleteSuccess")),
      onError: (mutationError: unknown) =>
        toast.error(
          mutationError instanceof Error
            ? mutationError.message
            : t("tickets.deleteFailed")
        ),
    })
  }

  const handleAdd = (columnId: string) => {
    // 其它列的入口已经拿掉；这里再挡一次，避免旧调用把「处置中」写进打开的表单上下文
    if (!columnCanCreateTicket(columnId)) return
    setAddColumnId("NEW")
    setAddOpen(true)
  }

  const columnEntries = Object.entries(visibleByColumn)
  const columnIds = columnEntries.map(([columnId]) => columnId)

  // `w-full min-w-0`, not the block's `mx-auto max-w-[1280px]`: on the
  // owner's direction the board fills the content column like every other
  // page, which caps width at the shell rather than per page.
  //
  // `min-w-0` is what makes that safe. A flex item defaults to
  // `min-width: auto`, so the board stretched this section past the content
  // column and carried the page header with it, parking the New ticket button
  // off the right edge. With `min-w-0` the section stays in the column and the
  // board scrolls, which is what its scroll area was always for.
  return (
    <section className="flex w-full min-w-0 flex-col gap-4">
      <PageHeader
        page={t("tickets.title")}
        action={
          <div className="flex items-center gap-2">
            {viewToggle}
            <BoardToolbar priority={priority} onPriorityChange={setPriority} />
            <Button onClick={() => handleAdd("NEW")}>
              <PlusIcon data-icon="inline-start" aria-hidden="true" />
              {t("tickets.create")}
            </Button>
          </div>
        }
      />

      {isError ? (
        <BoardNotice
          tone="error"
          message={
            error instanceof Error ? error.message : t("tickets.loadFailed")
          }
        />
      ) : null}

      {!isError && !isLoading && tickets.length >= BOARD_LIMIT ? (
        <BoardNotice tone="info" message={t("board.limitReached", String(BOARD_LIMIT))} />
      ) : null}

      <Kanban
        value={visibleByColumn}
        // 数据只来自查询结果，栏顺序固定，onValueChange 没有东西可存
        onValueChange={() => {}}
        onMove={handleBoardMove}
        getItemValue={(item) => item.id}
        className="w-full max-w-full"
      >
        <BoardScrollArea>
          <SortableContext
            items={columnIds}
            strategy={horizontalListSortingStrategy}
          >
            <div
              data-slot="kanban-board"
              className="flex w-max items-start gap-5 py-1"
            >
              {columnEntries.map(([columnId, columnTickets]) => {
                const column = columnById.get(columnId as TicketStatus)

                if (!column) {
                  return null
                }

                return (
                  <SupportBoardColumn
                    key={columnId}
                    column={column}
                    tickets={columnTickets}
                    onAdd={handleAdd}
                    onOpen={(ticket) => setDetailId(ticket.id)}
                  />
                )
              })}
            </div>
          </SortableContext>
        </BoardScrollArea>

        <KanbanOverlay>
          {({ value, variant }) => {
            if (variant === "column") {
              const column = columnById.get(String(value) as TicketStatus)

              if (!column) {
                return null
              }

              return (
                <SupportBoardColumn
                  column={column}
                  tickets={visibleByColumn[String(value)] ?? []}
                  isOverlay
                  onAdd={handleAdd}
                  onOpen={(ticket) => setDetailId(ticket.id)}
                />
              )
            }

            const result = findTicket(ticketsByColumn, String(value))

            return result ? (
              // The drag overlay is a ghost; it is never clicked.
              <TicketCard ticket={result.ticket} isOverlay onOpen={() => {}} />
            ) : null
          }}
        </KanbanOverlay>
      </Kanban>

      <AddTicketSheet
        open={addOpen}
        onOpenChange={setAddOpen}
        columnId={addColumnId}
        onCreate={() => setAddOpen(false)}
      />

      <TicketDetailSheet
        ticket={detailTicket}
        onOpenChange={(open) => {
          if (!open) setDetailId(null)
        }}
        onDelete={handleDelete}
      />
      {closureGate.dialog}
    </section>
  )
}

/**
 * 页头下面那条通知带。
 *
 * 用模板的 Card 尺度而不是另造一个 Alert：这一页上所有成块的东西都是 Card，
 * 通知带长得不一样只会让人以为它是别的什么控件。
 */
function BoardNotice({
  tone,
  message,
}: {
  tone: "error" | "info"
  message: string
}) {
  return (
    <div
      role="status"
      className={cn(
        "rounded-lg border px-3 py-2 text-sm",
        tone === "error"
          ? "border-destructive/30 bg-destructive/5 text-destructive"
          : "border-border bg-muted/40 text-muted-foreground"
      )}
    >
      {message}
    </div>
  )
}
