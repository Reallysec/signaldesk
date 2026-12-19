// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `solution-agents-3`.
 * Source: https://reui.io/r/base-nova/solution-agents-3.json (components/run-detail.tsx)
 * Preview: https://reui.io/preview/base/solution-agents-3
 *
 * One run's full story: header with live actions, then the step trace (with
 * each step's tool calls inline) beside the row-editable run settings panel.
 * The `@container` wrapper and the `1 / @4xl:3` grid are the block's.
 *
 * 卡片顺序照 Jira / Zendesk / ServiceNow 工单详情的通行排法：
 *
 *   左栏 2/3「这张单是什么」自上而下：描述 -> 结案报告（已解决 / 关闭才有）->
 *        AI 分析 -> AI 调查 -> 附件 -> 关联工单 -> 原始日志 -> 活动（评论 / 历史 /
 *        工时三个页签一张卡，Jira 的 Activity）。先读事实与证据，最后看过程记录。
 *   右栏 1/3「这张单的状态」：属性（就地编辑）-> SLA 进度 -> SIEM 同步（有 Splunk
 *        告警才有）-> AI 处置（待审批的
 *        动作要人拍板，放在状态区第一屏）-> 处置剧本 -> 关注人 -> 升级。属性永远在
 *        第一屏右上，跟 Jira 的 Details 面板一个位置。
 *
 * 每块都是 `Frame stacked spacing="sm"`，跟 block 的 trace 与 facts 同一个壳。
 */

import Markdown from "react-markdown"

import { hardLineBreaks, MARKDOWN_COMPONENTS } from "@/features/shared/markdown"
import {
  Frame,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { useLanguage } from "@/context/language-provider"

import type { TicketDetail as TicketDetailData } from "../../api"
import { AiPanel } from "../detail/ai-panel"
import { AttachmentsPanel } from "../detail/attachments-panel"
import { RelationsPanel } from "../detail/relations-panel"
import { WatchersPanel } from "../detail/watchers-panel"
import { ActivityFrame } from "./activity-frame"
import { ClosingReportFrame } from "./closing-report-frame"
import { PlaybookFrame } from "./playbook-frame"
import { RawLogFrame } from "./raw-log-frame"
import { SiemSyncFrame } from "./siem-sync-frame"
import { SlaProgress } from "./sla-progress"
import { TicketFacts } from "./ticket-facts"
import { TicketHeader } from "./ticket-header"
import { ee } from "@/ee-registry"
import { EscalationPanel } from "../escalation-panel"

// AI 调查卡片、AI 处置面板是企业版能力（app/ee/），社区版构建里没有就不渲染
const InvestigationCard = ee.ticketInvestigationCard
const TicketActionsPanel = ee.ticketActionsPanel

export function TicketDetail({
  ticket,
  currentUserId,
}: {
  ticket: TicketDetailData
  currentUserId: string | null
}) {
  const { t } = useLanguage()

  return (
    <div className="@container flex w-full flex-col gap-4">
      <TicketHeader ticket={ticket} currentUserId={currentUserId} />

      <div className="grid grid-cols-1 items-start gap-4 @4xl:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-4 @4xl:col-span-2">
          <Frame stacked spacing="sm" className="w-full">
            <FrameHeader>
              <FrameTitle>{t("detail.description")}</FrameTitle>
            </FrameHeader>
            <FramePanel>
              {/* 描述允许 Markdown（告警接入与种子都写 **加粗** 列表），与 AI 面板同一套映射 */}
              {ticket.description ? (
                <div className="text-foreground/85 flex flex-col gap-3 text-sm leading-relaxed">
                  <Markdown components={MARKDOWN_COMPONENTS}>
                    {/* 告警接入与人手写的描述都按「一行一句」，单个换行按硬换行渲染 */}
                    {hardLineBreaks(ticket.description)}
                  </Markdown>
                </div>
              ) : (
                <p className="text-foreground/85 text-sm">{t("common.none")}</p>
              )}
            </FramePanel>
          </Frame>
          <ClosingReportFrame ticketId={ticket.id} status={ticket.status} />
          <AiPanel
            ticketId={ticket.id}
            summary={ticket.aiSummary}
            generatedAt={ticket.aiSummaryGeneratedAt}
            frame
          />
          {InvestigationCard && <InvestigationCard ticketId={ticket.id} />}
          <AttachmentsPanel ticketId={ticket.id} attachments={ticket.attachments} frame />
          <RelationsPanel ticketId={ticket.id} relations={ticket.relations} hiddenCount={ticket.hiddenRelationCount} frame />
          <RawLogFrame alerts={ticket.relatedAlerts ?? []} ticket={ticket} />
          <ActivityFrame ticket={ticket} />
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <TicketFacts ticket={ticket} />
          <SlaProgress sla={ticket.slaStatus} />
          <SiemSyncFrame alerts={ticket.relatedAlerts ?? []} />
          {TicketActionsPanel && <TicketActionsPanel ticketId={ticket.id} />}
          <PlaybookFrame ticketId={ticket.id} run={ticket.customFields?.playbookRun} />
          <WatchersPanel ticketId={ticket.id} currentUserId={currentUserId} frame />
          <EscalationPanel
            ticketId={ticket.id}
            currentLevel={ticket.currentLevel}
            escalations={ticket.escalations}
            frame
          />
        </div>
      </div>
    </div>
  )
}
