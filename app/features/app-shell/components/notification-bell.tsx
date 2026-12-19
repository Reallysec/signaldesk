// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Adapted from 21st `@ruixen.ui/notification-inbox-popover`.
 * Source: https://21st.dev/@ruixen.ui/components/notification-inbox-popover
 *
 * Layout kept: All / Unread tabs with the count, mark-all on the right, icon + title + time
 * rows with an unread dot. Changes:
 *   1. Radix → the project's Base UI popover / tabs, colours from the theme tokens.
 *   2. Data is GET /api/notifications. Rows are links (open in new tab works) and carry the
 *      message line, because "SLA 即将违约：TKT-…" alone does not say which node.
 *   3. The "View all" footer became "load more": there is no separate notifications page.
 */
import { useState, type MouseEvent } from "react"
import { useRouter } from "@tanstack/react-router"
import {
  AlarmClockIcon,
  AtSignIcon,
  BellIcon,
  CircleCheckIcon,
  MessageSquareIcon,
  ShieldAlertIcon,
  TicketIcon,
  TrendingUpIcon,
  UserCheckIcon,
  type LucideIcon,
} from "lucide-react"
import { toast } from "sonner"

import { cn } from "@/lib/utils"
import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useLanguage } from "@/context/language-provider"
import {
  useMarkNotificationsRead,
  useNotifications,
  useUnreadCount,
  type AppNotification,
} from "../notifications"

const TYPE_ICON: Record<string, LucideIcon> = {
  TICKET_ASSIGNED: UserCheckIcon,
  TICKET_UPDATED: TicketIcon,
  TICKET_COMMENTED: MessageSquareIcon,
  TICKET_ESCALATED: TrendingUpIcon,
  TICKET_RESOLVED: CircleCheckIcon,
  SLA_WARNING: AlarmClockIcon,
  SLA_BREACHED: ShieldAlertIcon,
  MENTION: AtSignIcon,
}

type Tab = "all" | "unread"

const countLabel = (count: number) => (count > 99 ? "99+" : String(count))

function timeAgo(iso: string, t: (key: string, ...args: string[]) => string) {
  const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000)
  if (minutes < 1) return t("notification.justNow")
  if (minutes < 60) return t("notification.minutesAgo", String(minutes))
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return t("notification.hoursAgo", String(hours))
  return t("notification.daysAgo", String(Math.floor(hours / 24)))
}

/** 只跳站内地址；`//host` 会被浏览器当成外站 */
const internalUrl = (url: string | null) =>
  url && url.startsWith("/") && !url.startsWith("//") ? url : null

export function NotificationBell() {
  const { t } = useLanguage()
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<Tab>("all")
  const { data: unread = 0 } = useUnreadCount()
  const markRead = useMarkNotificationsRead()
  const read = (id?: string) =>
    markRead.mutate(id, { onError: (error) => toast.error(error.message) })

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            className="relative"
            aria-label={
              unread > 0
                ? `${t("notification.title")}, ${t("notification.unread", countLabel(unread))}`
                : t("notification.title")
            }
            data-testid="notification-bell"
          />
        }
      >
        <BellIcon aria-hidden="true" />
        {unread > 0 ? (
          <Badge
            size="xs"
            radius="full"
            variant="destructive"
            className="absolute top-0 left-4 ring-2 ring-background tabular-nums"
            aria-hidden="true"
          >
            {countLabel(unread)}
          </Badge>
        ) : null}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[min(24rem,calc(100vw-1rem))] gap-0 p-0"
      >
        <PopoverTitle className="sr-only">{t("notification.title")}</PopoverTitle>
        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value as Tab)}
          className="gap-0"
        >
          <div className="flex items-center justify-between gap-2 border-b px-2 py-1.5">
            <TabsList className="bg-transparent">
              <TabsTrigger value="all" className="px-2.5">
                {t("notification.all")}
              </TabsTrigger>
              <TabsTrigger value="unread" className="px-2.5">
                {t("notification.tabUnread")}
                {unread > 0 ? (
                  <Badge size="sm" radius="full" variant="secondary" className="tabular-nums">
                    {countLabel(unread)}
                  </Badge>
                ) : null}
              </TabsTrigger>
            </TabsList>
            {unread > 0 ? (
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground"
                disabled={markRead.isPending}
                onClick={() => read()}
              >
                {t("notification.markAllRead")}
              </Button>
            ) : null}
          </div>
          {(["all", "unread"] as const).map((value) => (
            <TabsContent key={value} value={value}>
              <NotificationList
                unreadOnly={value === "unread"}
                onOpen={(item) => {
                  if (!item.isRead) read(item.id)
                  if (internalUrl(item.actionUrl)) setOpen(false)
                }}
              />
            </TabsContent>
          ))}
        </Tabs>
      </PopoverContent>
    </Popover>
  )
}

function NotificationList({
  unreadOnly,
  onOpen,
}: {
  unreadOnly: boolean
  onOpen: (item: AppNotification) => void
}) {
  const { t } = useLanguage()
  const query = useNotifications(unreadOnly)
  // 翻页期间来了新通知，后一页会重复带上前一页末尾那几条
  const items = [
    ...new Map(
      (query.data?.pages ?? []).flatMap((p) => p.items).map((n) => [n.id, n])
    ).values(),
  ]

  if (query.isPending) {
    return (
      <div className="flex justify-center py-10">
        <Spinner aria-label={t("common.loading")} />
      </div>
    )
  }
  if (query.isError && items.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 py-8 text-muted-foreground" role="alert">
        {t("notification.fetchError")}
        <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    )
  }
  if (items.length === 0) {
    return (
      <p className="py-10 text-center text-muted-foreground">
        {t(unreadOnly ? "notification.emptyUnread" : "notification.empty")}
      </p>
    )
  }

  return (
    <div className="max-h-[min(28rem,70vh)] overflow-y-auto overscroll-contain">
      <ul className="divide-y">
        {items.map((item) => (
          <li key={item.id}>
            <NotificationRow item={item} onOpen={onOpen} />
          </li>
        ))}
      </ul>
      {query.hasNextPage ? (
        <div className="border-t p-1.5">
          <Button
            variant="ghost"
            size="sm"
            className="w-full"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {t("notification.loadMore")}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

function NotificationRow({
  item,
  onOpen,
}: {
  item: AppNotification
  onOpen: (item: AppNotification) => void
}) {
  const { t } = useLanguage()
  const router = useRouter()
  const url = internalUrl(item.actionUrl)
  const Icon = TYPE_ICON[item.type] ?? BellIcon
  const className =
    "flex w-full items-start gap-3 px-3 py-2.5 text-left transition-colors outline-none hover:bg-accent focus-visible:bg-accent"
  const body = (
    <>
      <Icon
        aria-hidden="true"
        className={cn(
          "mt-0.5 size-4 shrink-0 text-muted-foreground",
          item.priority === "URGENT" && "text-destructive"
        )}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn(
            "line-clamp-2 break-words",
            item.isRead ? "text-foreground/80" : "font-medium"
          )}
        >
          {item.title}
        </span>
        <span className="truncate text-xs text-muted-foreground">{item.message}</span>
        <time dateTime={item.createdAt} className="text-xs text-muted-foreground">
          {timeAgo(item.createdAt, t)}
        </time>
      </span>
      {item.isRead ? null : (
        <span className="mt-1.5 size-2 shrink-0 rounded-full bg-primary">
          <span className="sr-only">{t("notification.tabUnread")}</span>
        </span>
      )}
    </>
  )

  if (!url) {
    return (
      <button type="button" className={className} onClick={() => onOpen(item)}>
        {body}
      </button>
    )
  }
  // 普通 <a> 而不是 <Link to>：actionUrl 是带查询串的完整地址（/oncall?page=…），
  // Link 的 to 不解析查询串
  const onClick = (event: MouseEvent) => {
    onOpen(item)
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    router.history.push(url)
  }
  return (
    <a href={url} className={className} onClick={onClick}>
      {body}
    </a>
  )
}
