// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 新建与编辑文章共用的抽屉。传 articleId 就是编辑，不传就是新建。
 *
 * 外壳、字段、校验与底部动作条照 tickets 的 add-ticket-sheet：house sheet 里装一篇
 * 文章的字段。字段口径跟旧页 src/features/knowledge 的表单一致：标题、摘要、分类、
 * 状态、标签、正文，校验只做标题与正文非空，其余交给后端。
 *
 * 编辑模式的表单初值来自 useKnowledgeArticle 的详情（列表接口没有正文）。表单
 * state 放在内层 EditorForm 里、按文章 id 做 key：详情到了才挂表单，初值直接从
 * props 进 useState，不用 useEffect 往回同步。
 */

import { useState, type FormEvent } from "react"
import {
  useFormErrors,
  type FormRules,
} from "@/features/shared/use-form-errors"

import { Button } from "@/components/ui/button"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import {
  useCreateArticle,
  useKnowledgeArticle,
  useUpdateArticle,
  type ArticleInput,
  type KnowledgeArticle,
  type KnowledgeStatus,
} from "../api"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"

const FORM_ID = "article-editor-form"
const CATEGORY_LIST_ID = "article-category-options"

const STATUSES: KnowledgeStatus[] = ["DRAFT", "PUBLISHED", "ARCHIVED"]

function EditorForm({
  article,
  categories,
  onSaved,
}: {
  /** 编辑时的初值；新建为 null */
  article: KnowledgeArticle | null
  categories: string[]
  onSaved: (saved: KnowledgeArticle) => void
}) {
  const { t } = useLanguage()
  const [title, setTitle] = useState(article?.title ?? "")
  const [summary, setSummary] = useState(article?.summary ?? "")
  const [category, setCategory] = useState(article?.category ?? "")
  const [status, setStatus] = useState<KnowledgeStatus>(
    article?.status ?? "DRAFT"
  )
  const [tags, setTags] = useState(article?.tags.join(", ") ?? "")
  const [content, setContent] = useState(article?.content ?? "")

  const { errors, validate, clearError } = useFormErrors()
  const createArticle = useCreateArticle()
  const updateArticle = useUpdateArticle()
  const isPending = createArticle.isPending || updateArticle.isPending

  const rules: FormRules = {
    "article-title": () =>
      title.trim() ? undefined : t("kb.titleRequired"),
    "article-content": () =>
      content.trim() ? undefined : t("kb.contentRequired"),
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules)) return

    const input: ArticleInput = {
      title: title.trim(),
      content,
      summary: summary.trim(),
      // 编辑时发空串才能清掉旧分类（PATCH 缺省 = 不改），新建留空则不发
      category: article ? category.trim() : category.trim() || undefined,
      status,
      tags: tags
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean),
    }
    const options = {
      onSuccess: (saved: KnowledgeArticle | null) => {
        toast.success(t("kb.saved"))
        if (saved) onSaved(saved)
      },
      onError: (error: unknown) =>
        toast.error(
          error instanceof Error
            ? error.message
            : t("kb.saveFailed")
        ),
    }
    if (article) updateArticle.mutate({ id: article.id, ...input }, options)
    else createArticle.mutate(input, options)
  }

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <form
          id={FORM_ID}
          noValidate
          onSubmit={handleSubmit}
          className="flex flex-col gap-4"
        >
          <Field>
            <FieldLabel htmlFor="article-title">{t("kb.titleField")}</FieldLabel>
            <Input
              id="article-title"
              value={title}
              maxLength={300}
              aria-invalid={Boolean(errors["article-title"])}
              onChange={(event) => {
                setTitle(event.target.value)
                clearError("article-title")
              }}
            />
            {errors["article-title"] ? (
              <FieldError>{errors["article-title"]}</FieldError>
            ) : null}
          </Field>

          <Field>
            <FieldLabel htmlFor="article-summary">
              {t("kb.summaryField")}
            </FieldLabel>
            <Input
              id="article-summary"
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
            />
          </Field>

          <div className="grid grid-cols-2 gap-4">
            <Field>
              <FieldLabel htmlFor="article-category">
                {t("kb.categoryField")}
              </FieldLabel>
              {/* 分类是自由文本：Input 加 datalist，现有分类做候选，新分类直接打字 */}
              <Input
                id="article-category"
                list={CATEGORY_LIST_ID}
                value={category}
                onChange={(event) => setCategory(event.target.value)}
              />
              <datalist id={CATEGORY_LIST_ID}>
                {categories.map((item) => (
                  <option key={item} value={item} />
                ))}
              </datalist>
            </Field>

            <Field>
              <FieldLabel htmlFor="article-status">
                {t("kb.statusField")}
              </FieldLabel>
              <Select
                value={status}
                onValueChange={(value) =>
                  setStatus(String(value) as KnowledgeStatus)
                }
              >
                <SelectTrigger id="article-status">
                  <SelectValue>{t(`common.status.${status}`)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {STATUSES.map((item) => (
                    <SelectItem key={item} value={item}>
                      {t(`common.status.${item}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>

          <Field>
            <FieldLabel htmlFor="article-tags">{t("kb.tagsField")}</FieldLabel>
            <Input
              id="article-tags"
              value={tags}
              onChange={(event) => setTags(event.target.value)}
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="article-content">
              {t("kb.contentField")}
            </FieldLabel>
            <Textarea
              id="article-content"
              value={content}
              rows={24}
              className="min-h-[32rem] font-mono text-[0.8125rem]"
              aria-invalid={Boolean(errors["article-content"])}
              onChange={(event) => {
                setContent(event.target.value)
                clearError("article-content")
              }}
            />
            {errors["article-content"] ? (
              <FieldError>{errors["article-content"]}</FieldError>
            ) : null}
          </Field>
        </form>
      </div>

      <div className="flex shrink-0 items-center justify-end gap-2 border-t bg-muted px-5 py-3">
        <SheetClose
          render={
            <Button type="button" variant="outline">
              {t("common.cancel")}
            </Button>
          }
        />
        {/* Never disabled: a greyed-out button cannot say what is missing. */}
        <Button type="submit" form={FORM_ID} disabled={isPending}>
          {t("kb.save")}
        </Button>
      </div>
    </>
  )
}

export function ArticleEditorSheet({
  open,
  articleId,
  categories,
  onOpenChange,
  onSaved,
}: {
  open: boolean
  /** 编辑哪篇；null 是新建 */
  articleId: string | null
  /** 现有分类，做分类输入框的候选 */
  categories: string[]
  onOpenChange: (open: boolean) => void
  onSaved: (saved: KnowledgeArticle) => void
}) {
  const { t } = useLanguage()
  const { data: article, isPending } = useKnowledgeArticle(
    open ? articleId : null
  )
  const isEdit = articleId !== null

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        showCloseButton={false}
        initialFocus={false}
        className="inset-y-4! right-4! left-auto z-50 flex h-[calc(100svh-2rem)]! w-[min(34rem,calc(100vw-2rem))]! max-w-[34rem]! flex-col gap-0 overflow-hidden rounded-xl border-0! bg-popover p-0 outline-none"
      >
        <SheetHeader className="shrink-0 gap-0 border-b p-0">
          <div className="flex min-h-10 items-center justify-between gap-2 px-5">
            <SheetTitle className="text-base font-semibold tracking-tight">
              {isEdit ? t("kb.edit") : t("kb.create")}
            </SheetTitle>
            <SheetCloseButton label={t("common.close")} />
          </div>
          {/* sr-only：Base UI 的 Dialog 缺 description 会告警，跟 add-ticket-sheet 一样藏起来 */}
          <SheetDescription className="sr-only">
            {t("kb.contentField")}
          </SheetDescription>
        </SheetHeader>

        {isEdit && (isPending || !article) ? (
          <div className="flex flex-col gap-3 px-5 py-4">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : (
          <EditorForm
            key={articleId ?? "new"}
            article={isEdit ? (article ?? null) : null}
            categories={categories}
            onSaved={onSaved}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}
