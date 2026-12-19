// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `sheet-1` (project-create-sheet.tsx + data.tsx).
 * Preview: https://reui.io/preview/base/sheet-1
 *
 * Structure, field order, class strings and the inline metadata combobox are
 * the block's. What changed:
 *
 *   - 名称 Input 是工单标题，描述 Textarea 是详细描述，占位符换成门户文案。
 *   - 行内选择器只留「紧急程度」：状态 / 负责人 / 里程碑 / 日期 / 标签 / 成员
 *     全部去掉，那些对报单人没有合法用途，后端也会覆盖。档位 P2..P4 与旧页
 *     一致，P1 由服务台分诊时定，下面一行说明为什么没有。
 *   - 优先级的三根柱状 glyph 原样搬来（低 / 中 / 高），紧急那档不用。
 *   - 抽屉外壳与头部（标题 + 关闭按钮、sr-only 描述）照 add-ticket-sheet，
 *     这样它和工单页的新建抽屉是同一家族；标题显示所选服务项名称。
 *   - 校验用 useFormErrors，提交走 useCreateTicket，模板的分类 / 标签随 body 带入。
 *   - 触发按钮不在这里：目录行的「+」与页头的「提交工单」控制 open。
 *   - 控件尺寸：block 的 size="sm" 是 28px，本模板 32px，一律 default。
 */

import { useWorkspacePrefs } from "@/features/account/workspace-prefs"
import { useState, type FormEvent, type ReactNode } from "react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
  ComboboxValue,
} from "@/components/ui/combobox"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Textarea } from "@/components/ui/textarea"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"
import { useFormErrors, type FormRules } from "@/features/shared/use-form-errors"
import { useCreateTicket, type CreateTicketInput } from "@/features/tickets/api"

import { PORTAL_PRIORITIES, recordCatalogUse, type CatalogItem, type PortalPriority } from "../api"

const FORM_ID = "portal-submit-form"

type PriorityTone = "low" | "medium" | "high"

interface PriorityOption {
  id: PortalPriority
  value: PortalPriority
  label: string
  tone: PriorityTone
  searchText: string
}

const PRIORITY_TONE: Record<PortalPriority, PriorityTone> = {
  P2: "high",
  P3: "medium",
  P4: "low",
}

function LowPriorityIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      className={cn("size-4 shrink-0", className)}
    >
      <rect x="3" y="9" width="2.5" height="4" rx="1" fill="currentColor" />
      <rect
        x="7"
        y="6"
        width="2.5"
        height="7"
        rx="1"
        fill="currentColor"
        opacity="0.28"
      />
      <rect
        x="11"
        y="3"
        width="2.5"
        height="10"
        rx="1"
        fill="currentColor"
        opacity="0.28"
      />
    </svg>
  )
}

function MediumPriorityIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      className={cn("size-4 shrink-0", className)}
    >
      <rect x="3" y="9" width="2.5" height="4" rx="1" fill="currentColor" />
      <rect x="7" y="6" width="2.5" height="7" rx="1" fill="currentColor" />
      <rect
        x="11"
        y="3"
        width="2.5"
        height="10"
        rx="1"
        fill="currentColor"
        opacity="0.28"
      />
    </svg>
  )
}

function HighPriorityIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      className={cn("size-4 shrink-0", className)}
    >
      <rect x="3" y="9" width="2.5" height="4" rx="1" fill="currentColor" />
      <rect x="7" y="6" width="2.5" height="7" rx="1" fill="currentColor" />
      <rect x="11" y="3" width="2.5" height="10" rx="1" fill="currentColor" />
    </svg>
  )
}

function PriorityGlyph({ tone }: { tone: PriorityTone }) {
  switch (tone) {
    case "low":
      return <LowPriorityIcon />
    case "medium":
      return <MediumPriorityIcon />
    case "high":
      return <HighPriorityIcon />
  }
}

function PriorityLabel({ priority }: { priority: PriorityOption }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <PriorityGlyph tone={priority.tone} />
      <span className="truncate text-foreground!">{priority.label}</span>
    </span>
  )
}

function InlineSingleCombobox<T extends PriorityOption>({
  ariaLabel,
  value,
  items,
  searchPlaceholder,
  emptyMessage,
  renderOption,
  onValueChange,
}: {
  ariaLabel: string
  value: T
  items: T[]
  searchPlaceholder: string
  emptyMessage: string
  renderOption: (option: T) => ReactNode
  onValueChange: (option: T) => void
}) {
  return (
    <Combobox
      items={items}
      value={value}
      modal={false}
      onValueChange={(nextOption) => {
        if (nextOption) {
          onValueChange(nextOption as T)
        }
      }}
      itemToStringValue={(item: T) => item.searchText}
      // 选项数组每次渲染重建（文案跟语言走），按 value 比而不是按引用比
      isItemEqualToValue={(a: T, b: T) => a.value === b.value}
      autoHighlight
    >
      <ComboboxTrigger
        render={
          <Button
            type="button"
            variant="outline"
            className="max-w-full justify-between gap-2 font-normal"
            aria-label={ariaLabel}
          />
        }
      >
        <ComboboxValue>
          {(selectedOption: T | null) =>
            selectedOption ? renderOption(selectedOption) : null
          }
        </ComboboxValue>
      </ComboboxTrigger>

      <ComboboxContent className="pointer-events-auto min-w-60">
        <ComboboxInput
          showTrigger={false}
          placeholder={searchPlaceholder}
          className="mb-1"
        />
        <ComboboxEmpty>{emptyMessage}</ComboboxEmpty>
        <ComboboxList>
          {(item: T) => (
            <ComboboxItem key={item.id} value={item}>
              {renderOption(item)}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}

/**
 * 模板给的默认优先级可能是 P1（内部模板允许），门户不给选到，落到 P3。
 * 后端对报单人也会把 P1 降成 P2，这里只是不让他看到一个提交后会变的值。
 */
function seedPriority(item: CatalogItem | null): PortalPriority {
  const dv = item?.defaultValues?.priority
  return dv && (PORTAL_PRIORITIES as readonly string[]).includes(dv)
    ? (dv as PortalPriority)
    : "P3"
}

export function SubmitTicketSheet({
  open,
  item,
  onOpenChange,
}: {
  open: boolean
  /** 从目录行进来时是所选服务项；页头「提交工单」进来时是 null */
  item: CatalogItem | null
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useLanguage()
  const { spellcheck } = useWorkspacePrefs()
  const [title, setTitle] = useState("")
  const [description, setDescription] = useState("")
  const [priority, setPriority] = useState<PortalPriority>("P3")
  const { errors, validate, clearError, resetErrors } = useFormErrors()
  const createTicket = useCreateTicket()

  const priorityOptions: PriorityOption[] = PORTAL_PRIORITIES.map((p) => ({
    id: p,
    value: p,
    label: t(`portal.priority${p}`),
    tone: PRIORITY_TONE[p],
    searchText: `${p} ${t(`portal.priority${p}`)}`,
  }))
  const selectedPriority =
    priorityOptions.find((o) => o.value === priority) ?? priorityOptions[1]

  // 目录项换了就把表单重置成该项的默认值，与旧页同一套做法
  const [seeded, setSeeded] = useState<string | null>(null)
  const seedKey = open ? (item?.id ?? "blank") : null
  if (seedKey !== seeded) {
    setSeeded(seedKey)
    if (seedKey) {
      const dv = item?.defaultValues ?? {}
      setTitle(dv.title ?? item?.name ?? "")
      setDescription(dv.description ?? "")
      setPriority(seedPriority(item))
      resetErrors()
    }
  }

  const rules: FormRules = {
    "portal-title": () =>
      title.trim() ? undefined : t("tickets.titleRequired"),
    "portal-description": () =>
      description.trim() ? undefined : t("tickets.descriptionRequired"),
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules)) return

    // 工单页的 CreateTicketInput 没列 tags / templateId，后端 schema 收；不改那边
    const body: CreateTicketInput & { tags?: string[]; templateId?: string } = {
      title: title.trim(),
      description: description.trim(),
      priority,
      // source 由后端对报单人强制成 CUSTOMER，这里传它只是让请求体自洽
      source: "CUSTOMER",
      category: item?.defaultValues?.category ?? item?.category ?? undefined,
      tags: item?.defaultValues?.tags,
      templateId: item?.id,
    }
    createTicket.mutate(
      body,
      {
        onSuccess: (created) => {
          if (item) recordCatalogUse(item.id)
          toast.success(t("portal.submitted"), {
            description: created?.ticketNumber,
          })
          onOpenChange(false)
        },
        onError: (error: unknown) =>
          toast.error(
            error instanceof Error ? error.message : t("portal.submitError")
          ),
      }
    )
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        showCloseButton={false}
        initialFocus={false}
        className="inset-y-4! right-4! left-auto z-50 flex h-[calc(100svh-2rem)]! w-[min(34rem,calc(100vw-2rem))]! max-w-none! flex-col gap-0 overflow-hidden rounded-xl border-0! bg-popover p-0 outline-none"
      >
        <SheetHeader className="shrink-0 gap-0 border-b p-0">
          <div className="flex min-h-10 items-center justify-between gap-2 px-5">
            <SheetTitle className="truncate text-base font-semibold tracking-tight">
              {item?.name ?? t("portal.submitTicket")}
            </SheetTitle>
            <SheetCloseButton label={t("common.close")} />
          </div>
          <SheetDescription className="sr-only">
            {t("portal.submitHint")}
          </SheetDescription>
        </SheetHeader>

        {/* Content */}
        <div className="min-h-0 flex-1">
          <ScrollArea className="h-full">
            <form
              id={FORM_ID}
              noValidate
              className="flex min-h-full flex-col border-0 px-6 pt-6 pb-6"
              onSubmit={handleSubmit}
            >
              {/* Form fields */}
              {/* 模板 sheet-1 是无边框的「文档式」标题 / 正文，只剩占位文字，用户以为
                  输入框没了（2026-09-13）。改成与 add-ticket-sheet 一样的带标签带边框字段。 */}
              <FieldGroup className="gap-4">
                <Field className="gap-1.5">
                  {/* Ticket title */}
                  <FieldLabel htmlFor="portal-title">
                    {t("portal.fieldTitle")}
                  </FieldLabel>
                  <Input
                    id="portal-title"
                    value={title}
                    aria-invalid={Boolean(errors["portal-title"])}
                    onChange={(event) => {
                      setTitle(event.target.value)
                      clearError("portal-title")
                    }}
                  />
                  {errors["portal-title"] ? (
                    <FieldError className="mt-1">{errors["portal-title"]}</FieldError>
                  ) : null}
                </Field>

                <Field className="gap-1.5">
                  <FieldLabel htmlFor="portal-description">
                    {t("portal.fieldDescription")}
                  </FieldLabel>
                  <Textarea
                    id="portal-description"
                    spellCheck={spellcheck}
                    value={description}
                    aria-invalid={Boolean(errors["portal-description"])}
                    onChange={(event) => {
                      setDescription(event.target.value)
                      clearError("portal-description")
                    }}
                    placeholder={t("portal.submitHint")}
                    rows={10}
                    className="min-h-60"
                  />
                  {errors["portal-description"] ? (
                    <FieldError className="mt-1">
                      {errors["portal-description"]}
                    </FieldError>
                  ) : null}
                </Field>
              </FieldGroup>

              <div
                className="mt-5 flex flex-wrap items-center gap-2"
                aria-label={t("portal.fieldPriority")}
              >
                <InlineSingleCombobox
                  ariaLabel={t("portal.fieldPriority")}
                  value={selectedPriority}
                  items={priorityOptions}
                  searchPlaceholder={t("portal.fieldPriority")}
                  emptyMessage={t("search.noResults")}
                  renderOption={(option) => <PriorityLabel priority={option} />}
                  onValueChange={(option) => setPriority(option.value)}
                />
              </div>
              {/* 说清楚为什么没有最高级，免得客户以为是界面坏了 */}
              <p className="mt-2 text-xs text-muted-foreground">
                {t("portal.priorityHint")}
              </p>
            </form>
          </ScrollArea>
        </div>

        <SheetFooter className="bg-muted shrink-0 gap-3 border-t">
          <div className="flex flex-col gap-2">
            {/* Never disabled: a greyed-out button cannot say what is missing. */}
            <Button
              type="submit"
              form={FORM_ID}
              className="w-full"
              disabled={createTicket.isPending}
            >
              {t("portal.submit")}
            </Button>
            <SheetClose
              render={
                <Button type="button" variant="outline" className="w-full">
                  {t("common.close")}
                </Button>
              }
            />
          </div>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
