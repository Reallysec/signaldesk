// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/** 枚举到字典键的映射，网格徽章、条件摘要与抽屉下拉共用 */
import type { AssignmentStrategy, ConditionField, ConditionOperator } from "./api"

export const STRATEGY_LABEL_KEY: Record<AssignmentStrategy, string> = {
  LEAST_LOADED: "assignment.strategyLeastLoaded",
  SKILL_MATCH: "assignment.strategySkillMatch",
  ROUND_ROBIN: "assignment.strategyRoundRobin",
  CUSTOMER_OWNER: "assignment.strategyCustomerOwner",
  MANUAL: "assignment.strategyManual",
}

/** 策略是「级别」一类的分类徽章，按约定用 *-light */
export const STRATEGY_BADGE: Record<
  AssignmentStrategy,
  "success-light" | "primary-light" | "info-light" | "warning-light" | "invert-light"
> = {
  LEAST_LOADED: "success-light",
  SKILL_MATCH: "primary-light",
  ROUND_ROBIN: "info-light",
  CUSTOMER_OWNER: "warning-light",
  MANUAL: "invert-light",
}

export const FIELD_LABEL_KEY: Record<ConditionField, string> = {
  priority: "assignment.fieldPriority",
  category: "assignment.fieldCategory",
  source: "assignment.fieldSource",
  tags: "assignment.fieldTags",
}

export const OPERATOR_LABEL_KEY: Record<ConditionOperator, string> = {
  eq: "assignment.operatorEq",
  neq: "assignment.operatorNeq",
  in: "assignment.operatorIn",
  contains: "assignment.operatorContains",
}
