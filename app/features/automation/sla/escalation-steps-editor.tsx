// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * SLA 规则抽屉里的「升级策略」段：多级，每级 = 触发条件 + 动作。
 *
 * 结构与后端 server/services/escalation-policy.ts 的 escalationStepSchema 一一对应；
 * 校验口径也与后端 validateEscalationSteps 相同（按时长触发要分钟数、按百分比要节点 + 百分比、
 * 改派到组要选组、每级至少一个动作），前端先拦，后端兜底。
 *
 * 表单里数字存字符串（同 sla-rules-panel 的时限输入框），提交时 formToSteps 再转数字。
 * 错误键就是控件的 DOM id（useFormErrors 的约定），由面板统一 validate。
 */

import { useMemo } from "react"
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxValue,
  useComboboxAnchor,
} from "@/components/ui/combobox"
import { Field, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useUserGroups } from "@/features/team/api"
import { ROLE_LABEL_KEY } from "@/features/team/components/data"
import { useAssignableUsers } from "@/features/tickets/api"
import { useSchedules } from "@/features/oncall/api"

import {
  ESCALATION_NOTIFY_ROLES,
  ESCALATION_SLA_NODES,
  ESCALATION_TARGET_OPTIONS,
  ESCALATION_TRIGGERS,
  MAX_ESCALATION_STEPS,
  type EscalationNotifyRole,
  type EscalationSlaNode,
  type EscalationTrigger,
} from "./api"
import { describeTrigger } from "./escalation-labels"

import {
  NONE,
  needsGroup,
  newStep,
  type StepForm,
} from "./escalation-form"

export function EscalationStepsEditor({
  steps,
  onChange,
  errors,
  clearError,
}: {
  steps: StepForm[]
  onChange: (next: StepForm[]) => void
  errors: Record<string, string>
  clearError: (id: string) => void
}) {
  const { t } = useLanguage()
  const { data: users = [] } = useAssignableUsers()
  const { data: groupsResult } = useUserGroups(true)
  const groups = useMemo(
    () => (groupsResult?.groups ?? []).filter((g) => g.isActive).map((g) => g.name),
    [groupsResult]
  )
  const userName = useMemo(() => new Map(users.map((u) => [u.id, u.name])), [users])
  // 「当前值班人」目标可选的值班表：值班主管表不在其列（它是兜底那一站）
  const { data: schedulesResult } = useSchedules()
  const onCallSchedules = useMemo(
    () => (schedulesResult?.items ?? []).filter((s) => s.isActive && !s.isDutyManager),
    [schedulesResult]
  )

  const update = (i: number, patch: Partial<StepForm>) =>
    onChange(steps.map((s, idx) => (idx === i ? { ...s, ...patch } : s)))
  const move = (i: number, delta: number) => {
    const j = i + delta
    if (j < 0 || j >= steps.length) return
    const next = [...steps]
    ;[next[i], next[j]] = [next[j], next[i]]
    onChange(next)
  }

  return (
    <FieldSet className="gap-3">
      <FieldLegend variant="label" className="m-0">
        {t("slaEsc.title")}
      </FieldLegend>
      <FieldDescription className="m-0">{t("slaEsc.hint")}</FieldDescription>

      {steps.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("slaEsc.empty")}</p>
      ) : null}

      {steps.map((step, i) => {
        const p = `esc-${i}`
        const isPercent = step.trigger === "SLA_PERCENT"
        return (
          <div key={step.id} className="flex flex-col gap-3 rounded-lg border p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-medium text-foreground">{t("slaEsc.levelN", String(i + 1))}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {describeTrigger(
                    isPercent
                      ? { trigger: step.trigger, slaNode: step.slaNode, percent: step.percent }
                      : { trigger: step.trigger, afterMinutes: step.afterMinutes },
                    t
                  )}
                </span>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t("slaEsc.moveUp")}
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  <ArrowUpIcon aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t("slaEsc.moveDown")}
                  disabled={i === steps.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDownIcon aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t("slaEsc.remove")}
                  onClick={() => onChange(steps.filter((_, idx) => idx !== i))}
                >
                  <Trash2Icon aria-hidden="true" />
                </Button>
              </div>
            </div>

            <Field className="gap-1.5">
              <FieldLabel htmlFor={`${p}-name`}>{t("slaEsc.name")}</FieldLabel>
              <Input
                id={`${p}-name`}
                value={step.name}
                maxLength={100}
                placeholder={t("slaEsc.namePlaceholder")}
                onChange={(e) => update(i, { name: e.target.value })}
              />
            </Field>

            {/* 触发条件 */}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field className="gap-1.5">
                <FieldLabel htmlFor={`${p}-trigger`}>{t("slaEsc.trigger")}</FieldLabel>
                <Select
                  value={step.trigger}
                  onValueChange={(next) => {
                    if (!next) return
                    update(i, { trigger: next as EscalationTrigger })
                    clearError(`${p}-minutes`)
                    clearError(`${p}-percent`)
                  }}
                >
                  <SelectTrigger id={`${p}-trigger`} aria-invalid={Boolean(errors[`${p}-trigger`])}>
                    <SelectValue>{t(`slaEsc.trigger.${step.trigger}`)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {ESCALATION_TRIGGERS.map((v) => (
                      <SelectItem key={v} value={v}>
                        {t(`slaEsc.trigger.${v}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldError>{errors[`${p}-trigger`]}</FieldError>
              </Field>

              {isPercent ? (
                <Field className="gap-1.5">
                  <FieldLabel htmlFor={`${p}-node`}>{t("slaEsc.slaNode")}</FieldLabel>
                  <Select
                    value={step.slaNode}
                    onValueChange={(next) => next && update(i, { slaNode: next as EscalationSlaNode })}
                  >
                    <SelectTrigger id={`${p}-node`}>
                      <SelectValue>{t(`slaEsc.node.${step.slaNode}`)}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {ESCALATION_SLA_NODES.map((v) => (
                        <SelectItem key={v} value={v}>
                          {t(`slaEsc.node.${v}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              ) : (
                <Field className="gap-1.5">
                  <FieldLabel htmlFor={`${p}-minutes`}>{t("slaEsc.afterMinutes")}</FieldLabel>
                  <Input
                    id={`${p}-minutes`}
                    type="number"
                    min={1}
                    step={1}
                    inputMode="numeric"
                    value={step.afterMinutes}
                    aria-invalid={Boolean(errors[`${p}-minutes`])}
                    onChange={(e) => {
                      update(i, { afterMinutes: e.target.value })
                      clearError(`${p}-minutes`)
                    }}
                  />
                  <FieldError>{errors[`${p}-minutes`]}</FieldError>
                </Field>
              )}
            </div>

            {isPercent ? (
              <Field className="gap-1.5">
                <FieldLabel htmlFor={`${p}-percent`}>{t("slaEsc.percent")}</FieldLabel>
                <Input
                  id={`${p}-percent`}
                  type="number"
                  min={1}
                  max={500}
                  step={1}
                  inputMode="numeric"
                  className="w-32"
                  value={step.percent}
                  aria-invalid={Boolean(errors[`${p}-percent`])}
                  onChange={(e) => {
                    update(i, { percent: e.target.value })
                    clearError(`${p}-percent`)
                  }}
                />
                <FieldDescription className="m-0">{t("slaEsc.percentHint")}</FieldDescription>
                <FieldError>{errors[`${p}-percent`]}</FieldError>
              </Field>
            ) : (
              <FieldDescription className="m-0">{t(`slaEsc.triggerHint.${step.trigger}`)}</FieldDescription>
            )}

            {/* 动作：通知 */}
            <Field className="gap-1.5">
              <FieldLabel htmlFor={`${p}-roles`}>{t("slaEsc.notifyRoles")}</FieldLabel>
              <ToggleGroup
                id={`${p}-roles`}
                multiple
                value={step.notifyRoles}
                onValueChange={(value) => {
                  update(i, { notifyRoles: value as EscalationNotifyRole[] })
                  clearError(`${p}-trigger`)
                }}
                variant="outline"
                size="sm"
                className="flex-wrap"
              >
                {ESCALATION_NOTIFY_ROLES.map((r) => (
                  <ToggleGroupItem key={r} value={r}>
                    {t(ROLE_LABEL_KEY[r])}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Field>

            <MultiPick
              id={`${p}-groups`}
              label={t("slaEsc.notifyGroups")}
              items={groups}
              value={step.notifyGroups}
              labelOf={(g) => g}
              emptyText={t("slaEsc.noGroups")}
              onChange={(v) => {
                update(i, { notifyGroups: v })
                clearError(`${p}-trigger`)
              }}
            />
            <MultiPick
              id={`${p}-users`}
              label={t("slaEsc.notifyUsers")}
              items={users.map((u) => u.id)}
              value={step.notifyUserIds}
              labelOf={(id) => userName.get(id) ?? id}
              emptyText={t("slaEsc.noUsers")}
              onChange={(v) => {
                update(i, { notifyUserIds: v })
                clearError(`${p}-trigger`)
              }}
            />
            <FieldDescription className="m-0">{t("slaEsc.notifyHint")}</FieldDescription>

            {/* 动作：改派 */}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field className="gap-1.5">
                <FieldLabel htmlFor={`${p}-reassign`}>{t("slaEsc.reassign")}</FieldLabel>
                <Select
                  value={step.reassignType}
                  onValueChange={(next) => {
                    if (!next) return
                    update(i, { reassignType: next as StepForm["reassignType"] })
                    clearError(`${p}-reassign-group`)
                    clearError(`${p}-trigger`)
                  }}
                >
                  <SelectTrigger id={`${p}-reassign`}>
                    <SelectValue>{t(`slaEsc.target.${step.reassignType}`)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {[NONE, ...ESCALATION_TARGET_OPTIONS].map((v) => (
                      <SelectItem key={v} value={v}>
                        {t(`slaEsc.target.${v}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              {needsGroup(step.reassignType) ? (
                <Field className="gap-1.5">
                  <FieldLabel htmlFor={`${p}-reassign-group`}>{t("slaEsc.targetGroup")}</FieldLabel>
                  <Select
                    value={step.reassignGroup || NONE}
                    onValueChange={(next) => {
                      if (!next || next === NONE) return
                      update(i, { reassignGroup: next })
                      clearError(`${p}-reassign-group`)
                    }}
                  >
                    <SelectTrigger
                      id={`${p}-reassign-group`}
                      aria-invalid={Boolean(errors[`${p}-reassign-group`])}
                    >
                      <SelectValue>{step.reassignGroup || t("slaEsc.pickGroup")}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {groups.map((g) => (
                        <SelectItem key={g} value={g}>
                          {g}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FieldError>{errors[`${p}-reassign-group`]}</FieldError>
                </Field>
              ) : step.reassignType === "ON_CALL" ? (
                <Field className="gap-1.5">
                  <FieldLabel htmlFor={`${p}-reassign-schedule`}>{t("slaEsc.targetSchedule")}</FieldLabel>
                  <Select
                    value={step.reassignScheduleId}
                    onValueChange={(next) => next && update(i, { reassignScheduleId: next })}
                  >
                    <SelectTrigger id={`${p}-reassign-schedule`}>
                      <SelectValue>
                        {step.reassignScheduleId === NONE
                          ? t("slaEsc.scheduleAuto")
                          : (onCallSchedules.find((s) => s.id === step.reassignScheduleId)?.name ?? step.reassignScheduleId)}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>{t("slaEsc.scheduleAuto")}</SelectItem>
                      {onCallSchedules.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              ) : null}
            </div>
            <FieldDescription className="m-0">
              {step.reassignType === "ON_CALL" ? t("slaEsc.onCallHint") : t("slaEsc.ownerHint")}
            </FieldDescription>

            {/* 动作：优先级 / 级别 / Telegram */}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field className="gap-1.5">
                <FieldLabel htmlFor={`${p}-priority`}>{t("slaEsc.raisePriority")}</FieldLabel>
                <Select
                  value={step.raisePriorityTo}
                  onValueChange={(next) => {
                    if (!next) return
                    update(i, { raisePriorityTo: next as StepForm["raisePriorityTo"] })
                    clearError(`${p}-trigger`)
                  }}
                >
                  <SelectTrigger id={`${p}-priority`}>
                    <SelectValue>
                      {step.raisePriorityTo === NONE
                        ? t("slaEsc.noChange")
                        : t(`priority.${step.raisePriorityTo}`, step.raisePriorityTo)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>{t("slaEsc.noChange")}</SelectItem>
                    {(["P1", "P2", "P3"] as const).map((v) => (
                      <SelectItem key={v} value={v}>
                        {t(`priority.${v}`, v)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field className="gap-1.5">
                <FieldLabel htmlFor={`${p}-level`}>{t("slaEsc.toLevel")}</FieldLabel>
                <Select
                  value={step.toLevel}
                  onValueChange={(next) => {
                    if (!next) return
                    update(i, { toLevel: next as StepForm["toLevel"] })
                    clearError(`${p}-trigger`)
                  }}
                >
                  <SelectTrigger id={`${p}-level`}>
                    <SelectValue>{step.toLevel === NONE ? t("slaEsc.noChange") : step.toLevel}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>{t("slaEsc.noChange")}</SelectItem>
                    <SelectItem value="L2">L2</SelectItem>
                    <SelectItem value="L3">L3</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
            </div>

            <Field orientation="horizontal" className="items-center gap-2">
              <Switch
                id={`${p}-telegram`}
                checked={step.telegram}
                onCheckedChange={(checked) => {
                  update(i, { telegram: checked === true })
                  clearError(`${p}-trigger`)
                }}
              />
              <FieldLabel htmlFor={`${p}-telegram`} className="font-normal">
                {t("slaEsc.telegram")}
              </FieldLabel>
            </Field>
          </div>
        )
      })}

      {steps.length < MAX_ESCALATION_STEPS ? (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          onClick={() => onChange([...steps, newStep()])}
        >
          <PlusIcon aria-hidden="true" />
          {t("slaEsc.add")}
        </Button>
      ) : null}
    </FieldSet>
  )
}

/** 多选下拉（chips）。items / value 都是字符串（组名或用户 ID），labelOf 负责显示名 */
function MultiPick({
  id,
  label,
  items,
  value,
  labelOf,
  emptyText,
  onChange,
}: {
  id: string
  label: string
  items: string[]
  value: string[]
  labelOf: (v: string) => string
  emptyText: string
  onChange: (next: string[]) => void
}) {
  const anchor = useComboboxAnchor()
  return (
    <Field className="gap-1.5">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Combobox
        multiple
        items={items}
        value={value}
        itemToStringLabel={labelOf}
        onValueChange={(next: string[]) => onChange(next)}
      >
        <ComboboxChips ref={anchor}>
          <ComboboxValue>
            {(values: string[]) => (
              <>
                {values.map((v) => (
                  <ComboboxChip key={v}>{labelOf(v)}</ComboboxChip>
                ))}
                <ComboboxChipsInput id={id} />
              </>
            )}
          </ComboboxValue>
        </ComboboxChips>
        <ComboboxContent anchor={anchor}>
          <ComboboxEmpty>{emptyText}</ComboboxEmpty>
          <ComboboxList>
            {(item: string) => (
              <ComboboxItem key={item} value={item}>
                {labelOf(item)}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </Field>
  )
}
