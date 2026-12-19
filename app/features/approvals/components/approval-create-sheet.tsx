// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from app/features/exceptions/components/add-exception-sheet.tsx
 * (ReUI sheet-8 shell + dialog-13 form body; class strings verbatim).
 *
 * 数据换成发起审批（POST /api/approvals）：
 *   审批类型 Select + 标题        -> 第一行 `grid gap-3 sm:grid-cols-2`
 *   {type} ID Input               -> 占位随类型变（RESOURCE_TYPE 映射）
 *   申请说明 Textarea
 *   审批步骤构建器                -> 每级：方式 Select（指定人 / 按角色）+ 审批人 Select
 *                                    （GET /api/users）或角色 Select + 删除；「加一级」。
 *                                    写法照 automation/assignment/condition-builder.tsx
 *   校验                          -> features/shared/use-form-errors + FieldError，
 *                                    提交按钮不置灰
 * 没有编辑态：后端没有更新接口，审批发起后只能决策或撤回。
 */
import { useState, type FormEvent } from "react"
import { useQuery } from "@tanstack/react-query"
import { HashIcon, PlusIcon, TextIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import { ScrollArea } from "@/components/ui/scroll-area"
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
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Textarea } from "@/components/ui/textarea"

import { useFormErrors } from "@/features/shared/use-form-errors"
import { SheetCloseButton } from "@/features/shared/sheet-close-button"
import { fetchUsers, teamKeys, type UserRole } from "@/features/team/api"
import { ROLE_LABEL_KEY } from "@/features/team/components/data"

import { useCreateApproval, type Approval, type ApprovalType } from "../api"
import { APPROVAL_TYPES, APPROVER_ROLES, RESOURCE_TYPE, TYPE_LABEL_KEY } from "./data"

const FORM_ID = "approval-form"
const MAX_STEPS = 10

/** 每一步要么指定到人，要么按角色，与后端 validateSteps 同一条要求 */
interface StepDraft {
  mode: "role" | "user"
  role: string
  userId: string
}

const emptyStep = (): StepDraft => ({ mode: "role", role: "SOC_MANAGER", userId: "" })

export function ApprovalCreateSheet({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (approval: Approval) => void
}) {
  const { t } = useLanguage()
  const create = useCreateApproval()

  const [type, setType] = useState<ApprovalType>("TICKET_CLOSE")
  const [title, setTitle] = useState("")
  const [resourceId, setResourceId] = useState("")
  const [reason, setReason] = useState("")
  const [steps, setSteps] = useState<StepDraft[]>([emptyStep()])

  const { errors, validate, clearError, resetErrors } = useFormErrors()

  // 指定到人时要给个可选列表，不能让人去背 userId；抽屉没开不取
  const { data: users = [] } = useQuery({
    queryKey: teamKeys.users,
    queryFn: fetchUsers,
    enabled: open,
  })

  const rules = {
    "approval-title": () => (title.trim() ? undefined : t("approval.errTitle")),
    "approval-resource": () =>
      resourceId.trim() ? undefined : t("approval.errResource"),
    "approval-steps": () =>
      steps.length > 0 && steps.every((s) => (s.mode === "user" ? Boolean(s.userId) : Boolean(s.role)))
        ? undefined
        : t("approval.errSteps"),
  }

  function patchStep(index: number, part: Partial<StepDraft>) {
    setSteps((current) => current.map((s, i) => (i === index ? { ...s, ...part } : s)))
    clearError("approval-steps")
  }

  function reset() {
    setType("TICKET_CLOSE")
    setTitle("")
    setResourceId("")
    setReason("")
    setSteps([emptyStep()])
    resetErrors()
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules)) return

    create.mutate(
      {
        type,
        title: title.trim(),
        reason: reason.trim() || undefined,
        resourceType: RESOURCE_TYPE[type],
        resourceId: resourceId.trim(),
        steps: steps.map((s) =>
          s.mode === "user"
            ? {
                approverId: s.userId,
                approverName: users.find((u) => u.id === s.userId)?.name ?? null,
              }
            : { approverRole: s.role }
        ),
      },
      {
        onSuccess: (approval) => {
          toast.success(t("approval.created"))
          if (approval) onCreated(approval)
          reset()
          onOpenChange(false)
        },
        onError: (e: Error) => toast.error(e.message || t("approval.createError")),
      }
    )
  }

  const resourceLabel = t(RESOURCE_TYPE[type] === "Ticket" ? "approval.fieldTicket" : "approval.fieldUser")
  const resourcePlaceholder = RESOURCE_TYPE[type] === "Ticket" ? "TKT-202609-000001" : t("approval.userPlaceholder")

  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) resetErrors()
        onOpenChange(nextOpen)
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
              {t("approval.create")}
            </SheetTitle>
            <SheetCloseButton label={t("common.close")} />
          </div>
          <SheetDescription className="sr-only">{t("approval.createHint")}</SheetDescription>
        </SheetHeader>

        <ScrollArea className="min-h-0 flex-1">
          <form id={FORM_ID} noValidate onSubmit={handleSubmit}>
            <FieldGroup className="gap-4 p-5">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field className="gap-1.5">
                  <FieldLabel htmlFor="approval-type">{t("approval.fieldType")}</FieldLabel>
                  <Select
                    value={type}
                    onValueChange={(next) => next && setType(next as ApprovalType)}
                  >
                    <SelectTrigger id="approval-type">
                      <SelectValue>{t(TYPE_LABEL_KEY[type])}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {APPROVAL_TYPES.map((option) => (
                        <SelectItem key={option} value={option}>
                          {t(TYPE_LABEL_KEY[option])}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>

                <Field className="gap-1.5">
                  <FieldLabel htmlFor="approval-title">{t("approval.fieldTitle")}</FieldLabel>
                  <InputGroup>
                    <InputGroupAddon>
                      <InputGroupText>
                        <TextIcon aria-hidden="true" />
                      </InputGroupText>
                    </InputGroupAddon>
                    <InputGroupInput
                      id="approval-title"
                      value={title}
                      placeholder={t("approval.titlePlaceholder")}
                      aria-invalid={Boolean(errors["approval-title"])}
                      onChange={(event) => {
                        setTitle(event.target.value)
                        clearError("approval-title")
                      }}
                    />
                  </InputGroup>
                  <FieldError>{errors["approval-title"]}</FieldError>
                </Field>
              </div>

              <Field className="gap-1.5">
                <FieldLabel htmlFor="approval-resource">{resourceLabel}</FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <InputGroupText>
                      <HashIcon aria-hidden="true" />
                    </InputGroupText>
                  </InputGroupAddon>
                  <InputGroupInput
                    id="approval-resource"
                    value={resourceId}
                    className="font-mono text-xs"
                    placeholder={resourcePlaceholder}
                    aria-invalid={Boolean(errors["approval-resource"])}
                    onChange={(event) => {
                      setResourceId(event.target.value)
                      clearError("approval-resource")
                    }}
                  />
                </InputGroup>
                <FieldError>{errors["approval-resource"]}</FieldError>
              </Field>

              <Field className="gap-1.5">
                <FieldLabel htmlFor="approval-reason">{t("approval.fieldReason")}</FieldLabel>
                <Textarea
                  id="approval-reason"
                  value={reason}
                  rows={8}
                  className="min-h-48"
                  placeholder={t("approval.reasonPlaceholder")}
                  onChange={(event) => setReason(event.target.value)}
                />
              </Field>

              {/* 审批步骤构建器，写法照 automation/assignment/condition-builder.tsx */}
              <Field className="gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel>{t("approval.fieldSteps")}</FieldLabel>
                  <Button
                    type="button"
                    variant="outline"
                    size="default"
                    disabled={steps.length >= MAX_STEPS}
                    onClick={() => setSteps((current) => [...current, emptyStep()])}
                  >
                    <PlusIcon aria-hidden="true" />
                    {t("approval.addStep")}
                  </Button>
                </div>
                <FieldDescription>{t("approval.stepsHint")}</FieldDescription>
                <div className="flex flex-col gap-2">
                  {steps.map((step, index) => (
                    <div
                      key={index}
                      className="grid grid-cols-[1.25rem_7rem_1fr_auto] items-center gap-2"
                    >
                      <span className="text-muted-foreground text-xs tabular-nums">{index + 1}</span>
                      <Select
                        value={step.mode}
                        onValueChange={(next) =>
                          next && patchStep(index, { mode: next as StepDraft["mode"] })
                        }
                      >
                        <SelectTrigger aria-label={t("approval.stepMode")}>
                          <SelectValue>
                            {step.mode === "user" ? t("approval.byUser") : t("approval.byRole")}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="role">{t("approval.byRole")}</SelectItem>
                          <SelectItem value="user">{t("approval.byUser")}</SelectItem>
                        </SelectContent>
                      </Select>
                      {step.mode === "role" ? (
                        <Select
                          value={step.role}
                          onValueChange={(next) => next && patchStep(index, { role: next })}
                        >
                          <SelectTrigger aria-label={t("users.role")}>
                            <SelectValue>
                              {t(ROLE_LABEL_KEY[step.role as UserRole] ?? step.role, step.role)}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            {APPROVER_ROLES.map((role) => (
                              <SelectItem key={role} value={role}>
                                {t(ROLE_LABEL_KEY[role])}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Select
                          value={step.userId}
                          onValueChange={(next) => patchStep(index, { userId: next ?? "" })}
                        >
                          <SelectTrigger
                            aria-label={t("approval.pickUser")}
                            aria-invalid={Boolean(errors["approval-steps"]) && !step.userId}
                          >
                            <SelectValue placeholder={t("approval.pickUser")}>
                              {users.find((u) => u.id === step.userId)?.name ?? t("approval.pickUser")}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            {users.map((u) => (
                              <SelectItem key={u.id} value={u.id}>
                                {u.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t("approval.removeStep")}
                        disabled={steps.length <= 1}
                        onClick={() =>
                          setSteps((current) => current.filter((_, i) => i !== index))
                        }
                      >
                        <Trash2Icon aria-hidden="true" />
                      </Button>
                    </div>
                  ))}
                </div>
                <FieldError>{errors["approval-steps"]}</FieldError>
              </Field>
            </FieldGroup>
          </form>
        </ScrollArea>

        <SheetFooter className="grid min-w-0 shrink-0 grid-cols-2 gap-3 border-t bg-muted px-5 py-4">
          <SheetClose
            render={
              <Button type="button" variant="outline" className="w-full">
                {t("common.cancel")}
              </Button>
            }
          />
          <Button type="submit" form={FORM_ID} className="w-full" disabled={create.isPending}>
            {t("approval.submit")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
