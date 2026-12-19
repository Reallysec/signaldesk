// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 升级级别的表单模型（与 escalation-steps-editor.tsx 分开放，那边只导出组件）。
 *
 * 表单里数字存字符串（同 sla-rules-panel 的时限输入框），提交时 formToSteps 再转数字。
 * 校验口径与后端 validateEscalationSteps 相同：按时长触发要分钟数、按百分比要节点 + 百分比、
 * 改派到组要选组、每级至少一个动作。前端先拦，后端兜底。
 */

import type {
  EscalationNotifyRole,
  EscalationSlaNode,
  EscalationStep,
  EscalationTargetType,
  EscalationTrigger,
} from "./api"

type Translate = (key: string, ...args: string[]) => string

export const NONE = "none"

export interface StepForm {
  id: string
  name: string
  trigger: EscalationTrigger
  afterMinutes: string
  slaNode: EscalationSlaNode
  percent: string
  notifyUserIds: string[]
  notifyGroups: string[]
  notifyRoles: EscalationNotifyRole[]
  reassignType: EscalationTargetType | typeof NONE
  reassignGroup: string
  /** ON_CALL 指定的值班表；NONE = 按工单负责组自动选 */
  reassignScheduleId: string
  raisePriorityTo: "P1" | "P2" | "P3" | typeof NONE
  toLevel: "L2" | "L3" | typeof NONE
  telegram: boolean
}

/** 级别 ID 是后端幂等键的一部分：只在新建时生成一次，之后改名、调顺序都不变 */
function newStepId(): string {
  return `lvl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

export function newStep(): StepForm {
  return {
    id: newStepId(),
    name: "",
    trigger: "UNASSIGNED",
    afterMinutes: "15",
    slaNode: "resolve",
    percent: "75",
    notifyUserIds: [],
    notifyGroups: [],
    notifyRoles: ["SOC_MANAGER"],
    reassignType: NONE,
    reassignGroup: "",
    reassignScheduleId: NONE,
    raisePriorityTo: NONE,
    toLevel: NONE,
    telegram: false,
  }
}

export function stepsToForm(steps: EscalationStep[]): StepForm[] {
  return steps.map((s) => ({
    id: s.id,
    name: s.name ?? "",
    trigger: s.trigger,
    afterMinutes: s.afterMinutes ? String(s.afterMinutes) : "",
    slaNode: s.slaNode ?? "resolve",
    percent: s.percent ? String(s.percent) : "",
    notifyUserIds: s.notifyUserIds ?? [],
    notifyGroups: s.notifyGroups ?? [],
    notifyRoles: s.notifyRoles ?? [],
    reassignType: s.reassign?.type ?? NONE,
    reassignGroup: s.reassign?.group ?? "",
    reassignScheduleId: s.reassign?.scheduleId ?? NONE,
    raisePriorityTo: s.raisePriorityTo ?? NONE,
    toLevel: s.toLevel ?? NONE,
    telegram: Boolean(s.telegram),
  }))
}

export const needsGroup = (type: StepForm["reassignType"]) => type === "GROUP" || type === "GROUP_MANAGER"

export function formToSteps(forms: StepForm[]): EscalationStep[] {
  return forms.map((f) => {
    const isPercent = f.trigger === "SLA_PERCENT"
    return {
      id: f.id,
      ...(f.name.trim() ? { name: f.name.trim() } : {}),
      trigger: f.trigger,
      ...(isPercent
        ? { slaNode: f.slaNode, percent: Number(f.percent) }
        : { afterMinutes: Number(f.afterMinutes) }),
      notifyUserIds: f.notifyUserIds,
      notifyGroups: f.notifyGroups,
      notifyRoles: f.notifyRoles,
      reassign:
        f.reassignType === NONE
          ? null
          : {
              type: f.reassignType,
              ...(needsGroup(f.reassignType) ? { group: f.reassignGroup } : {}),
              ...(f.reassignType === "ON_CALL" && f.reassignScheduleId !== NONE ? { scheduleId: f.reassignScheduleId } : {}),
            },
      raisePriorityTo: f.raisePriorityTo === NONE ? null : f.raisePriorityTo,
      toLevel: f.toLevel === NONE ? null : f.toLevel,
      telegram: f.telegram,
    }
  })
}

const isPositiveInt = (v: string) => /^\d+$/.test(v) && Number(v) >= 1

/**
 * 每级的校验规则，键是控件 id。面板把它并进自己的 rules 一起 validate，
 * 这样第一处错误能被滚动到并聚焦（useFormErrors 的约定）。
 */
export function escalationRules(forms: StepForm[], t: Translate): Record<string, () => string | undefined> {
  const rules: Record<string, () => string | undefined> = {}
  forms.forEach((f, i) => {
    if (f.trigger === "SLA_PERCENT") {
      rules[`esc-${i}-percent`] = () =>
        isPositiveInt(f.percent) && Number(f.percent) <= 500 ? undefined : t("slaEsc.percentInvalid")
    } else {
      rules[`esc-${i}-minutes`] = () => (isPositiveInt(f.afterMinutes) ? undefined : t("validation.required"))
    }
    if (needsGroup(f.reassignType)) {
      rules[`esc-${i}-reassign-group`] = () => (f.reassignGroup ? undefined : t("slaEsc.groupRequired"))
    }
    rules[`esc-${i}-trigger`] = () => {
      const hasAction =
        f.notifyUserIds.length > 0 ||
        f.notifyGroups.length > 0 ||
        f.notifyRoles.length > 0 ||
        f.reassignType !== NONE ||
        f.raisePriorityTo !== NONE ||
        f.toLevel !== NONE ||
        f.telegram
      return hasAction ? undefined : t("slaEsc.actionRequired")
    }
  })
  return rules
}
