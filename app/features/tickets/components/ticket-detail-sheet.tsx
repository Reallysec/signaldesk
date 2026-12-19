// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * The panel behind a ticket card.
 *
 * `kanban-board-6` ships no detail view at all: its cards carry
 * `role="button"` and `tabindex="0"` from the Kanban primitive, so they
 * announce themselves as buttons to a screen reader and to the keyboard — and
 * then do nothing when you press them. Fifteen cards, none of them openable.
 * A board you cannot open a ticket from is not a help desk.
 *
 * Rather than invent a panel, this is the Escalation Queue's detail sheet with
 * a ticket's facts in it, which is what the owner asked for the last three
 * times a detail panel came up. Every part keeps its provenance:
 *
 *   `SheetContent` shell   -> the template's one sheet shell, `!` marks and all
 *   `Section`              -> @reui/sheet-11's Section, byte for byte
 *   `FactRow` + the `dl`   -> @reui/sheet-11's FactRow and its two-column grid
 *   Action bar             -> @reui/event-calendar-2's `bg-muted border-t` bar,
 *                             destructive left with `me-auto`, primary right
 *
 * 事实区下面是旧页 ticket-detail.tsx 的七个子面板（评论、关注人、附件、工时、
 * 关联工单、升级、AI 分析），装在模板的 Tabs（variant="line"）里，每个面板是
 * 一个 @reui/sheet-11 的 Section。列表行只有摘要字段，打开抽屉时再拉一次
 * GET /api/tickets/:id 取处置全过程；拉到之前面板显示骨架，事实区先用列表行的
 * 数据画出来，所以抽屉一打开就有内容。
 */

import { useState, type ReactElement, type ReactNode } from "react"
import { getRouteApi, Link } from "@tanstack/react-router"

import { Badge } from "@/components/reui/badge"
import { toast } from "sonner"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { AvatarImage } from "@/features/shared/avatar-image"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useLanguage } from "@/context/language-provider"
import { isManager } from "@/lib/roles"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"
import {
  emailSourcesOf,
  mailReplyStatusOf,
  useTicket,
  useUpdateTicketStatus,
  VALID_TRANSITIONS,
  type Ticket,
  type TicketDetail,
  type TicketStatus,
} from "../api"
import { Maximize2Icon, PencilIcon, TicketIcon, Trash2Icon } from "lucide-react"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useClosureGate } from "./close-ticket-dialog"
import { AiPanel } from "./detail/ai-panel"
import { AttachmentsPanel } from "./detail/attachments-panel"
import { CommentsPanel } from "./detail/comments-panel"
import { RelationsPanel } from "./detail/relations-panel"
import { FactRow, Section } from "./detail/section"
import { WatchersPanel } from "./detail/watchers-panel"
import { WorklogPanel } from "./detail/worklog-panel"
import { EscalationPanel } from "./escalation-panel"
import { drawerLiveStatus } from "@/features/shared/drawer-status"

// 当前用户给关注人面板的「关注 / 取消关注」用；取 _app 的 loader 而不是 auth store，
// SSR 期间 store 是空的
const appRoute = getRouteApi("/_app")

type PanelKey = "comments" | "watchers" | "attachments" | "worklog" | "relations" | "escalation" | "ai"

function DeleteConfirm({
  ticket,
  onDelete,
  children,
}: {
  ticket: Ticket
  onDelete: () => void
  children: ReactNode
}) {
  const { t } = useLanguage()
  return (
    <AlertDialog>
      <AlertDialogTrigger render={children as ReactElement} />
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("tickets.deleteTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("tickets.deleteDesc", ticket.ticketNumber)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onDelete}>
            {t("common.delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

type PanelDef = {
  key: PanelKey
  labelKey: string
  count?: (detail: TicketDetail) => number
}

const PANELS = ([
  { key: "comments", labelKey: "detail.tabComments", count: (d) => d.comments.length },
  { key: "watchers", labelKey: "watcher.title" },
  { key: "attachments", labelKey: "detail.tabAttachments", count: (d) => d.attachments.length },
  { key: "worklog", labelKey: "worklog.tab" },
  { key: "relations", labelKey: "detail.relatedTickets", count: (d) => d.relations.length },
  { key: "escalation", labelKey: "detail.escalateBtn", count: (d) => d.escalations.length },
  { key: "ai", labelKey: "detail.tabAi" },
] satisfies PanelDef[])

/** P1 与 P2 在卡片上就是红与橙，抽屉沿用同一套，别让同一张工单换个地方换个颜色 */
const PRIORITY_BADGE_VARIANT: Record<string, string> = {
  P1: "destructive-light",
  P2: "warning-light",
}

export function TicketDetailSheet({
  ticket,
  onOpenChange,
  onDelete,
}: {
  ticket: Ticket | null
  onOpenChange: (open: boolean) => void
  onDelete: (ticket: Ticket) => void
}) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()
  const updateStatus = useUpdateTicketStatus()
  const closureGate = useClosureGate()
  const { user } = appRoute.useLoaderData()
  // DELETE /api/tickets/:id 后端只放行 SOC_MANAGER / OPS_ADMIN，低权角色不给入口
  const canDelete = isManager(user?.role)
  const { data: detail } = useTicket(ticket?.id ?? null)
  const [panel, setPanel] = useState<PanelKey>("comments")

  const assignee = ticket?.assignee ?? null
  // 阶段跟菜单跟列表行。详情缓存会在抽屉关上后留下来，比刚刷新的列表旧。
  const liveStatus = drawerLiveStatus(detail?.status, ticket?.status)
  const stageLabel = liveStatus ? t(`status.${liveStatus}`) : ""

  /**
   * 能转到哪几个状态由状态机说了算，不是把七个状态都列出来让人试。
   *
   * 非法目标不显示比显示了再报错好：菜单本身就是规则的说明书，一个点了必定失败
   * 的选项等于在教用户一条不存在的路。
   */
  const nextStates = liveStatus ? VALID_TRANSITIONS[liveStatus] : []

  function moveTo(status: TicketStatus) {
    if (!ticket) return
    // 去 RESOLVED / CLOSED 先选结案码（useClosureGate），其他状态直接改
    closureGate.request(
      { status, subject: ticket.ticketNumber, defaultCode: ticket.closureCode },
      (closure) =>
        updateStatus.mutate(
          { id: ticket.id, status, closure },
          {
            onSuccess: () =>
              toast.success(
                t("board.moved", ticket.ticketNumber, t(`status.${status}`))
              ),
            onError: (error: unknown) =>
              toast.error(
                t(
                  "board.moveFailed",
                  error instanceof Error ? error.message : String(error)
                )
              ),
          }
        )
    )
  }

  return (
    <Sheet open={ticket !== null} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        showCloseButton={false}
        initialFocus={false}
        className="inset-y-4! right-4! left-auto z-50 flex h-[calc(100svh-2rem)]! w-[min(30rem,calc(100vw-2rem))]! max-w-[30rem]! flex-col gap-0 overflow-hidden rounded-xl border-0! bg-popover p-0 outline-none"
      >
        {/* Header - @reui/sheet-11's `min-h-11 px-5` bar. */}
        <SheetHeader className="shrink-0 gap-0 border-b p-0">
          <div className="flex min-h-10 items-center justify-between gap-2 px-5">
            <span className="inline-flex items-center gap-2 font-mono text-xs text-muted-foreground">
              <TicketIcon className="size-3.5" aria-hidden="true" />
              {ticket?.ticketNumber ?? ""}
            </span>
            <div className="flex items-center gap-1">
              {/* 抽屉是速览，处置全过程在 /tickets/:id 那一整页 */}
              {ticket ? (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-7 text-muted-foreground hover:text-foreground"
                  aria-label={t("detail.openPage", "打开详情页")}
                  render={<Link to="/tickets/$ticketId" params={{ ticketId: ticket.id }} />}
                >
                  <Maximize2Icon className="size-4" aria-hidden="true" />
                </Button>
              ) : null}
              <SheetCloseButton label={t("common.close")} />
            </div>
          </div>
        </SheetHeader>

        {ticket ? (
          <>
            <div className="min-h-0 flex-1">
              <ScrollArea className="h-full">
                <Section>
                  <div className="flex min-w-0 flex-col gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <SheetTitle className="min-w-0 text-base font-semibold">
                        {ticket.title}
                      </SheetTitle>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant={
                          (PRIORITY_BADGE_VARIANT[ticket.priority] ??
                            "outline") as never
                        }
                      >
                        {t(`priority.${ticket.priority}`)}
                      </Badge>
                      {stageLabel ? (
                        <Badge variant="outline" className="shrink-0">
                          {stageLabel}
                        </Badge>
                      ) : null}
                    </div>
                    {/* 摘要位放工单正文而不是「上次回复」：SignalDesk 的工单是
                        安全事件，正文写的是发生了什么，那才是打开抽屉要先读的 */}
                    <SheetDescription className="line-clamp-4 whitespace-pre-wrap">
                      {ticket.description}
                    </SheetDescription>
                  </div>
                </Section>

                <Separator className="opacity-60" />

                <Section label={t("tickets.sectionTicket")}>
                  <dl className="grid grid-cols-[7.5rem_1fr] gap-x-4 gap-y-2.5">
                    <FactRow
                      label={t("tickets.fieldCategory")}
                      value={ticket.category ?? t("common.none")}
                    />
                    <FactRow
                      label={t("tickets.fieldSource")}
                      value={t(`source.${ticket.source}`)}
                    />
                    <FactRow
                      label={t("tickets.fieldLevel")}
                      value={ticket.currentLevel ?? t("common.none")}
                    />
                    <FactRow
                      label={t("tickets.fieldSla")}
                      value={
                        ticket.slaStatus?.breached
                          ? t("tickets.slaOverdue")
                          : (ticket.slaStatus?.slaRuleName ?? t("common.none"))
                      }
                    />
                    <FactRow
                      label={t("tickets.fieldNumber")}
                      value={ticket.ticketNumber}
                      mono
                    />
                  </dl>
                </Section>

                <Separator className="opacity-60" />

                <Section label={t("tickets.sectionContext")}>
                  <dl className="grid grid-cols-[7.5rem_1fr] gap-x-4 gap-y-2.5">
                    <FactRow
                      label={t("tickets.fieldCustomer")}
                      value={ticket.customerName ?? t("common.none")}
                    />
                    <FactRow
                      label={t("tickets.fieldAlerts")}
                      value={ticket.relatedAlertIds.length}
                    />
                    <FactRow
                      label={t("tickets.fieldAssets")}
                      value={ticket.assetIds.length}
                    />
                    <FactRow
                      label={t("tickets.fieldCreated")}
                      value={formatDateTime(ticket.createdAt, dateLocale)}
                    />
                  </dl>
                </Section>

                <Separator className="opacity-60" />

                <Section label={t("tickets.sectionAssignee")}>
                  {assignee ? (
                    <div className="flex items-center gap-3">
                      <Avatar className="size-9 shrink-0">
                        <AvatarImage src={assignee.avatar ?? ""} alt="" />
                        <AvatarFallback>
                          {assignee.name.slice(0, 2)}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-foreground">
                          {assignee.name}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {ticket.currentLevel ?? ""}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {t("tickets.unassigned")}
                    </p>
                  )}
                </Section>

                <Separator className="opacity-60" />

                {/* 七个子面板。Tabs 是模板的 line 变体；七个标签在 30rem 的抽屉里
                    刚好挤一行，窄一点就换行，换行比横向滚动条好看 */}
                <Tabs value={panel} onValueChange={(next) => setPanel(next as PanelKey)}>
                  <div className="px-5 pt-3">
                    <TabsList variant="line" className="h-auto flex-wrap">
                      {PANELS.map(({ key, labelKey, count }) => (
                        <TabsTrigger key={key} value={key}>
                          {t(labelKey)}
                          {detail && count ? (
                            <span className="text-xs text-muted-foreground tabular-nums">
                              {count(detail)}
                            </span>
                          ) : null}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                  </div>
                  {detail && detail.id === ticket.id ? (
                    <>
                      <TabsContent value="comments">
                        <CommentsPanel
                          ticketId={ticket.id}
                          comments={detail.comments}
                          customerTicket={detail.createdBy?.role === "CUSTOMER_USER"}
                          emailFrom={emailSourcesOf(detail.timeline)}
                          mailReply={detail.mailReply}
                          mailReplyStatus={mailReplyStatusOf(detail.timeline)}
                        />
                      </TabsContent>
                      <TabsContent value="watchers">
                        <WatchersPanel ticketId={ticket.id} currentUserId={user?.userId ?? null} />
                      </TabsContent>
                      <TabsContent value="attachments">
                        <AttachmentsPanel ticketId={ticket.id} attachments={detail.attachments} />
                      </TabsContent>
                      <TabsContent value="worklog">
                        <WorklogPanel ticketId={ticket.id} />
                      </TabsContent>
                      <TabsContent value="relations">
                        <RelationsPanel ticketId={ticket.id} relations={detail.relations} hiddenCount={detail.hiddenRelationCount} />
                      </TabsContent>
                      <TabsContent value="escalation">
                        <EscalationPanel
                          ticketId={ticket.id}
                          currentLevel={detail.currentLevel}
                          escalations={detail.escalations}
                        />
                      </TabsContent>
                      <TabsContent value="ai">
                        <AiPanel
                          ticketId={ticket.id}
                          summary={detail.aiSummary}
                          generatedAt={detail.aiSummaryGeneratedAt}
                        />
                      </TabsContent>
                    </>
                  ) : (
                    <div className="flex flex-col gap-3 px-5 py-4">
                      <Skeleton className="h-16 w-full" />
                      <Skeleton className="h-4 w-2/3" />
                      <Skeleton className="h-4 w-1/2" />
                    </div>
                  )}
                </Tabs>
              </ScrollArea>
            </div>

            {/* @reui/event-calendar-2's action bar: destructive left with
                `me-auto`, primary right. The same bar the Escalation Queue,
                Contacts and Team panels end with. */}
            <div className="flex shrink-0 items-center gap-2 border-t bg-muted px-5 py-3">
              {canDelete ? (
                <DeleteConfirm ticket={ticket} onDelete={() => onDelete(ticket)}>
                  <Button type="button" variant="outline" className="me-auto">
                    <Trash2Icon className="size-4" aria-hidden="true" />
                    {t("common.delete")}
                  </Button>
                </DeleteConfirm>
              ) : (
                <span className="me-auto" />
              )}
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button type="button" disabled={nextStates.length === 0}>
                      <PencilIcon className="size-4" aria-hidden="true" />
                      {t("tickets.changeStatus")}
                    </Button>
                  }
                />
                <DropdownMenuContent align="end" className="w-44">
                  {/* Base UI 要求 Label 与 Item 包在 Group 里，缺了会抛
                      MenuGroupContext is missing，类型检查与 lint 都发现不了 */}
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>
                      {t("tickets.changeStatus")}
                    </DropdownMenuLabel>
                    {nextStates.map((next) => (
                      <DropdownMenuItem
                        key={next}
                        onClick={() => moveTo(next as TicketStatus)}
                      >
                        {t(`status.${next}`)}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </>
        ) : null}
        {/* 放在 SheetContent 里：嵌套对话框才能在侧栏的焦点圈里正常交互 */}
        {closureGate.dialog}
      </SheetContent>
    </Sheet>
  )
}
