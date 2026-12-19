// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 报单人（CUSTOMER_USER）看到的工单详情：工单本身 + 与服务台的对话。
 *
 * why 不复用内部详情页：内部那页是处置全过程（时间线、内部评论、AI 研判、SLA、处置动作），
 * 后端给报单人的详情是白名单收窄过的（server/services/portal.ts REPORTER_TICKET_SELECT），
 * 塞进内部页面只会到处缺字段；而且右栏那些面板每一个都会去打报单人被门禁拒掉的接口。
 *
 * 对话里只有对外评论（后端只返回 isInternal=false 的），作者只有显示名与「是不是我」。
 * 发评论走同一个 POST /comments，后端对报单人强制为对外评论，这里也不给「内部」开关。
 *
 * 外壳与内部详情页同一套 `Frame stacked spacing="sm"`。
 */

import { useState } from "react"
import { Link } from "@tanstack/react-router"
import { ArrowLeftIcon, SendIcon } from "lucide-react"
import Markdown from "react-markdown"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { useWorkspacePrefs } from "@/features/account/workspace-prefs"
import { Badge } from "@/components/reui/badge"
import { Frame, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { hardLineBreaks, MARKDOWN_COMPONENTS } from "@/features/shared/markdown"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"
import { PageHeader } from "@/features/shared/page-header"
import { useAddComment } from "@/features/tickets/api"
import { TicketPriorityBadge, TicketStatusBadge } from "@/features/tickets/components/ticket-columns"

import { usePortalTicket, type PortalComment, type PortalTicketDetail } from "../api"

export function PortalTicketDetailPage({ ticketId, initialData }: { ticketId: string; initialData: PortalTicketDetail }) {
  const { t } = useLanguage()
  const dateLocale = useDateLocale()
  const { data } = usePortalTicket(ticketId, initialData)
  const ticket = data ?? initialData

  return (
    <div className="@container mx-auto flex w-full max-w-[71rem] flex-col gap-5">
      <PageHeader
        portalHome
        page={ticket.ticketNumber}
        action={
          <Button variant="outline" nativeButton={false} render={<Link to="/portal" />}>
            <ArrowLeftIcon aria-hidden="true" />
            {t("portal.backToPortal")}
          </Button>
        }
      />

      <Frame stacked spacing="sm" className="w-full">
        <FrameHeader className="flex flex-col gap-2">
          <FrameTitle className="tracking-tight">{ticket.title}</FrameTitle>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <TicketStatusBadge status={ticket.status} t={t} />
            <TicketPriorityBadge priority={ticket.priority} t={t} />
            <span>
              {t("portal.colSubmittedAt")} {formatDateTime(ticket.createdAt, dateLocale)}
            </span>
          </div>
        </FrameHeader>
        <FramePanel>
          {ticket.description ? (
            <div className="flex flex-col gap-3 text-sm leading-relaxed text-foreground/85">
              <Markdown components={MARKDOWN_COMPONENTS}>
                {hardLineBreaks(ticket.description)}
              </Markdown>
            </div>
          ) : (
            <p className="text-sm text-foreground/85">{t("common.none")}</p>
          )}
        </FramePanel>
      </Frame>

      <Conversation ticket={ticket} />
    </div>
  )
}

/** 对话列表（纯展示）：署名只有「我 / 服务台 / 系统」，没有「内部」标记 —— 后端本就不给内部评论 */
export function PortalCommentList({ comments }: { comments: PortalComment[] }) {
  const { t } = useLanguage()
  const dateLocale = useDateLocale()
  if (comments.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("portal.conversationEmpty")}</p>
  }
  return (
    <ul className="flex flex-col gap-3">
      {comments.map((comment) => (
        <li key={comment.id} className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {comment.author === "me" ? (
              <Badge variant="secondary">{t("portal.you")}</Badge>
            ) : comment.author === "service_desk" ? (
              <Badge variant="info-light">{t("portal.serviceDesk")}</Badge>
            ) : (
              <Badge variant="outline">{t("detail.system")}</Badge>
            )}
            <span>{formatDateTime(comment.createdAt, dateLocale)}</span>
          </div>
          <p className="text-sm whitespace-pre-wrap text-foreground/85">{comment.content}</p>
        </li>
      ))}
    </ul>
  )
}

function Conversation({ ticket }: { ticket: PortalTicketDetail }) {
  const { t } = useLanguage()
  const { spellcheck } = useWorkspacePrefs()
  const addComment = useAddComment(ticket.id)
  const [content, setContent] = useState("")

  function submit() {
    addComment.mutate(
      { content: content.trim(), isInternal: false, mentions: [] },
      {
        onSuccess: () => {
          toast.success(t("detail.commentSuccess"))
          setContent("")
        },
        onError: (error) => toast.error(error instanceof Error ? error.message : t("detail.commentFailed")),
      }
    )
  }

  return (
    <Frame stacked spacing="sm" className="w-full">
      <FrameHeader>
        <FrameTitle>
          {t("portal.conversation")}
          <span className="ml-2 text-xs font-normal text-muted-foreground tabular-nums">{ticket.comments.length}</span>
        </FrameTitle>
      </FrameHeader>
      <FramePanel className="flex flex-col gap-4">
        <PortalCommentList comments={ticket.comments} />

        <div className="flex flex-col gap-2">
          <Textarea
            className="min-h-24"
            spellCheck={spellcheck}
            rows={3}
            value={content}
            aria-label={t("portal.replyPlaceholder")}
            placeholder={t("portal.replyPlaceholder")}
            onChange={(event) => setContent(event.target.value)}
          />
          <div className="flex justify-end">
            <Button type="button" disabled={!content.trim() || addComment.isPending} onClick={submit}>
              <SendIcon aria-hidden />
              {addComment.isPending ? t("detail.commentSending") : t("detail.commentSend")}
            </Button>
          </div>
        </div>
      </FramePanel>
    </Frame>
  )
}
