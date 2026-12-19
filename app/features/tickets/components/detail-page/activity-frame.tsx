// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 活动：评论 / 历史 / 工时三个页签装在一张卡里，Jira 详情页底部 Activity 那一块
 * 的排法。为什么合并：这三样都是「随时间追加的记录」，分三张卡摞着，读一张单
 * 要滚三屏；合成页签后卡片只有一张，评论（最常看的）默认打开。
 *
 * 外壳仍是 solution-agents-3 的 `Frame stacked spacing="sm"`，页签是模板 Tabs 的
 * line 变体，跟抽屉里那排一样。
 */

import { useState } from "react"

import { useLanguage } from "@/context/language-provider"
import {
  Frame,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"

import { emailSourcesOf, mailReplyStatusOf, type TicketDetail } from "../../api"
import { CommentsPanel } from "../detail/comments-panel"
import { WorklogPanel } from "../detail/worklog-panel"
import { TicketTimeline } from "./ticket-trace"

type ActivityTab = "comments" | "history" | "worklog"

export function ActivityFrame({ ticket }: { ticket: TicketDetail }) {
  const { t } = useLanguage()
  const [tab, setTab] = useState<ActivityTab>("comments")

  return (
    <Frame stacked spacing="sm" className="w-full">
      <FrameHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <FrameTitle>{t("detail.activity", "活动")}</FrameTitle>
        <Tabs value={tab} onValueChange={(next) => setTab(next as ActivityTab)}>
          <TabsList variant="line" className="h-auto">
            <TabsTrigger value="comments">
              {t("detail.tabComments")}
              <span className="text-xs text-muted-foreground tabular-nums">{ticket.comments.length}</span>
            </TabsTrigger>
            <TabsTrigger value="history">
              {t("detail.tabTimeline")}
              <span className="text-xs text-muted-foreground tabular-nums">{ticket.timeline.length}</span>
            </TabsTrigger>
            <TabsTrigger value="worklog">{t("worklog.tab")}</TabsTrigger>
          </TabsList>
        </Tabs>
      </FrameHeader>
      <FramePanel>
        {tab === "comments" ? (
          <CommentsPanel
            ticketId={ticket.id}
            comments={ticket.comments}
            customerTicket={ticket.createdBy?.role === "CUSTOMER_USER"}
            emailFrom={emailSourcesOf(ticket.timeline)}
            mailReply={ticket.mailReply}
            mailReplyStatus={mailReplyStatusOf(ticket.timeline)}
            bare
          />
        ) : tab === "history" ? (
          <TicketTimeline timeline={ticket.timeline} comments={ticket.comments} />
        ) : (
          <WorklogPanel ticketId={ticket.id} bare />
        )}
      </FramePanel>
    </Frame>
  )
}
