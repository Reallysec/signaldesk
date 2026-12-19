// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `solution-agents-3`.
 * Source: https://reui.io/r/base-nova/solution-agents-3.json (components/run-header.tsx)
 * Preview: https://reui.io/preview/base/solution-agents-3
 *
 * Content-level secondary header (navbar-5 run-control grammar, non-sticky):
 * left is the queue context and run identity, right is the live action bar.
 * Structure and classes are the block's; only the data and what the buttons do
 * changed:
 *
 *   Run Queue / RUN-4822 [Failed]   -> 工单 / TKT-… [状态徽章]
 *   agent · environment             -> 标题 · 分类
 *   watching owners avatar group    -> 关注人头像组（真实 watchers）
 *   Approve (outline)               -> AI 分析
 *   Retry Step (primary)            -> 流转状态（下拉，只列状态机允许的目标）
 *   Pause (icon)                    -> 关注 / 取消关注
 *   More: Export / Copy id          -> 复制单号 / 删除
 *
 * Control size: the block ships `size="sm"` / `icon-sm`, which is 28px under
 * base-nova; this template's tier is 32px (see bulk-action-bar.tsx for the
 * measurement), so every control here is `default` / `icon`.
 */

import { getRouteApi, Link, useNavigate } from "@tanstack/react-router"
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  MoreHorizontalIcon,
  SparklesIcon,
  Trash2Icon,
} from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard"
import { isManager } from "@/lib/roles"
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
import { Avatar, AvatarFallback, AvatarGroup } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Separator } from "@/components/ui/separator"

import {
  useAddWatcher,
  useAiAnalyze,
  useDeleteTicket,
  useRemoveWatcher,
  useUpdateTicketStatus,
  useWatchers,
  VALID_TRANSITIONS,
  type TicketDetail,
  type TicketStatus,
} from "../../api"
import { useClosureGate } from "../close-ticket-dialog"
import { TicketStatusBadge } from "../ticket-columns"

// 删除入口按角色隐藏；用 _app 的 loader 而不是 auth store，SSR 期间 store 是空的
const appRoute = getRouteApi("/_app")

function initials(name: string) {
  return name.trim().slice(0, 2).toUpperCase()
}

export function TicketHeader({
  ticket,
  currentUserId,
}: {
  ticket: TicketDetail
  currentUserId: string | null
}) {
  const { t } = useLanguage()
  const navigate = useNavigate()
  const { copyToClipboard } = useCopyToClipboard()
  const { data: watchers = [] } = useWatchers(ticket.id)
  const addWatcher = useAddWatcher(ticket.id)
  const removeWatcher = useRemoveWatcher(ticket.id)
  const updateStatus = useUpdateTicketStatus()
  const closureGate = useClosureGate()
  const analyze = useAiAnalyze(ticket.id)
  const deleteTicket = useDeleteTicket()
  const { user } = appRoute.useLoaderData()
  // DELETE /api/tickets/:id 后端只放行 SOC_MANAGER / OPS_ADMIN
  const canDelete = isManager(user?.role)

  const watching = currentUserId ? watchers.some((w) => w.userId === currentUserId) : false
  const nextStates = VALID_TRANSITIONS[ticket.status] ?? []

  function moveTo(status: TicketStatus) {
    // 去 RESOLVED / CLOSED 先选结案码（useClosureGate），其他状态直接改
    closureGate.request(
      { status, subject: ticket.ticketNumber, defaultCode: ticket.closureCode },
      (closure) =>
        updateStatus.mutate(
          { id: ticket.id, status, closure },
          {
            onSuccess: () =>
              toast.success(t("board.moved", ticket.ticketNumber, t(`status.${status}`))),
            onError: (error: unknown) =>
              toast.error(
                t("board.moveFailed", error instanceof Error ? error.message : String(error))
              ),
          }
        )
    )
  }

  function toggleWatch() {
    if (!currentUserId) return
    const mutation = watching ? removeWatcher : addWatcher
    mutation.mutate(currentUserId, {
      onSuccess: () => toast.success(watching ? t("watcher.removed") : t("watcher.added")),
      onError: (e) => toast.error(e instanceof Error ? e.message : t("common.saveFailed")),
    })
  }

  function runAnalyze() {
    analyze.mutate(undefined, {
      onSuccess: (data) =>
        toast.success(t("detail.aiSuccess"), {
          description: data
            ? `${data.model} · ${data.tokensUsed} tokens · ${data.durationMs}ms`
            : undefined,
        }),
      onError: (e) =>
        toast.error(t("detail.aiFailed"), {
          description: e instanceof Error ? e.message : undefined,
        }),
    })
  }

  function handleDelete() {
    deleteTicket.mutate(ticket.id, {
      onSuccess: () => {
        toast.success(t("tickets.deleteSuccess"))
        navigate({ to: "/tickets" })
      },
      onError: (e) => toast.error(e instanceof Error ? e.message : t("tickets.deleteFailed")),
    })
  }

  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      {/* Left: queue context + ticket identity */}
      <div className="flex min-w-0 items-center gap-1.5">
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label={t("detail.backToList")}
          render={<Link to="/tickets" />}
        >
          <ArrowLeftIcon className="size-4" aria-hidden="true" />
        </Button>
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-muted-foreground text-sm">{t("tickets.title")} /</span>
            <h2 className="text-foreground text-lg leading-tight font-semibold tracking-tight">
              {ticket.ticketNumber}
            </h2>
            <TicketStatusBadge status={ticket.status} t={t} />
          </div>
          <p className="text-muted-foreground min-w-0 truncate text-sm">
            {ticket.title}
            {ticket.category ? ` · ${ticket.category}` : ""}
          </p>
        </div>
      </div>

      {/* Right: watchers + action bar */}
      <div className="flex shrink-0 items-center gap-2">
        {watchers.length > 0 ? (
          <>
            <AvatarGroup aria-label={t("watcher.title")} className="-space-x-1">
              {watchers.slice(0, 4).map((w) => (
                <Avatar key={w.id} className="ring-background size-6 ring-2">
                  <AvatarFallback className="text-[10px]">{initials(w.user.name)}</AvatarFallback>
                </Avatar>
              ))}
            </AvatarGroup>
            <Separator orientation="vertical" className="my-auto h-4" />
          </>
        ) : null}

        <Button
          type="button"
          variant="outline"
          size="default"
          disabled={analyze.isPending}
          onClick={runAnalyze}
        >
          <SparklesIcon
            className={analyze.isPending ? "size-4 animate-pulse" : "size-4"}
            aria-hidden="true"
          />
          <span className="hidden md:block">
            {analyze.isPending ? t("detail.aiAnalyzing") : t("detail.aiBtn")}
          </span>
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button type="button" size="default" disabled={nextStates.length === 0} />}
          >
            <span>{t("tickets.changeStatus")}</span>
            <ChevronDownIcon className="size-4" aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={8} className="w-44">
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t("tickets.changeStatus")}</DropdownMenuLabel>
              {nextStates.map((next) => (
                <DropdownMenuItem key={next} onClick={() => moveTo(next as TicketStatus)}>
                  {t(`status.${next}`)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>

        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={watching ? t("watcher.unwatch") : t("watcher.watch")}
          disabled={!currentUserId || addWatcher.isPending || removeWatcher.isPending}
          onClick={toggleWatch}
        >
          {watching ? (
            <EyeOffIcon className="size-4" aria-hidden="true" />
          ) : (
            <EyeIcon className="size-4" aria-hidden="true" />
          )}
        </Button>

        <AlertDialog>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t("common.actions")}
                />
              }
            >
              <MoreHorizontalIcon className="size-4" aria-hidden="true" />
            </DropdownMenuTrigger>

            <DropdownMenuContent align="end" sideOffset={8} className="w-48">
              <DropdownMenuGroup>
                <DropdownMenuItem
                  onClick={() => {
                    copyToClipboard(ticket.ticketNumber)
                    toast.success(t("common.copied", "已复制"), {
                      description: ticket.ticketNumber,
                    })
                  }}
                >
                  <CopyIcon className="opacity-60" aria-hidden="true" />
                  {t("tickets.copyNumber", "复制工单编号")}
                </DropdownMenuItem>
                {canDelete ? (
                  <>
                    <DropdownMenuSeparator />
                    <AlertDialogTrigger
                      render={
                        <DropdownMenuItem variant="destructive">
                          <Trash2Icon className="opacity-60" aria-hidden="true" />
                          {t("common.delete")}
                        </DropdownMenuItem>
                      }
                    />
                  </>
                ) : null}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <AlertDialogContent size="default">
            <AlertDialogHeader>
              <AlertDialogTitle>{t("tickets.deleteTitle")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("tickets.deleteDesc", ticket.ticketNumber)}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={handleDelete}>
                {t("common.delete")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
      {closureGate.dialog}
    </header>
  )
}
