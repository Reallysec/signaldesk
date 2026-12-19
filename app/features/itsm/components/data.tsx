// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 看板分栏与徽章配色。分栏 = 后端状态枚举，title 渲染时过 t()，这里只放 key。
 *
 * dotClassName 沿用 kanban-board-8 的语汇（bg-info / bg-success / bg-destructive /
 * bg-chart-2 / bg-muted-foreground），只是重新配给问题五个状态、变更九个状态。
 * 徽章：状态 `*-outline`，优先级 / 风险 `*-light`。
 */
import type { BadgeProps } from "@/components/reui/badge"
import { toKey } from "@/lib/utils"

import {
  CHANGE_STATUSES,
  PROBLEM_STATUSES,
  type ChangeRisk,
  type ChangeStatus,
  type ItsmKind,
  type ProblemStatus,
} from "../api"

export interface ItsmColumn {
  id: string
  /** itsm.pStatusXxx / itsm.cStatusXxx */
  titleKey: string
  dotClassName: string
}

export { toKey }

export function statusKey(kind: ItsmKind, status: string): string {
  return `itsm.${kind === "problems" ? "pStatus" : "cStatus"}${toKey(status)}`
}

const PROBLEM_DOT: Record<ProblemStatus, string> = {
  NEW: "bg-info",
  INVESTIGATING: "bg-warning",
  // 已知错误单独一色：它既不是「还在查」也不是「已解决」，混色会让人以为已经好了
  KNOWN_ERROR: "bg-chart-2",
  RESOLVED: "bg-success",
  CLOSED: "bg-muted-foreground/45",
}

const CHANGE_DOT: Record<ChangeStatus, string> = {
  DRAFT: "bg-muted-foreground/45",
  PENDING_APPROVAL: "bg-warning",
  APPROVED: "bg-info",
  SCHEDULED: "bg-chart-2",
  IN_PROGRESS: "bg-primary",
  COMPLETED: "bg-success",
  FAILED: "bg-destructive",
  ROLLED_BACK: "bg-destructive/70",
  CANCELLED: "bg-muted-foreground/45",
}

export const PROBLEM_COLUMNS: ItsmColumn[] = PROBLEM_STATUSES.map((id) => ({
  id,
  titleKey: statusKey("problems", id),
  dotClassName: PROBLEM_DOT[id],
}))

export const CHANGE_COLUMNS: ItsmColumn[] = CHANGE_STATUSES.map((id) => ({
  id,
  titleKey: statusKey("changes", id),
  dotClassName: CHANGE_DOT[id],
}))

export function columnsFor(kind: ItsmKind): ItsmColumn[] {
  return kind === "problems" ? PROBLEM_COLUMNS : CHANGE_COLUMNS
}

export const PROBLEM_STATUS_BADGE: Record<ProblemStatus, BadgeProps["variant"]> = {
  NEW: "info-outline",
  INVESTIGATING: "warning-outline",
  KNOWN_ERROR: "focus-outline",
  RESOLVED: "success-outline",
  CLOSED: "outline",
}

export const CHANGE_STATUS_BADGE: Record<ChangeStatus, BadgeProps["variant"]> = {
  DRAFT: "outline",
  PENDING_APPROVAL: "warning-outline",
  APPROVED: "info-outline",
  SCHEDULED: "focus-outline",
  IN_PROGRESS: "primary-outline",
  COMPLETED: "success-outline",
  FAILED: "destructive-outline",
  ROLLED_BACK: "destructive-outline",
  CANCELLED: "outline",
}

export function statusBadgeVariant(kind: ItsmKind, status: string): BadgeProps["variant"] {
  return (
    (kind === "problems"
      ? PROBLEM_STATUS_BADGE[status as ProblemStatus]
      : CHANGE_STATUS_BADGE[status as ChangeStatus]) ?? "outline"
  )
}

/** 同 kanban-board-8 的 RISK_BADGE_VARIANT，三档对应 High / Medium / Low */
export const RISK_BADGE: Record<ChangeRisk, BadgeProps["variant"]> = {
  HIGH: "destructive-light",
  MEDIUM: "warning-light",
  LOW: "secondary",
}
