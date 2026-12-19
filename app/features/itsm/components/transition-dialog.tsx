// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 流转对话框：目标状态只列状态机允许的；按目标状态显示必填字段。
 *
 * 校验照旧页 src/features/itsm/index.tsx 与 server/services/itsm.ts 的闸门：
 *   问题 -> KNOWN_ERROR 必填根因；
 *   变更 -> FAILED / ROLLED_BACK 必填结果说明；-> PENDING_APPROVAL 要有实施与回退计划
 *   （计划在抽屉里改，这里只提示）；-> IN_PROGRESS 非标准变更要审批已通过（后端判）。
 * 壳照 features/integrations/api-keys/api-key-dialogs.tsx 的 Dialog。
 */

import { useState, type FormEvent } from "react"
import { XIcon } from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { useFormErrors, type FormRules } from "@/features/shared/use-form-errors"

import { isChange, itemNumber, nextStatuses, useTransitionItsm, type ItsmItem, type ItsmKind } from "../api"
import { ItsmStatusBadge } from "./badges"
import { statusKey } from "./data"

export interface TransitionTarget {
  item: ItsmItem
  /** 从看板拖过来时预填的目标状态 */
  toStatus?: string
}

export function TransitionDialog({
  kind,
  target,
  onOpenChange,
}: {
  kind: ItsmKind
  target: TransitionTarget | null
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={target !== null} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[min(90svh,42rem)] max-w-[calc(100vw-1.5rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[520px]"
      >
        {/* key 按记录与预填目标：每次打开都是干净的表单 */}
        {target ? (
          <TransitionForm
            key={`${target.item.id}:${target.toStatus ?? ""}`}
            kind={kind}
            target={target}
            onOpenChange={onOpenChange}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function TransitionForm({
  kind,
  target,
  onOpenChange,
}: {
  kind: ItsmKind
  target: TransitionTarget
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useLanguage()
  const transition = useTransitionItsm(kind)
  const { errors, validate, clearError } = useFormErrors()
  const item = target.item
  const [status, setStatus] = useState(target.toStatus ?? "")
  // 根因 / 结果说明预填已有值，改一下就能提交
  const [extra, setExtra] = useState((isChange(item) ? item.outcome : item.rootCause) ?? "")
  const options = nextStatuses(kind, item.status)

  const needsRootCause = kind === "problems" && status === "KNOWN_ERROR"
  const needsOutcome = kind === "changes" && (status === "FAILED" || status === "ROLLED_BACK")
  const extraLabel = kind === "problems" ? t("itsm.fieldRootCause") : t("itsm.fieldOutcome")

  const rules: FormRules = {
    "itsm-transition-status": () => (status ? undefined : t("itsm.pickStatus")),
    "itsm-transition-extra": () =>
      (needsRootCause || needsOutcome) && !extra.trim()
        ? kind === "problems"
          ? t("itsm.rootCausePlaceholder")
          : t("itsm.outcomePlaceholder")
        : undefined,
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules)) return
    const text = extra.trim()
    transition.mutate(
      {
        id: item.id,
        status,
        ...(kind === "problems" && text ? { rootCause: text } : {}),
        ...(kind === "changes" && text ? { outcome: text } : {}),
      },
      {
        onSuccess: () => {
          toast.success(t("board.moved", itemNumber(item), t(statusKey(kind, status))))
          onOpenChange(false)
        },
        onError: (error: unknown) =>
          toast.error(error instanceof Error ? error.message : t("itsm.statusError")),
      }
    )
  }

  return (
        <form noValidate onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <DialogHeader className="flex-row items-center justify-between gap-4 px-5 py-4 text-left">
            <div className="flex min-w-0 flex-col gap-1">
              <DialogTitle>{t("itsm.moveTo")}</DialogTitle>
              <DialogDescription className="truncate">
                {`${itemNumber(item)} ${item.title}`}
              </DialogDescription>
            </div>
            <DialogClose render={<Button type="button" variant="ghost" size="icon" className="shrink-0" />}>
              <XIcon aria-hidden="true" />
              <span className="sr-only">{t("common.close")}</span>
            </DialogClose>
          </DialogHeader>

          <div className="flex flex-col gap-4 px-5 pb-4">
            <div className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">{t("itsm.fieldStatus")}</span>
              <ItsmStatusBadge kind={kind} status={item.status} />
            </div>

            <Field>
              <FieldLabel htmlFor="itsm-transition-status">{t("itsm.moveTo")}</FieldLabel>
              <Select
                value={status}
                onValueChange={(value) => {
                  setStatus(String(value ?? ""))
                  clearError("itsm-transition-status")
                }}
              >
                <SelectTrigger id="itsm-transition-status" aria-invalid={Boolean(errors["itsm-transition-status"])}>
                  <SelectValue>
                    {status ? (
                      t(statusKey(kind, status))
                    ) : (
                      <span className="text-muted-foreground">{t("itsm.pickStatus")}</span>
                    )}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {options.map((option) => (
                    <SelectItem key={option} value={option}>
                      {t(statusKey(kind, option))}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errors["itsm-transition-status"] ? (
                <FieldError>{errors["itsm-transition-status"]}</FieldError>
              ) : null}
              {kind === "changes" && status === "PENDING_APPROVAL" ? (
                <FieldDescription>{t("itsm.changeHint")}</FieldDescription>
              ) : null}
            </Field>

            <Field>
              <FieldLabel htmlFor="itsm-transition-extra">
                {extraLabel}
                {needsRootCause || needsOutcome ? null : (
                  <span className="text-muted-foreground ms-1 text-xs font-normal">({t("common.optional")})</span>
                )}
              </FieldLabel>
              <Textarea
                id="itsm-transition-extra"
                className="min-h-28"
                rows={3}
                value={extra}
                aria-invalid={Boolean(errors["itsm-transition-extra"])}
                placeholder={kind === "problems" ? t("itsm.rootCausePlaceholder") : t("itsm.outcomePlaceholder")}
                onChange={(event) => {
                  setExtra(event.target.value)
                  clearError("itsm-transition-extra")
                }}
              />
              {errors["itsm-transition-extra"] ? <FieldError>{errors["itsm-transition-extra"]}</FieldError> : null}
            </Field>
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2 border-t bg-muted px-5 py-3">
            <DialogClose render={<Button type="button" variant="outline">{t("common.cancel")}</Button>} />
            <Button type="submit" disabled={transition.isPending}>
              {t("itsm.applyStatus")}
            </Button>
          </div>
        </form>
  )
}
