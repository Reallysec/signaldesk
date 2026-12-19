// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 工时面板：旧页 worklog-section.tsx 的移植。登记（分钟数、工作时间可补录、
 * 说明）、列表、合计、删除。数据独立取 GET /api/tickets/:id/worklogs，详情
 * 接口不带工时。
 */

import { useState, type FormEvent } from "react"
import { PlusIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"
import { useFormErrors } from "@/features/shared/use-form-errors"

import { useAddWorklog, useDeleteWorklog, useWorklogs, type TicketWorklog } from "../../api"
import { PanelEmpty, Section } from "./section"

const MAX_MINUTES = 1440

function duration(minutes: number, t: (k: string, ...a: string[]) => string) {
  return t("worklog.duration", String(Math.floor(minutes / 60)), String(minutes % 60))
}

/** datetime-local 要的本地时间字符串，不带秒 */
function nowLocal(): string {
  const d = new Date()
  d.setSeconds(0, 0)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function WorklogPanel({
  ticketId,
  frame,
  bare,
}: {
  ticketId: string
  /** 详情页用：渲染成 Frame 卡片 */
  frame?: boolean
  /** 活动卡片页签用：不带外壳 */
  bare?: boolean
}) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()
  const { data, isLoading } = useWorklogs(ticketId)
  const add = useAddWorklog(ticketId)
  const remove = useDeleteWorklog(ticketId)

  const [adding, setAdding] = useState(false)
  const [minutes, setMinutes] = useState("")
  const [workedAt, setWorkedAt] = useState("")
  const [note, setNote] = useState("")
  const [deleteTarget, setDeleteTarget] = useState<TicketWorklog | null>(null)
  const { errors, validate, clearError, resetErrors } = useFormErrors()

  const items = data?.items ?? []

  const rules = {
    "worklog-minutes": () => {
      const n = Number(minutes)
      return Number.isInteger(n) && n > 0 && n <= MAX_MINUTES
        ? undefined
        : `1 - ${MAX_MINUTES}`
    },
  }

  function reset() {
    setMinutes("")
    setWorkedAt("")
    setNote("")
    resetErrors()
    setAdding(false)
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules)) return
    add.mutate(
      {
        minutes: Number(minutes),
        note: note.trim() || undefined,
        workedAt: workedAt ? new Date(workedAt).toISOString() : undefined,
      },
      {
        onSuccess: () => {
          toast.success(t("worklog.addSuccess"))
          reset()
        },
        onError: (e) => toast.error(e instanceof Error ? e.message : t("common.saveFailed")),
      }
    )
  }

  const action = (
    <Button
      type="button"
      size="default"
      variant="outline"
      onClick={() => {
        if (!adding) setWorkedAt(nowLocal())
        setAdding((v) => !v)
      }}
    >
      <PlusIcon aria-hidden />
      {t("worklog.add")}
    </Button>
  )

  return (
    <Section
      frame={frame} bare={bare}
      label={`${t("worklog.tab")}${data ? ` · ${t("worklog.total", duration(data.totalMinutes, t))}` : ""}`}
      action={action}
    >
      {adding ? (
        <form noValidate onSubmit={submit} className="flex flex-col gap-3 rounded-lg border p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field className="gap-1.5">
              <FieldLabel htmlFor="worklog-minutes">{t("worklog.minutes")}</FieldLabel>
              <Input
                id="worklog-minutes"
                type="number"
                min={1}
                max={MAX_MINUTES}
                value={minutes}
                aria-invalid={Boolean(errors["worklog-minutes"])}
                onChange={(e) => {
                  setMinutes(e.target.value)
                  clearError("worklog-minutes")
                }}
              />
              <FieldError>{errors["worklog-minutes"]}</FieldError>
            </Field>
            <Field className="gap-1.5">
              <FieldLabel htmlFor="worklog-worked-at">{t("worklog.workedAt")}</FieldLabel>
              <Input
                id="worklog-worked-at"
                type="datetime-local"
                value={workedAt}
                onChange={(e) => setWorkedAt(e.target.value)}
              />
            </Field>
          </div>
          <Field className="gap-1.5">
            <FieldLabel htmlFor="worklog-note">{t("worklog.note")}</FieldLabel>
            <Input
              id="worklog-note"
              value={note}
              placeholder={t("common.optional")}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={reset}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={add.isPending}>
              {add.isPending ? t("common.saving") : t("common.save")}
            </Button>
          </div>
        </form>
      ) : null}

      {isLoading ? (
        <Skeleton className="h-8 w-full" />
      ) : items.length === 0 ? (
        <PanelEmpty>{t("worklog.empty")}</PanelEmpty>
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((row) => (
            <li key={row.id} className="flex items-start gap-2 text-sm">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium tabular-nums">{duration(row.minutes, t)}</span>
                  <span className="text-xs text-muted-foreground">
                    {row.userName} · {formatDateTime(row.workedAt, dateLocale)}
                  </span>
                </div>
                {row.note ? (
                  <p className="text-xs whitespace-pre-wrap text-muted-foreground">{row.note}</p>
                ) : null}
              </div>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-7 shrink-0 text-destructive"
                aria-label={t("common.delete")}
                onClick={() => setDeleteTarget(row)}
              >
                <Trash2Icon aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("common.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("worklog.deleteConfirm")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => {
                if (!deleteTarget) return
                remove.mutate(deleteTarget.id, {
                  onSuccess: () => {
                    toast.success(t("worklog.deleteSuccess"))
                    setDeleteTarget(null)
                  },
                  onError: (e) =>
                    toast.error(e instanceof Error ? e.message : t("common.deleteFailed")),
                })
              }}
            >
              {t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Section>
  )
}
