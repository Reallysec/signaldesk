// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from app/features/exceptions/components/exception-detail-sheet.tsx
 * (ReUI sheet-8 shell + sheet-11 Section / FactRow + event-calendar-2 action bar).
 *
 *   SheetContent shell   -> @reui/sheet-8, the same object the create sheet in
 *                           this folder uses, so both panels are one surface.
 *   SheetHeader          -> @reui/sheet-11's `min-h-11 px-5` bar: mono record id
 *                           on the left, ghost SheetClose on the right.
 *   `Section` / `FactRow` -> @reui/sheet-11, byte for byte.
 *   Action bar           -> @reui/event-calendar-2's `bg-muted border-t` bar:
 *                           destructive left with `me-auto`, primary right.
 *
 * 数据换成审批（GET /api/approvals 的一行，带 steps）：
 *   Section「申请」      -> 标题、类型、关联对象、申请说明、发起人、时间
 *   Section「审批步骤」  -> Timeline（写法照 tickets/detail-page/ticket-trace.tsx），
 *                           逐级：审批人、决策徽章、意见、决策人与时间
 *   Section「审批意见」  -> 轮到我时才出现的 Textarea，通过 / 驳回都带上它
 *   动作条              -> 轮到我：左「驳回」右「通过」；我是发起人且待审：左「撤回申请」
 *                           （AlertDialog 确认，照 exception 的 DeleteConfirm）
 */
import { useState, type ReactElement, type ReactNode } from "react"
import {
  CheckIcon,
  CircleDotIcon,
  ClipboardCheckIcon,
  MinusIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react"
import { toast } from "sonner"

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
import { Badge } from "@/components/reui/badge"
import {
  Timeline,
  TimelineContent,
  TimelineHeader,
  TimelineIndicator,
  TimelineItem,
  TimelineSeparator,
  TimelineTitle,
} from "@/components/reui/timeline"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import { useLanguage } from "@/context/language-provider"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"

import {
  canCancel,
  canDecide,
  useCancelApproval,
  useDecideApproval,
  type Approval,
  type ApprovalStep,
} from "../api"
import { approverLabel, StatusBadge } from "./approval-columns"
import { STEP_BADGE_VARIANT, STEP_LABEL_KEY, TYPE_LABEL_KEY } from "./data"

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

// @reui/sheet-11 `FactRow`, verbatim.
function FactRow({
  label,
  value,
  mono,
}: {
  label: string
  value: ReactNode
  mono?: boolean
}) {
  return (
    <div className="contents">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "min-w-0 text-sm text-foreground",
          mono && "font-mono text-xs"
        )}
      >
        {value}
      </dd>
    </div>
  )
}

function CancelConfirm({
  title,
  onConfirm,
  children,
}: {
  title: string
  onConfirm: () => void
  children: ReactNode
}) {
  const { t } = useLanguage()
  return (
    <AlertDialog>
      <AlertDialogTrigger render={children as ReactElement} />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("approval.cancelConfirmTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("approval.cancelConfirmDesc", title)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            {t("approval.cancel")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** 步骤指示灯：通过打勾、驳回打叉、跳过横线、当前步圆点 */
function stepIcon(step: ApprovalStep, isCurrent: boolean) {
  if (step.status === "APPROVED") return <CheckIcon className="size-3" />
  if (step.status === "REJECTED") return <XIcon className="size-3" />
  if (step.status === "SKIPPED") return <MinusIcon className="size-3" />
  return isCurrent ? <CircleDotIcon className="size-3" /> : <ClipboardCheckIcon className="size-3" />
}

function StepsTimeline({ approval }: { approval: Approval }) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()
  // Timeline 的 value 是「已完成到第几步」：当前步之前的都点亮
  return (
    <Timeline value={approval.currentStep - 1}>
      {approval.steps.map((step) => {
        const isCurrent = approval.status === "PENDING" && step.stepIndex === approval.currentStep
        const failed = step.status === "REJECTED"
        return (
          <TimelineItem key={step.id} step={step.stepIndex}>
            <TimelineHeader>
              <TimelineSeparator className="bg-border group-data-[orientation=vertical]/timeline:h-[calc(100%-1.25rem-0.5rem)] group-data-[orientation=vertical]/timeline:translate-y-6" />
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <TimelineTitle className="text-sm font-semibold">
                  {t("approval.stepLevel", String(step.stepIndex))}
                  <span className="text-muted-foreground font-normal"> · {approverLabel(step, t)}</span>
                </TimelineTitle>
                <Badge variant={STEP_BADGE_VARIANT[step.status]} size="sm">
                  {t(STEP_LABEL_KEY[step.status])}
                </Badge>
              </div>
              <TimelineIndicator
                className={cn(
                  "bg-muted text-muted-foreground group-data-completed/timeline-item:bg-primary group-data-completed/timeline-item:text-primary-foreground flex size-5 items-center justify-center border-none",
                  failed && "bg-destructive/10 text-destructive dark:bg-destructive/20"
                )}
              >
                {stepIcon(step, isCurrent)}
              </TimelineIndicator>
            </TimelineHeader>
            <TimelineContent className="mt-1 space-y-1">
              <p className="text-muted-foreground text-xs">
                {step.approverId
                  ? t("approval.byUser")
                  : t("approval.byRole")}
              </p>
              {step.comment ? (
                <p className="text-foreground/85 text-sm leading-5 whitespace-pre-wrap">{step.comment}</p>
              ) : null}
              {step.decidedByName ? (
                <p className="text-muted-foreground text-xs leading-5 tabular-nums">
                  {step.decidedByName} · {formatDateTime(step.decidedAt, dateLocale)}
                </p>
              ) : null}
            </TimelineContent>
          </TimelineItem>
        )
      })}
    </Timeline>
  )
}

export function ApprovalDetailSheet({
  approval,
  me,
  onOpenChange,
}: {
  approval: Approval | null
  /** 当前登录用户，来自 _app 的 loader；决定动作条显示哪些按钮 */
  me: { userId: string; role: string } | null
  onOpenChange: (open: boolean) => void
}) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()
  const [comment, setComment] = useState("")
  const decide = useDecideApproval()
  const cancel = useCancelApproval()

  const decidable = approval ? canDecide(approval, me) : false
  const cancellable = approval ? canCancel(approval, me) : false

  function submitDecision(decision: "APPROVED" | "REJECTED") {
    if (!approval) return
    decide.mutate(
      { id: approval.id, stepIndex: approval.currentStep, decision, comment },
      {
        onSuccess: () => {
          toast.success(t("approval.decided"))
          setComment("")
          onOpenChange(false)
        },
        onError: (e: Error) => toast.error(e.message || t("approval.decideError")),
      }
    )
  }

  function submitCancel() {
    if (!approval) return
    cancel.mutate(approval.id, {
      onSuccess: () => {
        toast.success(t("approval.cancelled"))
        onOpenChange(false)
      },
      onError: (e: Error) => toast.error(e.message || t("approval.cancelError")),
    })
  }

  return (
    <Sheet
      open={approval !== null}
      onOpenChange={(open) => {
        if (!open) setComment("")
        onOpenChange(open)
      }}
    >
      <SheetContent
        side="right"
        showCloseButton={false}
        initialFocus={false}
        className="inset-y-4! right-4! left-auto z-50 flex h-[calc(100svh-2rem)]! w-[min(30rem,calc(100vw-2rem))]! max-w-[30rem]! flex-col gap-0 overflow-hidden rounded-xl border-0! bg-popover p-0 outline-none"
      >
        {/* Header - @reui/sheet-11's `min-h-11 px-5` bar. */}
        <SheetHeader className="shrink-0 gap-0 border-b p-0">
          <div className="flex min-h-10 items-center justify-between gap-2 px-5">
            <span className="inline-flex items-center gap-2 font-mono text-xs text-muted-foreground">
              <ClipboardCheckIcon className="size-3.5" aria-hidden="true" />
              {approval?.id ?? ""}
            </span>
            <SheetCloseButton label={t("common.close")} />
          </div>
        </SheetHeader>

        {approval ? (
          <>
            <div className="min-h-0 flex-1">
              <ScrollArea className="h-full">
                <Section>
                  <div className="flex min-w-0 flex-col gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <SheetTitle className="min-w-0 truncate text-base font-semibold">
                        {approval.title}
                      </SheetTitle>
                      <StatusBadge status={approval.status} t={t} />
                      <Badge variant="outline" className="shrink-0">
                        {t(TYPE_LABEL_KEY[approval.type])}
                      </Badge>
                    </div>
                    <SheetDescription>
                      {t("approval.stepProgress", String(approval.currentStep), String(approval.steps.length))}
                      {" · "}
                      {t("approval.requestedBy", approval.requestedByName)}
                    </SheetDescription>
                  </div>
                </Section>

                <Separator className="opacity-60" />

                <Section label={t("approval.sectionRequest")}>
                  <dl className="grid grid-cols-[7.5rem_1fr] gap-x-4 gap-y-2.5">
                    <FactRow label={t("approval.fieldTitle")} value={approval.title} />
                    <FactRow label={t("approval.fieldType")} value={t(TYPE_LABEL_KEY[approval.type])} />
                    <FactRow
                      label={t("approval.colResource")}
                      value={`${approval.resourceType} / ${approval.resourceId}`}
                      mono
                    />
                    <FactRow
                      label={t("approval.reason")}
                      value={
                        approval.reason ? (
                          <span className="whitespace-pre-wrap">{approval.reason}</span>
                        ) : (
                          "-"
                        )
                      }
                    />
                    <FactRow label={t("approval.colRequester")} value={approval.requestedByName} />
                    <FactRow
                      label={t("approval.colCreatedAt")}
                      value={formatDateTime(approval.createdAt, dateLocale)}
                    />
                  </dl>
                </Section>

                <Separator className="opacity-60" />

                <Section label={t("approval.fieldSteps")}>
                  <StepsTimeline approval={approval} />
                </Section>

                {decidable ? (
                  <>
                    <Separator className="opacity-60" />
                    <Section label={t("approval.comment")}>
                      <Field className="gap-1.5">
                        <FieldLabel htmlFor="approval-comment" className="sr-only">
                          {t("approval.comment")}
                        </FieldLabel>
                        <Textarea
                          id="approval-comment"
                          className="min-h-28"
                          rows={3}
                          value={comment}
                          placeholder={t("approval.commentPlaceholder")}
                          onChange={(event) => setComment(event.target.value)}
                        />
                        <FieldDescription>{t("approval.commentPlaceholder")}</FieldDescription>
                      </Field>
                    </Section>
                  </>
                ) : null}
              </ScrollArea>
            </div>

            {/* Actions - @reui/event-calendar-2's bar. */}
            {decidable || cancellable ? (
              <div className="flex shrink-0 items-center gap-2 border-t bg-muted px-5 py-3">
                {cancellable ? (
                  <CancelConfirm title={approval.title} onConfirm={submitCancel}>
                    <Button
                      type="button"
                      variant="outline"
                      className="me-auto"
                      disabled={cancel.isPending}
                    >
                      <Undo2Icon className="size-4" aria-hidden="true" />
                      {t("approval.cancel")}
                    </Button>
                  </CancelConfirm>
                ) : null}
                {decidable ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      className={cn(!cancellable && "me-auto")}
                      disabled={decide.isPending}
                      onClick={() => submitDecision("REJECTED")}
                    >
                      <XIcon className="size-4" aria-hidden="true" />
                      {t("approval.reject")}
                    </Button>
                    <Button
                      type="button"
                      disabled={decide.isPending}
                      onClick={() => submitDecision("APPROVED")}
                    >
                      <CheckIcon className="size-4" aria-hidden="true" />
                      {t("approval.approve")}
                    </Button>
                  </>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
