// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 评论面板：旧页 comment-form.tsx（@提及、内部备注开关）加评论列表的移植。
 * 旧页列表用的是日志查看器，这里换成抽屉里那套 Avatar + 时间行，跟模板其它
 * 面板一个样子。
 */

import { COMMENT_BODY_MAX } from "../../../../../server/domain/text-limits"
import { useWorkspacePrefs } from "@/features/account/workspace-prefs"
import { useRef, useState } from "react"
import { AtSignIcon, EyeIcon, EyeOffIcon, LockIcon, MailCheckIcon, MailIcon, MailWarningIcon, SendIcon } from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Alert, AlertDescription } from "@/components/reui/alert"
import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"

import { useAddComment, useAssignableUsers, type MailReplyHint, type MailReplyStatus, type TicketComment } from "../../api"
import { spliceMention } from "./mention"
import { PanelEmpty, Section } from "./section"

export function CommentsPanel({
  ticketId,
  comments,
  customerTicket,
  emailFrom,
  mailReply,
  mailReplyStatus,
  frame,
  bare,
}: {
  ticketId: string
  comments: TicketComment[]
  /** 报单人是客户（CUSTOMER_USER）：开关停在「内部」时提示客户看不到、也不计首响 */
  customerTicket?: boolean
  /**
   * 邮件回信落成的评论 → 发件地址（emailSourcesOf）。显示名是信里自报的；地址同样可以伪造，
   * 标出来只是让人知道「这条来自邮件、不是同事在系统里写的」，不代表来源可信
   */
  emailFrom?: Record<string, string>
  /** 外部发件人邮件建单的单子：对外评论会邮件发给这个地址（TicketDetail.mailReply） */
  mailReply?: MailReplyHint | null
  /** 对外评论的邮件回复结果（mailReplyStatusOf） */
  mailReplyStatus?: Record<string, MailReplyStatus>
  /** 详情页用：渲染成 Frame 卡片 */
  frame?: boolean
  /** 活动卡片页签用：不带外壳 */
  bare?: boolean
}) {
  const { t} = useLanguage()
  const { spellcheck } = useWorkspacePrefs()
  const dateLocale = useDateLocale()
  const addComment = useAddComment(ticketId)
  const { data: users = [] } = useAssignableUsers()

  const [content, setContent] = useState("")
  // 默认内部：对外评论报单人在门户里看得到（D8），默认对外的话，分析员顺手写的内部讨论就直接给了客户。
  // 要回复客户时明确关掉开关，旁边会亮「客户可见」
  const [isInternal, setIsInternal] = useState(true)
  const [mentionQuery, setMentionQuery] = useState<string | null>(null)
  const [mentionPos, setMentionPos] = useState(0)
  // 从下拉里选中过的人（带 id），提交时按 id 报给后端：重名时按名字匹配会被后端判为歧义而不通知
  const [picked, setPicked] = useState<Array<{ id: string; name: string }>>([])
  // 必须是 ref：@提及插入要读当前光标位置，state 会慢一拍
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  // 同一次点击可能同时走 onClick 和 form submit。isPending 要等下一次渲染才变 true，挡不住这一拍。
  const sendingRef = useRef(false)

  const mentionHits =
    mentionQuery !== null
      ? users
          .filter(
            (u) =>
              u.name.toLowerCase().includes(mentionQuery.toLowerCase()) ||
              u.email.toLowerCase().includes(mentionQuery.toLowerCase())
          )
          .slice(0, 5)
      : []

  function handleInput(event: React.ChangeEvent<HTMLTextAreaElement>) {
    const value = event.target.value
    setContent(value)
    const cursor = event.target.selectionStart || 0
    const atMatch = value.slice(0, cursor).match(/@(\S*)$/)
    if (atMatch) {
      setMentionQuery(atMatch[1])
      setMentionPos(cursor - atMatch[0].length)
    } else {
      setMentionQuery(null)
    }
  }

  function insertMention(user: { id: string; name: string }) {
    if (mentionQuery === null) return
    setContent(spliceMention(content, mentionPos, mentionQuery, user.name))
    setMentionQuery(null)
    setPicked((current) =>
      current.some((p) => p.id === user.id) ? current : [...current, { id: user.id, name: user.name }]
    )
  }

  function submit() {
    const submitted = content.trim()
    if (!submitted || addComment.isPending || sendingRef.current) return
    sendingRef.current = true
    const internalAtSend = isInternal
    // 选过的人按 id 报（人名多半带空格，正则截不全，且可能重名）；
    // 正则只兜底手打的无空格名字，后端对名字只做精确且唯一的匹配
    const stillInText = picked.filter((p) => submitted.includes(`@${p.name}`))
    const typed = [...submitted.matchAll(/@(\S+)/g)]
      .map((m) => m[1])
      .filter((name) => !stillInText.some((p) => p.name.startsWith(name)))
    const mentions = [...new Set(typed)]
    const mentionUserIds = [...new Set(stillInText.map((p) => p.id))]
    addComment.mutate(
      { content: submitted, isInternal: internalAtSend, mentions, mentionUserIds },
      {
        onSettled: () => {
          sendingRef.current = false
        },
        onSuccess: () => {
          toast.success(t("detail.commentSuccess"))
          // 只清掉已经发出去的那一版。请求在途时若草稿又被改过，无条件清空会把
          // 下一条连同开关一起丢掉，而 toast 仍说成功。读 DOM：这时 state 还是提交时的闭包。
          const latest = textareaRef.current?.value ?? ""
          const keepDraft = latest.trim() !== submitted
          setMentionQuery(null)
          // 发完回到默认的「内部」：上一条对外回复不该让下一条也默认发给客户。保留草稿时同样要回，
          // 否则在途时写的内部讨论会停在「对外」。在途时手动改过开关的，以用户的选择为准
          setIsInternal((current) => (current === internalAtSend ? true : current))
          if (keepDraft) {
            setContent(latest)
            return
          }
          setContent("")
          setPicked([])
        },
        onError: (error) =>
          toast.error(error instanceof Error ? error.message : t("detail.commentFailed")),
      }
    )
  }

  return (
    <Section frame={frame} bare={bare} label={`${t("detail.tabComments")} (${comments.length})`}>
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <div className="relative">
          <Label htmlFor={`ticket-comment-${ticketId}`} className="sr-only">
            {t("detail.tabComments")}
          </Label>
          <Textarea
            id={`ticket-comment-${ticketId}`}
            className="min-h-28"
            spellCheck={spellcheck}
            ref={textareaRef}
            rows={3}
            maxLength={COMMENT_BODY_MAX}
            value={content}
            aria-keyshortcuts="Control+Enter"
            placeholder={t("detail.commentPlaceholder")}
            onChange={handleInput}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault()
                submit()
              }
            }}
          />
          {mentionQuery !== null && mentionHits.length > 0 ? (
            <div className="absolute right-0 bottom-full left-0 z-10 mb-1 rounded-md border bg-popover py-1 shadow-md">
              {mentionHits.map((u) => (
                <button
                  key={u.id}
                  type="button"
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm transition-colors hover:bg-accent"
                  onMouseDown={(event) => {
                    event.preventDefault()
                    insertMention(u)
                  }}
                >
                  <AtSignIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="font-medium">{u.name}</span>
                  <span className="text-xs text-muted-foreground">{u.email}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Switch
              id="comment-internal"
              checked={isInternal}
              onCheckedChange={(checked) => setIsInternal(checked === true)}
            />
            <Label
              htmlFor="comment-internal"
              className="flex cursor-pointer items-center gap-1.5 text-sm text-muted-foreground"
            >
              <LockIcon className="size-3.5" aria-hidden />
              {t("detail.commentInternal")}
            </Label>
            {!isInternal ? <CustomerVisibleBadge hint /> : null}
          </div>
          <Button
            type="submit"
            size="default"
            disabled={!content.trim() || addComment.isPending}
            aria-busy={addComment.isPending}
            onClick={(event) => {
              // 点击已经会触发表单 submit；这里拦住默认提交，避免同一次点击写两条评论
              event.preventDefault()
              submit()
            }}
          >
            <SendIcon aria-hidden />
            {addComment.isPending ? t("detail.commentSending") : t("detail.commentSend")}
          </Button>
        </div>
        {mailReply && !isInternal ? (
          mailReply.blocked ? (
            <Alert variant="warning">
              <MailWarningIcon aria-hidden />
              <AlertDescription>{t("detail.mailReplyBlocked")}</AlertDescription>
            </Alert>
          ) : (
            <Alert variant={mailReply.senderAuth === "pass" ? "info" : "warning"}>
              {mailReply.senderAuth === "pass" ? <MailIcon aria-hidden /> : <MailWarningIcon aria-hidden />}
              <AlertDescription className="break-all">
                {t("detail.mailReplyHint", mailReply.to)}
                {/* 伪造发件人建的单，回信会发到被冒用的真实地址：回复前提醒核实。没配可信认证服务器时
                    无从判断，只说「无法验证」，不说通过 */}
                {mailReply.senderAuth === "fail"
                  ? ` ${t("detail.mailReplyUnverified")}`
                  : mailReply.senderAuth === "unverifiable"
                    ? ` ${t("detail.mailReplyUnverifiable")}`
                    : null}
              </AlertDescription>
            </Alert>
          )
        ) : null}
        {customerTicket && isInternal ? (
          <Alert variant="warning">
            <EyeOffIcon aria-hidden />
            <AlertDescription>{t("detail.internalNotVisibleHint")}</AlertDescription>
          </Alert>
        ) : null}
      </form>

      {comments.length === 0 ? (
        <PanelEmpty>{t("detail.commentEmpty")}</PanelEmpty>
      ) : (
        <ul className="flex flex-col gap-3">
          {comments.map((comment) => (
            <li key={comment.id} className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">
                  {comment.authorName ?? t("detail.system")}
                </span>
                <span>{formatDateTime(comment.createdAt, dateLocale)}</span>
                {emailFrom && comment.id in emailFrom ? (
                  <Badge variant="outline" size="sm" className="max-w-64" title={emailFrom[comment.id]}>
                    <MailIcon aria-hidden />
                    <span className="truncate">
                      {t("detail.viaEmail")}
                      {emailFrom[comment.id]}
                    </span>
                  </Badge>
                ) : null}
                {comment.isInternal ? (
                  <Badge variant="warning-outline" size="sm">
                    <LockIcon aria-hidden />
                    {t("detail.commentInternal")}
                  </Badge>
                ) : (
                  <CustomerVisibleBadge />
                )}
                {mailReplyStatus?.[comment.id] === "sent" ? (
                  <Badge variant="success-outline" size="sm">
                    <MailCheckIcon aria-hidden />
                    {t("detail.mailReplySent")}
                  </Badge>
                ) : mailReplyStatus?.[comment.id] === "failed" ? (
                  <Badge variant="destructive-outline" size="sm">
                    <MailWarningIcon aria-hidden />
                    {t("detail.mailReplyFailed")}
                  </Badge>
                ) : null}
              </div>
              <p className="text-sm whitespace-pre-wrap text-foreground/85">
                {comment.content}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

/**
 * 「客户可见」标记：已有的对外评论上一个，写评论时切到对外也亮一个（带说明）。
 * 报单人在门户里看得到对外评论，这个标记让分析员每次都清楚哪些话客户会读到。
 */
export function CustomerVisibleBadge({ hint }: { hint?: boolean }) {
  const { t } = useLanguage()
  return (
    <Badge variant="info-outline" size="sm" title={t("detail.customerVisibleHint")}>
      <EyeIcon aria-hidden />
      {hint ? t("detail.customerVisibleHint") : t("detail.customerVisible")}
    </Badge>
  )
}
