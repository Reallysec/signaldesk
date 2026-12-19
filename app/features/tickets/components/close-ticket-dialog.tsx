// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 结案对话框：工单去 RESOLVED / CLOSED 前选结案码（必填）+ 结案说明（可选）。
 *
 * 所有人工关单入口（详情页状态行、详情页头部菜单、看板拖动、看板侧栏、列表批量）都走
 * useClosureGate：去终态先弹框拿结案码，别的状态直接放行。
 * why 收成一个 hook：入口有五个，各自写一份弹框必然有一处漏，漏掉的那个入口会被后端 400 打回来，
 * 用户只看到一句「必须选择结案码」却没有地方选。
 */
import { useCallback, useRef, useState, type ReactNode } from "react"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"

import {
  HUMAN_CLOSURE_CODES,
  needsClosure,
  type ClosureCode,
  type ClosurePayload,
  type HumanClosureCode,
  type TicketStatus,
} from "../api"

const NOTE_MAX = 2000

function isHumanCode(code: unknown): code is HumanClosureCode {
  return typeof code === "string" && (HUMAN_CLOSURE_CODES as readonly string[]).includes(code)
}

export function CloseTicketDialog({
  open,
  onOpenChange,
  status,
  subject,
  defaultCode,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  status: TicketStatus
  /** 标题里显示的对象：工单编号，或批量时的「N 张工单」 */
  subject: string
  defaultCode?: ClosureCode | null
  onConfirm: (closure: ClosurePayload) => void
}) {
  const { t } = useLanguage()
  // 已有的人工码带出来当默认值（RESOLVED → CLOSED 时不用再想一遍）；系统码不预选
  const [code, setCode] = useState<HumanClosureCode | "">(isHumanCode(defaultCode) ? defaultCode : "")
  const [note, setNote] = useState("")
  // 同一次连点会在重渲染前打进两次 onConfirm。状态流转有乐观锁，第二次以失败 toast 收场。
  const sentRef = useRef(false)
  const [sent, setSent] = useState(false)

  function submit() {
    if (!code || sentRef.current) return
    sentRef.current = true
    setSent(true)
    const trimmed = note.trim()
    onConfirm({ closureCode: code, ...(trimmed ? { closureNote: trimmed } : {}) })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("closure.dialogTitle", subject, t(`status.${status}`))}</DialogTitle>
          <DialogDescription>{t("closure.dialogDesc")}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <Field className="gap-1.5">
            <FieldLabel htmlFor="closure-code">{t("closure.code")}</FieldLabel>
            <Select
              value={code}
              onValueChange={(next) => isHumanCode(next) && setCode(next)}
            >
              <SelectTrigger id="closure-code" className="w-full" aria-required="true">
                <SelectValue>
                  {code ? t(`closure.codes.${code}`) : t("closure.codePlaceholder")}
                </SelectValue>
              </SelectTrigger>
              <SelectContent className="w-(--anchor-width)">
                <SelectGroup>
                  {HUMAN_CLOSURE_CODES.map((c) => (
                    <SelectItem key={c} value={c}>
                      <span className="flex flex-col gap-0.5">
                        <span>{t(`closure.codes.${c}`)}</span>
                        <span className="text-xs text-muted-foreground">{t(`closure.hints.${c}`)}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          <Field className="gap-1.5">
            <FieldLabel htmlFor="closure-note">{t("closure.note")}</FieldLabel>
            <Textarea
              id="closure-note"
              rows={3}
              maxLength={NOTE_MAX}
              value={note}
              placeholder={t("closure.notePlaceholder")}
              onChange={(event) => setNote(event.target.value)}
            />
            <FieldDescription>{t("closure.noteHint")}</FieldDescription>
          </Field>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" disabled={!code || sent} aria-busy={sent} onClick={submit}>
            {t("closure.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

interface PendingClosure {
  status: TicketStatus
  subject: string
  defaultCode?: ClosureCode | null
}

/**
 * 关单闸门。用法：
 *   const gate = useClosureGate()
 *   gate.request({ status, subject: ticket.ticketNumber, defaultCode: ticket.closureCode },
 *     (closure) => updateStatus.mutate({ id, status, closure }))
 *   ...
 *   {gate.dialog}
 * 去非终态时直接以 closure=undefined 调回调，不弹框。
 */
export function useClosureGate(): {
  request: (target: PendingClosure, run: (closure?: ClosurePayload) => void) => void
  dialog: ReactNode
} {
  const [pending, setPending] = useState<PendingClosure | null>(null)
  // 回调放 ref 而不是 state：函数进 state 会被当成更新函数调用
  const runRef = useRef<((closure?: ClosurePayload) => void) | null>(null)
  // 每次打开换一个 key，让对话框内部的选择 / 说明从默认值重新开始
  const [openSeq, setOpenSeq] = useState(0)

  const request = useCallback((target: PendingClosure, run: (closure?: ClosurePayload) => void) => {
    if (!needsClosure(target.status)) {
      run(undefined)
      return
    }
    runRef.current = run
    setOpenSeq((n) => n + 1)
    setPending(target)
  }, [])

  const dialog = pending ? (
    <CloseTicketDialog
      key={openSeq}
      open
      onOpenChange={(open) => {
        if (!open) setPending(null)
      }}
      status={pending.status}
      subject={pending.subject}
      defaultCode={pending.defaultCode}
      onConfirm={(closure) => {
        const run = runRef.current
        setPending(null)
        run?.(closure)
      }}
    />
  ) : null

  return { request, dialog }
}
