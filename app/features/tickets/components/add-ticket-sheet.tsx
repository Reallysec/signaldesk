// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * New ticket.
 *
 * Not from a block: `kanban-board-6` ships its "Ticket", "Add ticket" and
 * per-column add buttons with no handler at all, and this template does not
 * ship a control that does nothing. The shell, the field pattern and the
 * action bar are this template's own standards, the same ones the Contacts,
 * Escalation Queue and Team sheets already use — so nothing here is invented,
 * it is the house sheet with a ticket's fields in it.
 */

import { useRef, useState, type FormEvent } from "react"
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
import { Textarea } from "@/components/ui/textarea"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import {
  useAssignableUsers,
  useCreateTicket,
  useTicketFacets,
  type TicketPriority,
} from "../api"
import { XIcon } from "lucide-react"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"

const FORM_ID = "add-ticket-form"

const PRIORITIES: TicketPriority[] = ["P1", "P2", "P3", "P4"]

export function AddTicketSheet({
  open,
  onOpenChange,
  columnId,
  onCreate,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 新建的工单落在哪个状态栏，由点开它的那个按钮决定 */
  columnId: string
  onCreate: () => void
}) {
  const { t } = useLanguage()
  const [title, setTitle] = useState("")
  const [description, setDescription] = useState("")
  const [category, setCategory] = useState<string>("")
  const [priority, setPriority] = useState<TicketPriority>("P3")
  const [assigneeId, setAssigneeId] = useState<string>("")

  const { errors, validate, clearError, resetErrors } = useFormErrors()
  const facets = useTicketFacets()
  const users = useAssignableUsers()
  const createTicket = useCreateTicket()
  // isPending 要等下一次渲染才变 true，挡不住同一次连点。连点会建成两张单。
  const sendingRef = useRef(false)

  const rules: FormRules = {
    "ticket-title": () =>
      title.trim() ? undefined : t("tickets.titleRequired"),
    "ticket-description": () =>
      description.trim() ? undefined : t("tickets.descriptionRequired"),
  }

  function reset() {
    setTitle("")
    setDescription("")
    setCategory("")
    setPriority("P3")
    setAssigneeId("")
    resetErrors()
  }

  /**
   * 新建后不再手工把卡片塞进看板。
   *
   * 模板是本地 state，创建即插入。真实工单的编号、SLA、自动指派都是后端算的，
   * 本地拼一张出来必然跟服务端不一致，下一次刷新又跳一下。这里交给
   * invalidateQueries 重新拉，看板显示的永远是后端的那一份。
   *
   * 后端建出来一律是 NEW。看板上只有「新建」列和页头能打开这张表单，
   * 成功提示里写明落点，避免人在别的列里找不到刚建的单。
   */
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || createTicket.isPending || sendingRef.current) return
    sendingRef.current = true

    createTicket.mutate(
      {
        title: title.trim(),
        description: description.trim(),
        priority,
        source: "MANUAL",
        category: category || undefined,
        assigneeId: assigneeId || undefined,
      },
      {
        onSuccess: (created) => {
          toast.success(t("tickets.createSuccess"), {
            description: created?.ticketNumber
              ? `${created.ticketNumber} · ${t("tickets.createHint")}`
              : t("tickets.createHint"),
          })
          reset()
          onCreate()
          onOpenChange(false)
        },
        onError: (error: unknown) =>
          toast.error(
            error instanceof Error ? error.message : t("tickets.createFailed")
          ),
        onSettled: () => {
          sendingRef.current = false
        },
      }
    )
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) reset()
        onOpenChange(next)
      }}
    >
      <SheetContent
        side="right"
        showCloseButton={false}
        initialFocus={false}
        className="inset-y-4! right-4! left-auto z-50 flex h-[calc(100svh-2rem)]! w-[min(32rem,calc(100vw-2rem))]! max-w-[32rem]! flex-col gap-0 overflow-hidden rounded-xl border-0! bg-popover p-0 outline-none"
      >
        <SheetHeader className="shrink-0 gap-0 border-b p-0">
          <div className="flex min-h-10 items-center justify-between gap-2 px-5">
            <SheetTitle className="text-base font-semibold tracking-tight">
              {t("tickets.create")}
            </SheetTitle>
            <SheetCloseButton label={t("common.close")} />
          </div>
          {/* sr-only. The owner asked on 2026-08-21 for sheet headers to show the
              title and nothing else. It is hidden rather than deleted because
              Base UI's Dialog wants a description — dropping it outright logs a
              missing-`aria-describedby` warning and leaves a screen reader with a
              bare title. Same shape `member-detail-sheet.tsx` already ships. */}
          <SheetDescription className="sr-only">
            {t("tickets.createHint")}
          </SheetDescription>
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <form
            id={FORM_ID}
            noValidate
            onSubmit={handleSubmit}
            className="flex flex-col gap-4"
          >
            <p className="text-muted-foreground text-sm">{t("tickets.createHint")}</p>
            <Field>
              <FieldLabel htmlFor="ticket-title">
                {t("tickets.fieldTitle")}
              </FieldLabel>
              <Input
                id="ticket-title"
                value={title}
                aria-invalid={Boolean(errors["ticket-title"])}
                onChange={(event) => {
                  setTitle(event.target.value)
                  clearError("ticket-title")
                }}
              />
              {errors["ticket-title"] ? (
                <FieldError>{errors["ticket-title"]}</FieldError>
              ) : null}
            </Field>

            <Field>
              <FieldLabel htmlFor="ticket-description">
                {t("tickets.fieldDescription")}
              </FieldLabel>
              <Textarea
                id="ticket-description"
                value={description}
                rows={10}
                className="min-h-60"
                aria-invalid={Boolean(errors["ticket-description"])}
                onChange={(event) => {
                  setDescription(event.target.value)
                  clearError("ticket-description")
                }}
              />
              {errors["ticket-description"] ? (
                <FieldError>{errors["ticket-description"]}</FieldError>
              ) : null}
            </Field>

            <div className="grid grid-cols-2 gap-4">
              <Field>
                <FieldLabel htmlFor="ticket-category">
                  {t("tickets.fieldCategory")}
                </FieldLabel>
                <Select
                  value={category}
                  onValueChange={(value) => setCategory(String(value))}
                >
                  <SelectTrigger id="ticket-category">
                    <SelectValue placeholder={t("tickets.categoryPlaceholder")}>
                      {category}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {(facets.data?.categories ?? []).map((item) => (
                      <SelectItem key={item.name} value={item.name}>
                        {item.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              <Field>
                <FieldLabel htmlFor="ticket-priority">
                  {t("tickets.fieldPriority")}
                </FieldLabel>
                <Select
                  value={priority}
                  onValueChange={(value) =>
                    setPriority(String(value) as TicketPriority)
                  }
                >
                  <SelectTrigger id="ticket-priority">
                    {/* Base UI 的 Value 默认渲染原始值，不给 children 时触发器
                        会显示 "P3" 这种裸值，而下面的选项是带说明的，两处对不上 */}
                    <SelectValue>{t(`priority.${priority}`)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {PRIORITIES.map((item) => (
                      <SelectItem key={item} value={item}>
                        {t(`priority.${item}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>

            <Field>
              <FieldLabel htmlFor="ticket-assignee">
                {t("tickets.fieldAssignee")}
              </FieldLabel>
              <Select
                value={assigneeId}
                onValueChange={(value) => setAssigneeId(String(value))}
              >
                <SelectTrigger id="ticket-assignee">
                  <SelectValue placeholder={t("tickets.assigneePlaceholder")}>
                    {(users.data ?? []).find((user) => user.id === assigneeId)
                      ?.name ?? ""}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {(users.data ?? []).map((user) => (
                    <SelectItem key={user.id} value={user.id}>
                      {user.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {/* 不填就交给后端的自动指派规则，这里不强制 */}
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
          <Button type="submit" form={FORM_ID} disabled={createTicket.isPending}>
            {t("tickets.create")}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  )
}
