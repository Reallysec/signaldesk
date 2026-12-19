// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `solution-agents-3`.
 * Source: https://reui.io/r/base-nova/solution-agents-3.json (components/run-trace.tsx)
 * Preview: https://reui.io/preview/base/solution-agents-3
 *
 * The block's Step Trace: a ReUI Timeline, one item per step, each step's
 * detail folded in a nested `Frame stacked dense` Collapsible. Classes
 * verbatim. 外面的 Frame 壳由活动卡片（activity-frame.tsx）提供。
 *
 * 数据换成工单时间线（GET /api/tickets/:id 的 timeline）：
 *   step            -> 一条时间线记录，按时间正序（最早在上，跟 block 的 step 1..n 一致）
 *   step.title      -> 动作的中文名（status.* / detail.timeline.* 键），duration -> 发生时间
 *   completed/active/failed -> 已发生 / 最后一条 / SLA_BREACHED 那条红色
 *   tool calls 折叠区 -> 记录的 description，加 metadata 的键值对；COMMENTED 记录
 *                       对上同一秒的评论正文
 *   block 里失败步骤的 Alert + Retry -> SLA_BREACHED 记录带 destructive Alert，
 *                       没有可重试的动作，Alert 不带 AlertAction
 */

import { Fragment, useMemo } from "react"
import {
  ArrowUpRightIcon,
  BotIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleDotIcon,
  ListChecksIcon,
  MailIcon,
  MessageSquareIcon,
  PaperclipIcon,
  SparklesIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { cn } from "@/lib/utils"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { Badge } from "@/components/reui/badge"
import { Frame, FrameHeader, FramePanel } from "@/components/reui/frame"
import {
  Timeline,
  TimelineContent,
  TimelineHeader,
  TimelineIndicator,
  TimelineItem,
  TimelineSeparator,
  TimelineTitle,
} from "@/components/reui/timeline"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"
import {
  describeEscalationEvent,
  describeOwnershipMove,
  fallbackReasonLabel,
} from "@/features/automation/sla/escalation-labels"

import type { TicketComment, TicketTimelineEntry } from "../../api"

/** 动作 -> 字典键与图标。没列的动作显示原始 action 名 */
const ACTION_META: Record<string, { key: string; icon: React.ReactNode }> = {
  CREATED: { key: "detail.tl.created", icon: <CheckIcon className="size-3" /> },
  STATUS_CHANGED: { key: "detail.tl.statusChanged", icon: <CheckIcon className="size-3" /> },
  ASSIGNED: { key: "detail.tl.assigned", icon: <CheckIcon className="size-3" /> },
  UNASSIGNED: { key: "detail.tl.unassigned", icon: <CheckIcon className="size-3" /> },
  GROUP_CHANGED: { key: "detail.tl.groupChanged", icon: <CheckIcon className="size-3" /> },
  COMMENTED: { key: "detail.tl.commented", icon: <MessageSquareIcon className="size-3" /> },
  ESCALATED: { key: "detail.tl.escalated", icon: <ArrowUpRightIcon className="size-3" /> },
  // SLA 升级策略触发（server/services/escalation-runner.ts）
  SLA_ESCALATED: { key: "detail.tl.slaEscalated", icon: <ArrowUpRightIcon className="size-3" /> },
  SLA_ATTACHED: { key: "detail.tl.slaAttached", icon: <CheckIcon className="size-3" /> },
  SLA_BREACHED: { key: "detail.tl.slaBreached", icon: <XIcon className="size-3" /> },
  SLA_UPDATED: { key: "detail.tl.slaUpdated", icon: <CheckIcon className="size-3" /> },
  AI_ANALYZED: { key: "detail.tl.aiAnalyzed", icon: <SparklesIcon className="size-3" /> },
  ATTACHMENT_ADDED: { key: "detail.tl.attachmentAdded", icon: <PaperclipIcon className="size-3" /> },
  ATTACHMENT_REMOVED: { key: "detail.tl.attachmentRemoved", icon: <PaperclipIcon className="size-3" /> },
  RELATION_ADDED: { key: "detail.tl.relationAdded", icon: <CheckIcon className="size-3" /> },
  RELATION_REMOVED: { key: "detail.tl.relationRemoved", icon: <CheckIcon className="size-3" /> },
  UPDATED: { key: "detail.tl.updated", icon: <CheckIcon className="size-3" /> },
  AI_TRIAGED: { key: "detail.tl.aiTriaged", icon: <SparklesIcon className="size-3" /> },
  AI_INVESTIGATED: { key: "detail.tl.aiInvestigated", icon: <SparklesIcon className="size-3" /> },
  EMAIL_REPLIED: { key: "detail.tl.emailReplied", icon: <MailIcon className="size-3" /> },
  // 服务台对外评论的出站邮件回复（server/services/mail-reply.ts）
  EMAIL_REPLY_SENT: { key: "detail.tl.emailReplySent", icon: <MailIcon className="size-3" /> },
  EMAIL_REPLY_FAILED: { key: "detail.tl.emailReplyFailed", icon: <TriangleAlertIcon className="size-3" /> },
  AI_INVESTIGATION_ABANDONED: { key: "detail.tl.aiInvestigationAbandoned", icon: <TriangleAlertIcon className="size-3" /> },
  // AI 值班处置动作的状态流转（server/ee/soc/actions/notes.ts 的 TIMELINE_EVENTS）
  AI_ACTION_PROPOSED: { key: "detail.tl.aiActionProposed", icon: <BotIcon className="size-3" /> },
  AI_ACTION_APPROVED: { key: "detail.tl.aiActionApproved", icon: <CheckIcon className="size-3" /> },
  AI_ACTION_REJECTED: { key: "detail.tl.aiActionRejected", icon: <XIcon className="size-3" /> },
  AI_ACTION_EXECUTED: { key: "detail.tl.aiActionExecuted", icon: <BotIcon className="size-3" /> },
  AI_ACTION_ROLLED_BACK: { key: "detail.tl.aiActionRolledBack", icon: <CheckIcon className="size-3" /> },
  AI_ACTION_FAILED: { key: "detail.tl.aiActionFailed", icon: <TriangleAlertIcon className="size-3" /> },
  AI_ACTION_BREAKER_TRIPPED: { key: "detail.tl.aiActionBreakerTripped", icon: <TriangleAlertIcon className="size-3" /> },
  ASSETS_LINKED: { key: "detail.tl.assetsLinked", icon: <CheckIcon className="size-3" /> },
  PLAYBOOK_APPLIED: { key: "detail.tl.playbookApplied", icon: <ListChecksIcon className="size-3" /> },
  // Telegram 群里 /ask 与开放接口报失败（server/services/soc/telegram/commands.ts、server/services/open-comments.ts）
  AI_FOLLOWUP_REQUESTED: { key: "detail.tl.aiFollowupRequested", icon: <SparklesIcon className="size-3" /> },
  AI_FOLLOWUP_FAILED: { key: "detail.tl.aiFollowupFailed", icon: <TriangleAlertIcon className="size-3" /> },
}

/** metadata.source 标出的操作来源（群命令、开放接口写回）；网页端操作不带，不显示 */
const SOURCE_BADGE: Record<string, { key: string; fallback: string }> = {
  telegram: { key: "detail.tl.fromTelegram", fallback: "来自 Telegram" },
  open_api: { key: "detail.tl.fromOpenApi", fallback: "来自开放接口" },
}

/**
 * 服务端 description 是中文；能按 metadata 重新拼的记录在这里本地化，拼不出来返回 null 回落到 description。
 *  - 转派（ASSIGNED / UNASSIGNED / GROUP_CHANGED）：「负责人 A → B；负责组 X → Y」，人名取记录当时的名字
 *  - 攻击链自动关联（RELATION_ADDED 且 metadata.attackChain）：同一实体的更高严重度告警另建单时两边互链
 */
function localizedDescription(
  entry: TicketTimelineEntry,
  metadata: Record<string, unknown>,
  t: (key: string, ...args: string[]) => string
): string | null {
  if (entry.action === "SLA_ESCALATED") return describeEscalationEvent(metadata, t)
  if (entry.action === "ASSIGNED" || entry.action === "UNASSIGNED" || entry.action === "GROUP_CHANGED") {
    const moved = describeOwnershipMove(metadata, t)
    if (!moved || moved.length === 0) return null
    const text = moved.join(t("slaEsc.tl.sep"))
    // 删人连带取消指派：原因比「A → 未指派」更要紧，补在后面
    return metadata.reason === "USER_DELETED" ? `${text}${t("detail.tl.owner.userDeleted")}` : text
  }
  // 对端在查看人范围外：服务端已把单号摘掉，只给个数（hiddenLinkedCount）
  if (typeof metadata.hiddenLinkedCount === "number" && metadata.attackChain !== true) {
    const n = String(metadata.hiddenLinkedCount)
    if (entry.action === "RELATION_ADDED") return t("detail.tl.relationHidden", n)
    if (entry.action === "RELATION_REMOVED") return t("detail.tl.relationRemovedHidden", n)
  }
  if (entry.action === "RELATION_ADDED" && metadata.attackChain === true) {
    const entity = `${metadata.correlationField}=${metadata.correlationKey}`
    // 服务端把查看人看不到的对端单收成了个数（linkedCount），这里也只显示个数
    if (typeof metadata.linkedCount === "number") {
      return t("detail.tl.chainLinkedCount", entity, String(metadata.linkedCount))
    }
    const numbers = Array.isArray(metadata.relatedTicketNumbers) ? metadata.relatedTicketNumbers.join(", ") : ""
    if (!numbers) return null
    return t("detail.tl.chainLinked", entity, numbers)
  }
  return null
}

/** 同一秒内写下的评论就是这条 COMMENTED 记录对应的正文 */
function matchComment(entry: TicketTimelineEntry, comments: TicketComment[]) {
  const at = new Date(entry.createdAt).getTime()
  return comments.find((c) => Math.abs(new Date(c.createdAt).getTime() - at) < 2000) ?? null
}

function MetadataRows({ metadata }: { metadata: Record<string, unknown> }) {
  const rows = Object.entries(metadata).filter(
    ([, value]) => value !== null && value !== undefined && value !== ""
  )
  if (rows.length === 0) return null
  return (
    <div className="space-y-2.5 border-t pt-2.5">
      {rows.map(([key, value]) => (
        <div
          key={key}
          className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1"
        >
          <span className="text-foreground truncate font-mono text-xs font-medium">{key}</span>
          <span className="text-muted-foreground truncate text-xs tabular-nums">
            {typeof value === "object" ? JSON.stringify(value) : String(value)}
          </span>
        </div>
      ))}
    </div>
  )
}

/** 时间线本体，不带 Frame 壳：活动卡片的「历史」页签装它 */
export function TicketTimeline({
  timeline,
  comments,
}: {
  timeline: TicketTimelineEntry[]
  comments: TicketComment[]
}) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()

  // 接口按时间倒序给，block 的 step 是正序的，翻过来
  const steps = useMemo(() => [...timeline].reverse(), [timeline])

  return (
    <>
        {steps.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("detail.timelineEmpty")}</p>
        ) : (
          // 最后一条是「进行中」那盏灯，前面的都算完成
          <Timeline value={steps.length - 1}>
            {steps.map((entry, index) => {
              const meta = ACTION_META[entry.action]
              const failed = entry.action === "SLA_BREACHED"
              const comment = entry.action === "COMMENTED" ? matchComment(entry, comments) : null
              const isLast = index === steps.length - 1
              const metadata = entry.metadata ?? {}
              const hasBody = Boolean(comment) || Object.keys(metadata).length > 0 || failed
              // 升级策略 / 转派 / 攻击链关联按 metadata 本地化拼摘要（服务端 description 是中文）；兜底原因单独提示
              const isPolicyEscalation = entry.action === "SLA_ESCALATED"
              const description = localizedDescription(entry, metadata, t) ?? entry.description
              const fallback = isPolicyEscalation ? fallbackReasonLabel(metadata.fallbackReason, t) : null
              return (
                <TimelineItem key={entry.id} step={index + 1}>
                  <TimelineHeader>
                    <TimelineSeparator className="bg-border group-data-[orientation=vertical]/timeline:h-[calc(100%-1.25rem-0.5rem)] group-data-[orientation=vertical]/timeline:translate-y-6" />
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <TimelineTitle className="text-sm font-semibold">
                        {meta ? t(meta.key, entry.action) : entry.action}
                      </TimelineTitle>
                      <span className="text-muted-foreground text-xs tabular-nums">
                        {formatDateTime(entry.createdAt, dateLocale)}
                      </span>
                      {entry.isAutomatic ? (
                        <Badge variant="outline" size="sm">
                          <BotIcon aria-hidden />
                          {t("detail.tl.automatic", "自动")}
                        </Badge>
                      ) : null}
                      {typeof metadata.source === "string" && SOURCE_BADGE[metadata.source] ? (
                        <Badge variant="outline" size="sm">
                          {t(SOURCE_BADGE[metadata.source].key, SOURCE_BADGE[metadata.source].fallback)}
                        </Badge>
                      ) : null}
                    </div>
                    <TimelineIndicator
                      className={cn(
                        "bg-muted text-muted-foreground group-data-completed/timeline-item:bg-primary group-data-completed/timeline-item:text-primary-foreground flex size-5 items-center justify-center border-none",
                        failed && "bg-destructive/10 text-destructive dark:bg-destructive/20"
                      )}
                    >
                      {failed ? (
                        <XIcon className="size-3" />
                      ) : isLast ? (
                        <CircleDotIcon className="size-3" />
                      ) : (
                        meta?.icon ?? <CheckIcon className="size-3" />
                      )}
                    </TimelineIndicator>
                  </TimelineHeader>
                  <TimelineContent className="mt-2">
                    <Frame stacked dense spacing="sm">
                      <Collapsible defaultOpen={isLast || failed} className="group/collapsible">
                        <CollapsibleTrigger
                          type="button"
                          className="flex w-full"
                          aria-label={description}
                        >
                          <FrameHeader className="flex grow flex-row items-center justify-between gap-2">
                            <span className="text-muted-foreground min-w-0 truncate text-sm font-medium">
                              {description}
                            </span>
                            {hasBody ? (
                              <ChevronRightIcon
                                className="text-muted-foreground size-4 shrink-0 transition-transform duration-200 group-data-open/collapsible:rotate-90"
                                aria-hidden="true"
                              />
                            ) : null}
                          </FrameHeader>
                        </CollapsibleTrigger>
                        {hasBody ? (
                          <CollapsibleContent>
                            <FramePanel className="space-y-3">
                              {comment ? (
                                <Fragment>
                                  <p className="text-foreground/85 text-sm leading-5 whitespace-pre-wrap">
                                    {comment.content}
                                  </p>
                                  {comment.isInternal ? (
                                    <Badge variant="warning-outline" size="sm">
                                      {t("detail.commentInternal")}
                                    </Badge>
                                  ) : null}
                                </Fragment>
                              ) : null}
                              {entry.performedByName ? (
                                <p className="text-muted-foreground text-xs leading-5">
                                  {entry.performedByName}
                                </p>
                              ) : null}
                              {fallback ? (
                                <Alert variant="warning">
                                  <TriangleAlertIcon aria-hidden="true" />
                                  <AlertTitle>{t("slaEsc.tl.fallbackTitle")}</AlertTitle>
                                  <AlertDescription>{fallback}</AlertDescription>
                                </Alert>
                              ) : null}
                              <MetadataRows metadata={metadata} />
                              {failed ? (
                                <Alert variant="destructive">
                                  <TriangleAlertIcon aria-hidden="true" />
                                  <AlertTitle>{t("tickets.slaOverdue")}</AlertTitle>
                                  <AlertDescription>{entry.description}</AlertDescription>
                                </Alert>
                              ) : null}
                            </FramePanel>
                          </CollapsibleContent>
                        ) : null}
                      </Collapsible>
                    </Frame>
                  </TimelineContent>
                </TimelineItem>
              )
            })}
          </Timeline>
        )}
    </>
  )
}
