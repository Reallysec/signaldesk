// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * API Key 子页的静态表：状态徽章、接入示例片段。
 *
 * 接入示例对应 ReUI form-8 的 API_STACK_OPTIONS（按框架切 .env 片段），这里换成
 * 按端点切 curl 片段：端点与鉴权头读自 server/routes/open.ts（Authorization:
 * Bearer）与 server/routes/alerts.ts 的 webhookRoutes。
 *
 * 片段里的 {host} 与 {title} 由 quick-copy-panel 渲染时替换：主机取当前站点（挂载后，
 * 避开 SSR 水合），标题走字典，英文界面里不再出现中文示例。
 */
import type { BadgeProps } from "@/components/reui/badge"

import type { ApiKeyStatus } from "./api"

export const API_KEY_PLACEHOLDER = "<your-api-key>"
export const HOST_TOKEN = "{host}"
export const TITLE_TOKEN = "{title}"
const HOST = HOST_TOKEN

export type ExampleValue = "create-ticket" | "get-ticket" | "list-tickets" | "ingest-alert"

export interface ApiExample {
  value: ExampleValue
  labelKey: string
  labelFallback: string
  /** 该端点要求的作用域，显示在下拉项副行 */
  scope: string
  snippet: string[]
}

export const API_EXAMPLES: ApiExample[] = [
  {
    value: "create-ticket",
    labelKey: "apiKey.exampleCreateTicket",
    labelFallback: "创建工单",
    scope: "tickets:write",
    snippet: [
      `curl -X POST ${HOST}/api/open/tickets \\`,
      `  -H "Authorization: Bearer ${API_KEY_PLACEHOLDER}" \\`,
      `  -H "Content-Type: application/json" \\`,
      `  -d '{"title":"${TITLE_TOKEN}","description":"...","priority":"P1"}'`,
    ],
  },
  {
    value: "get-ticket",
    labelKey: "apiKey.exampleGetTicket",
    labelFallback: "查询工单",
    scope: "tickets:read",
    snippet: [
      `curl ${HOST}/api/open/tickets/<ticket-id> \\`,
      `  -H "Authorization: Bearer ${API_KEY_PLACEHOLDER}"`,
    ],
  },
  {
    value: "list-tickets",
    labelKey: "apiKey.exampleListTickets",
    labelFallback: "增量拉取工单",
    scope: "tickets:sync",
    snippet: [
      `# next page: cursor=<nextCursor>; next poll: updated_since = max(updatedAt) - 2 min`,
      `curl "${HOST}/api/open/tickets?updated_since=2026-10-29T00:00:00Z&limit=100&include=notes" \\`,
      `  -H "Authorization: Bearer ${API_KEY_PLACEHOLDER}"`,
    ],
  },
  {
    value: "ingest-alert",
    labelKey: "apiKey.exampleIngestAlert",
    labelFallback: "上报告警",
    scope: "alerts:ingest",
    snippet: [
      `# provider: splunk / elk / wazuh / other`,
      `curl -X POST ${HOST}/api/alerts/webhook/other \\`,
      `  -H "Authorization: Bearer ${API_KEY_PLACEHOLDER}" \\`,
      `  -H "Content-Type: application/json" \\`,
      `  -d '{"title":"Suspicious login","severity":"HIGH","description":"..."}'`,
    ],
  },
]

// template standard: status badges are `*-outline`
export const STATUS_BADGE_VARIANTS: Record<ApiKeyStatus, BadgeProps["variant"]> = {
  ACTIVE: "success-outline",
  EXPIRED: "warning-outline",
  REVOKED: "destructive-outline",
}

export const STATUS_LABEL_KEYS: Record<ApiKeyStatus, string> = {
  ACTIVE: "apiKey.status.ACTIVE",
  EXPIRED: "apiKey.status.EXPIRED",
  REVOKED: "apiKey.status.REVOKED",
}
