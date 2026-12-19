// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 升级面板：旧页 escalate-dialog.tsx 的表单（目标层级可选，默认升一级；原因
 * 必填）加详情接口带出来的升级历史（POST /api/tickets/:id/escalate）。
 */

import { useState, type FormEvent } from "react"
import { ArrowUpRightIcon, BotIcon } from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"
import { useFormErrors } from "@/features/shared/use-form-errors"

import type { TicketEscalation } from "@/features/tickets/api"
import { PanelEmpty, Section } from "@/features/tickets/components/detail/section"

import { ESCALATION_LEVELS, useEscalateTicket, type EscalationLevel } from "../escalation-api"

/** 抽屉里是一个页签，详情页里是一张卡片 */
export interface TicketEscalationPanelProps {
  ticketId: string
  currentLevel: string | null
  escalations: TicketEscalation[]
  /** 详情页用：渲染成 Frame 卡片 */
  frame?: boolean
}

const AUTO = "__auto__"

export function EscalationPanel({
  ticketId,
  currentLevel,
  escalations,
  frame,
}: TicketEscalationPanelProps) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()
  const escalate = useEscalateTicket(ticketId)
  const [open, setOpen] = useState(false)
  const [toLevel, setToLevel] = useState(AUTO)
  const [reason, setReason] = useState("")
  const { errors, validate, clearError, resetErrors } = useFormErrors()

  const rules = {
    "escalate-reason": () => (reason.trim() ? undefined : t("detail.escalateReason")),
  }

  function reset() {
    setOpen(false)
    setToLevel(AUTO)
    setReason("")
    resetErrors()
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules)) return
    escalate.mutate(
      {
        toLevel: toLevel === AUTO ? undefined : (toLevel as EscalationLevel),
        reason: reason.trim(),
      },
      {
        onSuccess: (data) => {
          toast.success(t("detail.escalateSuccess"), {
            description: data
              ? `${data.fromLevel} → ${data.toLevel}${data.targetGroup ? ` · ${data.targetGroup}` : ""}`
              : undefined,
          })
          reset()
        },
        onError: (e) =>
          toast.error(t("detail.escalateFailed"), {
            description: e instanceof Error ? e.message : undefined,
          })
      }
    )
  }

  // 已经是最高级就没得升
  const atTop = currentLevel === ESCALATION_LEVELS[ESCALATION_LEVELS.length - 1]

  const action = (
    <Button
      type="button"
      size="default"
      variant="outline"
      disabled={atTop}
      onClick={() => (open ? reset() : setOpen(true))}
    >
      <ArrowUpRightIcon aria-hidden />
      {t("detail.escalateBtn")}
    </Button>
  )

  return (
    <Section frame={frame} label={`${t("detail.escalateTitle")} (${escalations.length})`} action={action}>
      {open ? (
        <form noValidate onSubmit={submit} className="flex flex-col gap-3 rounded-lg border p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field className="gap-1.5">
              <FieldLabel>{t("detail.escalateCurrent")}</FieldLabel>
              <div className="text-sm font-medium">{currentLevel ?? t("common.none")}</div>
            </Field>
            <Field className="gap-1.5">
              <FieldLabel htmlFor="escalate-level">{t("detail.escalateTargetLabel")}</FieldLabel>
              <Select value={toLevel} onValueChange={(next) => setToLevel(next ?? AUTO)}>
                <SelectTrigger id="escalate-level">
                  <SelectValue>
                    {toLevel === AUTO ? t("detail.escalateTargetAuto") : toLevel}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AUTO}>{t("detail.escalateTargetAuto")}</SelectItem>
                  {ESCALATION_LEVELS.filter((level) => level !== currentLevel).map((level) => (
                    <SelectItem key={level} value={level}>
                      {level}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
          <Field className="gap-1.5">
            <FieldLabel htmlFor="escalate-reason">{t("detail.escalateReasonLabel")}</FieldLabel>
            <Textarea
              id="escalate-reason"
              className="min-h-28"
              rows={3}
              value={reason}
              placeholder={t("detail.escalateReason")}
              aria-invalid={Boolean(errors["escalate-reason"])}
              onChange={(e) => {
                setReason(e.target.value)
                clearError("escalate-reason")
              }}
            />
            <FieldError>{errors["escalate-reason"]}</FieldError>
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={reset}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={escalate.isPending}>
              {escalate.isPending ? t("detail.escalateSubmitting") : t("detail.escalateConfirm")}
            </Button>
          </div>
        </form>
      ) : null}

      {escalations.length === 0 ? (
        <PanelEmpty>{t("detail.escalateEmpty", "尚未升级过")}</PanelEmpty>
      ) : (
        <ul className="flex flex-col gap-2">
          {escalations.map((item) => (
            <li key={item.id} className="flex flex-col gap-1 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="warning-outline">
                  {item.fromLevel} → {item.toLevel}
                </Badge>
                {item.isAutomatic ? (
                  <Badge variant="outline">
                    <BotIcon aria-hidden />
                    {item.slaNode ?? "SLA"}
                  </Badge>
                ) : null}
                <span className="text-xs text-muted-foreground">
                  {formatDateTime(item.createdAt, dateLocale)}
                </span>
              </div>
              <p className="text-sm whitespace-pre-wrap text-foreground/85">{item.reason}</p>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}
