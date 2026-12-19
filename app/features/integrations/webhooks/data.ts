// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Webhook 页的常量与派生：事件类型表来自旧页 webhook-tab.tsx 的 EVENT_TYPE_VALUES，
 * 状态映射把后端的 ACTIVE / INACTIVE 加最近一次投递结果折成 block 的三态。
 */

import type { EndpointStatus } from "../components/endpoint-data"
import type { WebhookConfig } from "./api"

export const WEBHOOK_EVENT_TYPES = [
  "ALERT_RECEIVED",
  "TICKET_CREATED",
  "TICKET_STATUS_CHANGED",
  "SLA_BREACHED",
] as const

/** 接入端点路径，同旧页；{provider} 由用户按平台替换（splunk / elk / wazuh / other） */
export const WEBHOOK_ENDPOINT_PATH = "/api/alerts/webhook/{provider}"

/** failing = 启用中且最近一次请求失败（有 lastError 且失败晚于成功） */
export function statusOf(item: WebhookConfig): EndpointStatus {
  if (item.status !== "ACTIVE") return "disabled"
  const failedAfterSuccess =
    item.lastFailureAt !== null &&
    (item.lastSuccessAt === null || item.lastFailureAt > item.lastSuccessAt)
  return item.lastError && failedAfterSuccess ? "failing" : "active"
}
