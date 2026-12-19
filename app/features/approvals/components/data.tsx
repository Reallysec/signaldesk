// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Ported from app/features/exceptions/components/data.tsx (ReUI dashboard-1).
// Edits:
//   1. The seed rows are gone: rows come from GET /api/approvals (../api.ts).
//   2. The badge maps are keyed by the backend's ApprovalType / ApprovalStatus /
//      StepStatus enums instead of the block's SLA states; status badges stay
//      `*-outline` per the template standard.
//   3. Label keys map every enum to the approval.* dictionary the old page used.
import { type BadgeProps } from "@/components/reui/badge"

import type { ApprovalStatus, ApprovalType, StepStatus } from "../api"

export const APPROVAL_TYPES: ApprovalType[] = [
  "TICKET_CLOSE",
  "PERMISSION_REQUEST",
  "CHANGE_AUTHORIZATION",
]

export const STATUS_ORDER: ApprovalStatus[] = [
  "PENDING",
  "APPROVED",
  "REJECTED",
  "CANCELLED",
]

/** 可作为审批人的角色，与旧页 approval-create-dialog 的 ROLES 一致 */
export const APPROVER_ROLES = ["L2_ANALYST", "L3_EXPERT", "SOC_MANAGER", "OPS_ADMIN"] as const

/** 不同审批类型对应的资源类型：写死映射，免得让人手填一个会打错的字符串 */
export const RESOURCE_TYPE: Record<ApprovalType, string> = {
  TICKET_CLOSE: "Ticket",
  PERMISSION_REQUEST: "User",
  CHANGE_AUTHORIZATION: "Ticket",
}

export const TYPE_LABEL_KEY: Record<ApprovalType, string> = {
  TICKET_CLOSE: "approval.typeTicketClose",
  PERMISSION_REQUEST: "approval.typePermissionRequest",
  CHANGE_AUTHORIZATION: "approval.typeChangeAuthorization",
}

export const STATUS_LABEL_KEY: Record<ApprovalStatus, string> = {
  PENDING: "approval.statusPending",
  APPROVED: "approval.statusApproved",
  REJECTED: "approval.statusRejected",
  CANCELLED: "approval.statusCancelled",
}

export const STEP_LABEL_KEY: Record<StepStatus, string> = {
  PENDING: "approval.stepPending",
  APPROVED: "approval.stepApproved",
  REJECTED: "approval.stepRejected",
  SKIPPED: "approval.stepSkipped",
}

export const STATUS_BADGE_VARIANT: Record<ApprovalStatus, BadgeProps["variant"]> = {
  PENDING: "warning-outline",
  APPROVED: "success-outline",
  REJECTED: "destructive-outline",
  CANCELLED: "secondary",
}

/** 状态徽章里的前导圆点，跟 STATUS_BADGE_VARIANT 用同一个基色 token */
export const STATUS_DOT_CLASS: Record<ApprovalStatus, string> = {
  PENDING: "bg-warning",
  APPROVED: "bg-success",
  REJECTED: "bg-destructive",
  CANCELLED: "bg-muted-foreground/60",
}

export const STEP_BADGE_VARIANT: Record<StepStatus, BadgeProps["variant"]> = {
  PENDING: "warning-outline",
  APPROVED: "success-outline",
  REJECTED: "destructive-outline",
  SKIPPED: "secondary",
}
