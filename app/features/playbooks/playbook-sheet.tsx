// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 剧本编辑抽屉：新建 / 编辑 / 套用模板三种入口都走这里，差别只在预填的 draft。
 *
 * 外壳是 settings-dialogs 的 EditorSheet；字段照旧页：标题、描述、状态、预计耗时、
 * 标签（逗号分隔）、处置步骤构建器。后端 schema 里的 alertTypes / ticketCategories
 * 旧页没有，这里也不加。
 *
 * 步骤构建器写法照 features/automation/assignment/condition-builder.tsx：每步一行
 * （序号、标题 Input、说明 Input、上移 / 下移 / 删除），「添加步骤」按钮，
 * 「粘贴清单」Textarea + 「拆分为步骤」（每行一步，去掉行首序号 / 符号，旧页实现照搬）。
 */

import { useState, type FormEvent } from "react"
import { toast } from "sonner"
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { EditorSheet } from "@/features/settings/components/settings-dialogs"
import { useFormErrors } from "@/features/shared/use-form-errors"

import {
  PLAYBOOK_STATUSES,
  useSavePlaybook,
  type Playbook,
  type PlaybookStatus,
  type PlaybookStep,
} from "./api"
import type { PlaybookTemplate } from "./data"

/** 抽屉打开时灌进表单的一份数据；id 有值就是编辑，否则保存即新建 */
export interface PlaybookDraft {
  id?: string
  title: string
  description: string
  status: PlaybookStatus
  estimatedDuration: number
  tags: string[]
  steps: PlaybookStep[]
}

export const EMPTY_DRAFT: PlaybookDraft = {
  title: "",
  description: "",
  status: "DRAFT",
  estimatedDuration: 0,
  tags: [],
  steps: [],
}

export function draftFromPlaybook(p: Playbook): PlaybookDraft {
  return {
    id: p.id,
    title: p.title,
    description: p.description ?? "",
    status: p.status,
    estimatedDuration: p.estimatedDuration,
    tags: p.tags,
    steps: p.steps.map((s) => ({ ...s })),
  }
}

export function draftFromTemplate(tpl: PlaybookTemplate): PlaybookDraft {
  return {
    title: tpl.title,
    description: tpl.description,
    status: "DRAFT",
    estimatedDuration: tpl.estimatedDuration,
    tags: tpl.tags,
    steps: tpl.steps.map((s) => ({ ...s })),
  }
}

export function PlaybookSheet({
  open,
  onOpenChange,
  draft,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 每次打开传一个新对象，抽屉按对象身份判断要不要重新灌表单 */
  draft: PlaybookDraft
}) {
  const { t } = useLanguage()
  const save = useSavePlaybook()
  const isEdit = Boolean(draft.id)

  const [title, setTitle] = useState("")
  const [description, setDescription] = useState("")
  const [status, setStatus] = useState<PlaybookStatus>("DRAFT")
  const [estimatedDuration, setEstimatedDuration] = useState("")
  const [tags, setTags] = useState("")
  const [steps, setSteps] = useState<PlaybookStep[]>([])
  const [pasteText, setPasteText] = useState("")
  const { errors, validate, clearError, resetErrors } = useFormErrors()

  // 同 AnnouncementEditorSheet：打开时按 draft 灌一次表单
  const [loaded, setLoaded] = useState<PlaybookDraft | null>(null)
  if (open && loaded !== draft) {
    setLoaded(draft)
    setTitle(draft.title)
    setDescription(draft.description)
    setStatus(draft.status)
    setEstimatedDuration(draft.estimatedDuration ? String(draft.estimatedDuration) : "")
    setTags(draft.tags.join(", "))
    setSteps(draft.steps.map((s) => ({ ...s })))
    setPasteText("")
    resetErrors()
  }

  const rules = {
    "pb-title": () => (title.trim() ? undefined : t("pb.titleRequired")),
    "pb-steps": () =>
      steps.some((s) => !s.title.trim()) ? t("pb.stepTitleRequired") : undefined,
  }

  function updateStep(i: number, patch: Partial<PlaybookStep>) {
    setSteps(steps.map((s, idx) => (idx === i ? { ...s, ...patch } : s)))
    clearError("pb-steps")
  }

  /** 步骤上 / 下移（轻量排序，不引拖拽库） */
  function moveStep(i: number, dir: -1 | 1) {
    const j = i + dir
    if (j < 0 || j >= steps.length) return
    const next = steps.slice()
    ;[next[i], next[j]] = [next[j], next[i]]
    setSteps(next)
  }

  /** 粘贴多行清单，每非空行拆成一个步骤，追加到现有步骤后 */
  function splitPaste() {
    const lines = pasteText
      .split("\n")
      .map((l) => l.replace(/^\s*(?:\d+[.)、]|[-*•])\s*/, "").trim()) // 去掉行首序号 / 项目符号
      .filter(Boolean)
    if (!lines.length) return
    setSteps([
      ...steps,
      ...lines.map((stepTitle, i) => ({ order: steps.length + i + 1, title: stepTitle, description: "" })),
    ])
    setPasteText("")
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || save.isPending) return
    save.mutate(
      {
        id: draft.id,
        title: title.trim(),
        // 编辑时发空串才能清掉旧值（PATCH 缺省 = 不改），新建留空则不发
        description: isEdit ? description.trim() : description.trim() || undefined,
        status,
        estimatedDuration: estimatedDuration ? Number(estimatedDuration) : 0,
        tags: tags.split(",").map((s) => s.trim()).filter(Boolean),
        // 保存时按当前顺序重编号，上移下移只换位置不改 order
        steps: steps.map((s, i) => ({ ...s, title: s.title.trim(), order: i + 1 })),
      },
      {
        onSuccess: () => {
          toast.success(isEdit ? t("common.updated") : t("common.created"))
          setLoaded(null)
          onOpenChange(false)
        },
        onError: (e) => toast.error(e instanceof Error ? e.message : t("common.loadError")),
      }
    )
  }

  return (
    <EditorSheet
      open={open}
      onOpenChange={(next) => {
        if (!next) setLoaded(null)
        onOpenChange(next)
      }}
      title={isEdit ? t("pb.dialogEdit") : t("pb.create")}
      description={t("pb.subtitle")}
      formId="playbook-form"
      onSubmit={handleSubmit}
      pending={save.isPending}
    >
      <Field className="gap-1.5">
        <FieldLabel htmlFor="pb-title">{t("pb.titleField")}</FieldLabel>
        <Input
          id="pb-title"
          value={title}
          maxLength={300}
          aria-invalid={Boolean(errors["pb-title"])}
          onChange={(e) => {
            setTitle(e.target.value)
            clearError("pb-title")
          }}
        />
        <FieldError>{errors["pb-title"]}</FieldError>
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="pb-desc">{t("pb.descField")}</FieldLabel>
        <Textarea
          id="pb-desc"
          value={description}
          rows={3}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field className="gap-1.5">
          <FieldLabel htmlFor="pb-status">{t("pb.statusField")}</FieldLabel>
          <Select value={status} onValueChange={(next) => next && setStatus(next as PlaybookStatus)}>
            <SelectTrigger id="pb-status">
              <SelectValue>{t(`common.status.${status}`)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {PLAYBOOK_STATUSES.map((value) => (
                <SelectItem key={value} value={value}>
                  {t(`common.status.${value}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field className="gap-1.5">
          <FieldLabel htmlFor="pb-duration">{t("pb.estimatedDuration")}</FieldLabel>
          <Input
            id="pb-duration"
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            value={estimatedDuration}
            onChange={(e) => setEstimatedDuration(e.target.value)}
          />
        </Field>
      </div>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="pb-tags">{t("pb.tagsField")}</FieldLabel>
        <Input
          id="pb-tags"
          value={tags}
          placeholder="phishing, email"
          onChange={(e) => setTags(e.target.value)}
        />
      </Field>

      <Field className="gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <FieldLabel>{t("pb.stepsField")}</FieldLabel>
          <Button
            type="button"
            variant="outline"
            size="default"
            onClick={() =>
              setSteps([...steps, { order: steps.length + 1, title: "", description: "" }])
            }
          >
            <PlusIcon aria-hidden="true" />
            {t("pb.addStep")}
          </Button>
        </div>
        {steps.length === 0 ? (
          <FieldDescription>{t("common.noData")}</FieldDescription>
        ) : (
          <div className="flex flex-col gap-2">
            {steps.map((step, index) => (
              <div
                key={index}
                className="grid grid-cols-[1.5rem_1fr_1.4fr_auto] items-center gap-2"
              >
                <span className="text-center text-sm tabular-nums text-muted-foreground">
                  {index + 1}
                </span>
                <Input
                  value={step.title}
                  aria-label={t("pb.stepTitle")}
                  placeholder={t("pb.stepTitle")}
                  aria-invalid={Boolean(errors["pb-steps"]) && !step.title.trim()}
                  onChange={(e) => updateStep(index, { title: e.target.value })}
                />
                <Input
                  value={step.description ?? ""}
                  aria-label={t("pb.stepDesc")}
                  placeholder={t("pb.stepDesc")}
                  onChange={(e) => updateStep(index, { description: e.target.value })}
                />
                <div className="flex items-center">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("pb.moveUp")}
                    disabled={index === 0}
                    onClick={() => moveStep(index, -1)}
                  >
                    <ArrowUpIcon aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("pb.moveDown")}
                    disabled={index === steps.length - 1}
                    onClick={() => moveStep(index, 1)}
                  >
                    <ArrowDownIcon aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("common.delete")}
                    onClick={() => setSteps(steps.filter((_, i) => i !== index))}
                  >
                    <Trash2Icon aria-hidden="true" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
        <FieldError>{errors["pb-steps"]}</FieldError>
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="pb-paste">{t("pb.pasteChecklistLabel")}</FieldLabel>
        <Textarea
          id="pb-paste"
          value={pasteText}
          rows={12}
          className="min-h-72"
          placeholder={t("pb.splitPlaceholder")}
          onChange={(e) => setPasteText(e.target.value)}
        />
        <div>
          <Button
            type="button"
            variant="outline"
            size="default"
            disabled={!pasteText.trim()}
            onClick={splitPaste}
          >
            {t("pb.splitIntoSteps")}
          </Button>
        </div>
      </Field>
    </EditorSheet>
  )
}
