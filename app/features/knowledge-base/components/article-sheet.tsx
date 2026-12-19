// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * The panel behind a guide link.
 *
 * `card-20` ships every guide as `<a href="#">` - a link that goes nowhere,
 * which is the one thing this template's Definition of done forbids outright.
 * The links are nav-shaped, so a toast would be a lie; they had to open
 * something real.
 *
 * This is the house detail sheet, the same one the Escalation Queue, Contacts,
 * Team and Tickets panels use: the shared `SheetContent` shell with its `!`
 * marks, @reui/sheet-11's `Section` and `FactRow`, and @reui/event-calendar-2's
 * `bg-muted border-t` action bar. Shell geometry, widths and `!` marks are
 * untouched.
 *
 * 取舍：模板抽屉里能从真实字段映射的留下，映射不了的整块去掉，不留空壳：
 *
 *   Visibility badge     去掉。没有 internal/public 字段，SOC 知识库全是内部的。
 *   Verification badge   换成状态徽章 DRAFT / PUBLISHED / ARCHIVED，档位跟工单
 *                        表的状态徽章同一套 `*-outline`。
 *   Freshness Alert      去掉。没有 verifiedOn，编一个日期就是撒谎。
 *   In this article      去掉。正文是 Markdown 字符串，没有带 id 的结构化章节
 *                        可以滚过去；按标题解析一遍目录不值当。
 *   Body                 `react-markdown` 渲染 content，段落、列表、代码块套
 *                        模板原来给 paragraph / steps / code 三种 block 的类名，
 *                        callout 没有 Markdown 对应物，Alert 组件随之不再引。
 *   Attachments          保留名字、类型、大小。没有下载接口，所以没有下载按钮：
 *                        按钮弹一个「下载已开始」的 toast 是模板那种到不了的链接。
 *   Usage                viewCount 与 helpfulCount 直接对上，沉在最底下。
 *   Was this helpful     模板明说不要（客户端家具），但后端有 feedback 接口且这
 *                        是任务要求，所以加回 action bar：有用 / 没用两个按钮。
 *
 * 数据由抽屉自己拉：列表接口没有正文，`?article=id` 出现时才打详情接口。详情
 * 接口每次调用 viewCount 自增，所以 staleTime 放在 api.ts 里给了五分钟。
 */

import {
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react"

import Markdown from "react-markdown"
import { formatBytes, MARKDOWN_COMPONENTS } from "@/features/shared/markdown"
import { Badge, type BadgeProps } from "@/components/reui/badge"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { formatDate, useDateLocale } from "@/features/shared/date-time"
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
import { Button } from "@/components/ui/button"
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { articleHref } from "./data"
import { canEditArticle } from "./knowledge-table"
import { getRouteApi } from "@tanstack/react-router"
import {
  useDeleteArticle,
  useKnowledgeArticle,
  useKnowledgeFeedback,
  type KnowledgeStatus,
} from "../api"
import {
  BookOpenIcon,
  CopyIcon,
  LinkIcon,
  PaperclipIcon,
  PencilIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  Trash2Icon,
} from "lucide-react"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"
import { copyText } from "@/lib/clipboard"

const appRoute = getRouteApi("/_app")

// @reui/sheet-11 `Section`, verbatim.
function Section({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 px-5 py-4">
      {label ? (
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {label}
          </h3>
        </div>
      ) : null}
      {children}
    </div>
  )
}

/** 跟 ticket-columns 的 TICKET_STATUS_BADGE_VARIANT 同一套档位 */
const ARTICLE_STATUS_BADGE_VARIANT: Record<
  KnowledgeStatus,
  BadgeProps["variant"]
> = {
  DRAFT: "warning-outline",
  PUBLISHED: "success-outline",
  ARCHIVED: "outline",
}

export function ArticleStatusBadge({ status }: { status: KnowledgeStatus }) {
  const { t } = useLanguage()
  return (
    <Badge variant={ARTICLE_STATUS_BADGE_VARIANT[status] ?? "outline"}>
      {t(`common.status.${status}`, status)}
    </Badge>
  )
}

/** 删除二次确认，跟 ticket-detail-sheet 的 DeleteConfirm 同一套 AlertDialog */
function DeleteConfirm({
  title,
  onDelete,
  children,
}: {
  title: string
  onDelete: () => void
  children: ReactNode
}) {
  const { t } = useLanguage()
  return (
    <AlertDialog>
      <AlertDialogTrigger render={children as ReactElement} />
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("common.deleteTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("common.deleteConfirmName", title)}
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

export function ArticleSheet({
  articleId,
  category,
  onOpenChange,
  onEdit,
  onDeleted,
}: {
  /** `?article=` 里的 id；null 时抽屉关着 */
  articleId: string | null
  /** The category this article sits under, shown as the placement path. */
  category: string | null
  onOpenChange: (open: boolean) => void
  onEdit: (id: string) => void
  /** 删除成功后由父级清掉 URL 里的 ?article */
  onDeleted: () => void
}) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()
  const { user } = appRoute.useLoaderData()
  const { data: article, isPending, isError } = useKnowledgeArticle(articleId)
  const feedback = useKnowledgeFeedback()
  const deleteArticle = useDeleteArticle()
  // 投过票的文章 id：同一篇不让连点，换一篇就能再投
  const [votedId, setVotedId] = useState<string | null>(null)

  const sendFeedback = (helpful: boolean) => {
    if (!article) return
    feedback.mutate(
      { id: article.id, helpful },
      {
        onSuccess: () => {
          setVotedId(article.id)
          toast.success(t("kb.feedbackThanks"))
        },
        onError: (error) => toast.error(error.message),
      }
    )
  }

  return (
    <Sheet open={articleId !== null} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        showCloseButton={false}
        initialFocus={false}
        className="inset-y-4! right-4! left-auto z-50 flex h-[calc(100svh-2rem)]! w-[min(34rem,calc(100vw-2rem))]! max-w-[34rem]! flex-col gap-0 overflow-hidden rounded-xl border-0! bg-popover p-0 outline-none"
      >
        {/* Header - @reui/sheet-11's `min-h-11 px-5` bar. The placement path is
            text, not a breadcrumb link: there is no per-category route. */}
        <SheetHeader className="shrink-0 gap-0 border-b p-0">
          <div className="flex min-h-10 items-center justify-between gap-2 px-5">
            <span className="inline-flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
              <BookOpenIcon className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">
                {t("kb.title")}
                {category ? (
                  <>
                    <span className="px-1 text-muted-foreground/60">/</span>
                    <span className="text-foreground">{category}</span>
                  </>
                ) : null}
              </span>
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <SheetCloseButton label={t("common.close")} />
            </div>
          </div>
        </SheetHeader>

        {/* 抽屉开着但详情还没到：标题与摘要占位，别让面板空一拍再跳出内容。
            SheetTitle 必须在，Base UI 的 Dialog 没有标题会报可访问性警告。 */}
        {articleId && isPending ? (
          <div className="flex flex-col gap-3 px-5 py-4">
            <SheetTitle className="sr-only">{t("common.loading")}</SheetTitle>
            <Skeleton className="h-5 w-3/4" />
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="mt-2 h-16 w-full" />
          </div>
        ) : null}

        {articleId && isError ? (
          <div className="flex flex-col gap-3 px-5 py-4">
            <SheetTitle className="text-base font-semibold">
              {t("kb.notFound")}
            </SheetTitle>
          </div>
        ) : null}

        {article ? (
          <>
            <div className="min-h-0 flex-1">
              {/* Keyed on the article so opening another one starts at the
                  top rather than mid-scroll through the old one. */}
              <ScrollArea key={article.id} className="h-full">
                <div className="flex flex-col gap-3 px-5 py-4">
                  <SheetTitle className="text-base font-semibold">
                    {article.title}
                  </SheetTitle>
                  <div className="flex flex-wrap items-center gap-2">
                    <ArticleStatusBadge status={article.status} />
                  </div>
                  <SheetDescription
                    render={<div />}
                    className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[0.8125rem] text-muted-foreground"
                  >
                    {(() => {
                      const author =
                        article.updatedByName ?? article.createdByName
                      return author ? (
                        <>
                          <Avatar className="size-5">
                            <AvatarFallback className="text-[0.625rem]">
                              {author.slice(0, 1)}
                            </AvatarFallback>
                          </Avatar>
                          <span>{author}</span>
                          <span aria-hidden="true">·</span>
                        </>
                      ) : null
                    })()}
                    <span>
                      {t("common.updated")}{" "}
                      {formatDate(article.updatedAt, dateLocale)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>v{article.version}</span>
                  </SheetDescription>
                </div>

                <Separator className="opacity-60" />

                {article.summary ? (
                  <>
                    <Section>
                      <div className="rounded-lg bg-muted px-4 py-3 text-sm leading-relaxed text-pretty text-foreground/85">
                        {article.summary}
                      </div>
                    </Section>
                    <Separator className="opacity-60" />
                  </>
                ) : null}

                <Section>
                  <div className="flex flex-col gap-3">
                    <Markdown components={MARKDOWN_COMPONENTS}>
                      {article.content}
                    </Markdown>
                  </div>
                </Section>

                {article.tags.length ? (
                  <>
                    <Separator className="opacity-60" />
                    <Section label={t("kb.tags")}>
                      <div className="flex flex-wrap gap-1.5">
                        {article.tags.map((tag) => (
                          <Badge key={tag} variant="outline">
                            {tag}
                          </Badge>
                        ))}
                      </div>
                    </Section>
                  </>
                ) : null}

                {article.attachments?.length ? (
                  <>
                    <Separator className="opacity-60" />
                    <Section label={t("kb.attachments")}>
                      <div className="flex flex-col gap-1">
                        {article.attachments.map((file) => (
                          <Item key={file.filename} variant="outline">
                            <ItemMedia variant="icon">
                              <PaperclipIcon aria-hidden="true" />
                            </ItemMedia>
                            <ItemContent>
                              <ItemTitle>{file.originalName}</ItemTitle>
                              <ItemDescription className="text-xs">
                                {file.mimeType} · {formatBytes(file.size)}
                              </ItemDescription>
                            </ItemContent>
                          </Item>
                        ))}
                      </div>
                    </Section>
                  </>
                ) : null}

                <Separator className="opacity-60" />

                {/* Usage, muted at the very foot: see the header. */}
                <Section>
                  <p className="text-xs text-muted-foreground">
                    {article.viewCount} {t("kb.views")}
                    <span aria-hidden="true"> · </span>
                    {article.helpfulCount} {t("kb.helpful")}
                    <span aria-hidden="true"> · </span>
                    {article.notHelpfulCount} {t("kb.notHelpful")}
                  </p>
                </Section>
              </ScrollArea>
            </div>

            {/* @reui/event-calendar-2's action bar. Copy link and Copy
                article text are terminal, which is the one case the standard
                allows a toast seam; the two feedback buttons hit the real
                endpoint and lock after one vote per article. 编辑与删除靠左
                跟复制链接放一起，三个都是图标按钮，删除走 AlertDialog 二次确认。 */}
            <div className="flex shrink-0 items-center gap-2 border-t bg-muted px-5 py-3">
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t("kb.copyLink")}
                onClick={() => {
                  // The link is the route's own `?article=` param, which opens
                  // this sheet on arrival, built from `articleHref` so the
                  // param is spelled once.
                  void copyText(
                    `${window.location.origin}${articleHref(article.id)}`
                  )
                  toast.success(t("kb.linkCopied"), {
                    description: article.title,
                  })
                }}
              >
                <LinkIcon className="size-4" aria-hidden="true" />
              </Button>
              {canEditArticle(user, article) && (
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t("kb.edit")}
                onClick={() => onEdit(article.id)}
              >
                <PencilIcon className="size-4" aria-hidden="true" />
              </Button>
              )}
              {canEditArticle(user, article) && (
              <DeleteConfirm
                title={article.title}
                onDelete={() =>
                  deleteArticle.mutate(article.id, {
                    onSuccess: () => {
                      toast.success(t("kb.deleted"), {
                        description: article.title,
                      })
                      onDeleted()
                    },
                    onError: (error) => toast.error(error.message),
                  })
                }
              >
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="me-auto"
                  aria-label={t("kb.delete")}
                  disabled={deleteArticle.isPending}
                >
                  <Trash2Icon className="size-4" aria-hidden="true" />
                </Button>
              </DeleteConfirm>
              )}
              <Button
                type="button"
                variant="outline"
                disabled={votedId === article.id || feedback.isPending}
                onClick={() => sendFeedback(false)}
              >
                <ThumbsDownIcon className="size-4" aria-hidden="true" />
                {t("kb.notHelpful")}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={votedId === article.id || feedback.isPending}
                onClick={() => sendFeedback(true)}
              >
                <ThumbsUpIcon className="size-4" aria-hidden="true" />
                {t("kb.helpful")}
              </Button>
              <Button
                type="button"
                onClick={() => {
                  // Markdown 原文进剪贴板：贴到工单回复里还是 Markdown，
                  // 贴到聊天工具里也能读
                  void copyText(
                    `${article.title}\n\n${article.content}`
                  )
                  toast.success(t("kb.articleCopied"), {
                    description: article.title,
                  })
                }}
              >
                <CopyIcon className="size-4" aria-hidden="true" />
                {t("kb.copyArticle")}
              </Button>
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
