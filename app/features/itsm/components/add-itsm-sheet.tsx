// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 新建问题 / 新建变更。壳、字段写法、底部动作条照 features/tickets/components/add-ticket-sheet.tsx。
 * 字段同旧页 CreateDialog：问题 = 标题、描述、优先级；变更 = 标题、描述、变更类型、
 * 风险等级、实施计划、回退计划（回退计划的提示照旧页保留）。
 */

import { useState, type FormEvent } from "react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Textarea } from "@/components/ui/textarea"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"
import { useFormErrors, type FormRules } from "@/features/shared/use-form-errors"
import type { TicketPriority } from "@/features/tickets/api"

import {
  CHANGE_RISKS,
  CHANGE_TYPES,
  itemNumber,
  useCreateItsm,
  type ChangeRisk,
  type ChangeType,
  type ItsmKind,
} from "../api"
import { toKey } from "./data"

const FORM_ID = "add-itsm-form"
const PRIORITIES: TicketPriority[] = ["P1", "P2", "P3", "P4"]

export function AddItsmSheet({
  kind,
  open,
  onOpenChange,
}: {
  kind: ItsmKind
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useLanguage()
  const [title, setTitle] = useState("")
  const [description, setDescription] = useState("")
  const [priority, setPriority] = useState<TicketPriority>("P3")
  const [type, setType] = useState<ChangeType>("NORMAL")
  const [risk, setRisk] = useState<ChangeRisk>("MEDIUM")
  const [implementationPlan, setImplementationPlan] = useState("")
  const [rollbackPlan, setRollbackPlan] = useState("")

  const { errors, validate, clearError, resetErrors } = useFormErrors()
  const create = useCreateItsm(kind)
  const isProblem = kind === "problems"

  const rules: FormRules = {
    "itsm-title": () => (title.trim() ? undefined : t("tickets.titleRequired")),
    "itsm-description": () => (description.trim() ? undefined : t("tickets.descriptionRequired")),
  }

  function reset() {
    setTitle("")
    setDescription("")
    setPriority("P3")
    setType("NORMAL")
    setRisk("MEDIUM")
    setImplementationPlan("")
    setRollbackPlan("")
    resetErrors()
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules)) return
    create.mutate(
      isProblem
        ? { title: title.trim(), description: description.trim(), priority }
        : {
            title: title.trim(),
            description: description.trim(),
            type,
            risk,
            implementationPlan: implementationPlan.trim() || null,
            rollbackPlan: rollbackPlan.trim() || null,
          },
      {
        onSuccess: (created) => {
          toast.success(t("itsm.created"), { description: created ? itemNumber(created) : undefined })
          reset()
          onOpenChange(false)
        },
        onError: (error: unknown) =>
          toast.error(error instanceof Error ? error.message : t("itsm.createError")),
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
              {isProblem ? t("itsm.newProblem") : t("itsm.newChange")}
            </SheetTitle>
            <SheetCloseButton label={t("common.close")} />
          </div>
          <SheetDescription className="sr-only">
            {isProblem ? t("itsm.problemHint") : t("itsm.changeHint")}
          </SheetDescription>
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <form id={FORM_ID} noValidate onSubmit={handleSubmit} className="flex flex-col gap-4">
            <Field>
              <FieldLabel htmlFor="itsm-title">{t("itsm.fieldTitle")}</FieldLabel>
              <Input
                id="itsm-title"
                value={title}
                aria-invalid={Boolean(errors["itsm-title"])}
                onChange={(event) => {
                  setTitle(event.target.value)
                  clearError("itsm-title")
                }}
              />
              {errors["itsm-title"] ? <FieldError>{errors["itsm-title"]}</FieldError> : null}
            </Field>

            <Field>
              <FieldLabel htmlFor="itsm-description">{t("itsm.fieldDescription")}</FieldLabel>
              <Textarea
                id="itsm-description"
                className="min-h-48"
                value={description}
                rows={4}
                aria-invalid={Boolean(errors["itsm-description"])}
                onChange={(event) => {
                  setDescription(event.target.value)
                  clearError("itsm-description")
                }}
              />
              {errors["itsm-description"] ? <FieldError>{errors["itsm-description"]}</FieldError> : null}
              <FieldDescription>{isProblem ? t("itsm.problemHint") : t("itsm.changeHint")}</FieldDescription>
            </Field>

            {isProblem ? (
              <Field>
                <FieldLabel htmlFor="itsm-priority">{t("itsm.fieldPriority")}</FieldLabel>
                <Select value={priority} onValueChange={(value) => setPriority(String(value) as TicketPriority)}>
                  <SelectTrigger id="itsm-priority">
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
            ) : (
              <>
                <div className="grid grid-cols-2 gap-4">
                  <Field>
                    <FieldLabel htmlFor="itsm-type">{t("itsm.fieldType")}</FieldLabel>
                    <Select value={type} onValueChange={(value) => setType(String(value) as ChangeType)}>
                      <SelectTrigger id="itsm-type">
                        <SelectValue>{t(`itsm.type${toKey(type)}`)}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {CHANGE_TYPES.map((item) => (
                          <SelectItem key={item} value={item}>
                            {t(`itsm.type${toKey(item)}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="itsm-risk">{t("itsm.fieldRisk")}</FieldLabel>
                    <Select value={risk} onValueChange={(value) => setRisk(String(value) as ChangeRisk)}>
                      <SelectTrigger id="itsm-risk">
                        <SelectValue>{t(`itsm.risk${toKey(risk)}`)}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {CHANGE_RISKS.map((item) => (
                          <SelectItem key={item} value={item}>
                            {t(`itsm.risk${toKey(item)}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                </div>

                <Field>
                  <FieldLabel htmlFor="itsm-implementation">{t("itsm.fieldImplementation")}</FieldLabel>
                  <Textarea
                    id="itsm-implementation"
                    className="min-h-40"
                    rows={3}
                    value={implementationPlan}
                    onChange={(event) => setImplementationPlan(event.target.value)}
                  />
                </Field>

                <Field>
                  <FieldLabel htmlFor="itsm-rollback">{t("itsm.fieldRollback")}</FieldLabel>
                  <Textarea
                    id="itsm-rollback"
                    className="min-h-40"
                    rows={3}
                    value={rollbackPlan}
                    onChange={(event) => setRollbackPlan(event.target.value)}
                  />
                  {/* 后端在送审那一步会拦，这里先说清楚，免得填完才被退回来 */}
                  <FieldDescription>{t("itsm.rollbackHint")}</FieldDescription>
                </Field>
              </>
            )}
          </form>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t bg-muted px-5 py-3">
          <SheetClose render={<Button type="button" variant="outline">{t("common.cancel")}</Button>} />
          <Button type="submit" form={FORM_ID} disabled={create.isPending}>
            {t("itsm.submit")}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  )
}
