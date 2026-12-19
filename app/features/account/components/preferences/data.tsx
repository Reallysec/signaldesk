// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `profile-5`.
 * Source: https://reui.io/r/base-nova/profile-5.json (components/data.tsx)
 * Preview: https://reui.io/preview/base/profile-5
 *
 * The matrix shape is the block's; the rows are the events the server really
 * sends. The block's digest cards are gone: nothing on the server sends a digest.
 *
 * WHY THIS IS NOT THE /settings PAGE. `@reui/settings-3` there is the
 * WORKSPACE — desk name, portal URL, allowed domains, brand colour, date
 * format. This is one person's own delivery routing, which nothing else in the
 * product carries. The two never name the same setting.
 */

import type { ReactNode } from "react"
import type { TFn } from "../data"
import { BellIcon, MailIcon } from "lucide-react"

// ── Types ──

export type NotificationChannelId = "email" | "inApp"

export interface NotificationChannel {
  id: NotificationChannelId
  label: string
  icon: ReactNode
}

export interface NotificationPreference {
  id: string
  title: string
  description: string
  /** 这个事件实际会发的渠道 */
  channels: NotificationChannelId[]
}

// ── Data ──

// 模块级常量拿不到 t，文案表改成接收 t 的函数，渲染处调用

export const getNotificationChannels = (t: TFn): NotificationChannel[] => [
  {
    id: "email",
    label: t("account.prefs.channelEmail"),
    icon: <MailIcon aria-hidden="true" />,
  },
  {
    id: "inApp",
    label: t("account.prefs.channelInApp"),
    icon: <BellIcon aria-hidden="true" />,
  },
]

// 行 id 是存进 preferences 的键，也是 server/services/notification-prefs.ts 的 ROW_OF：
// 两边一起改。没存过的格子都按开启算，后端也只认明确的 false。
export const getCollaborationNotifications = (
  t: TFn
): NotificationPreference[] => [
  {
    id: "ticket-created",
    title: t("account.prefs.eventCreated"),
    description: t("account.prefs.eventCreatedDesc"),
    channels: ["email", "inApp"],
  },
  {
    id: "ticket-assigned",
    title: t("account.prefs.eventAssigned"),
    description: t("account.prefs.eventAssignedDesc"),
    channels: ["email", "inApp"],
  },
  {
    id: "customer-replied",
    title: t("account.prefs.eventReplied"),
    description: t("account.prefs.eventRepliedDesc"),
    channels: ["email", "inApp"],
  },
  {
    id: "ticket-resolved",
    title: t("account.prefs.eventResolved"),
    description: t("account.prefs.eventResolvedDesc"),
    channels: ["email", "inApp"],
  },
  {
    id: "escalation-handed",
    title: t("account.prefs.eventEscalation"),
    description: t("account.prefs.eventEscalationDesc"),
    channels: ["email", "inApp"],
  },
  {
    id: "sla-warning",
    title: t("account.prefs.eventSla"),
    description: t("account.prefs.eventSlaDesc"),
    channels: ["email", "inApp"],
  },
  {
    id: "mentioned",
    title: t("account.prefs.eventMentioned"),
    description: t("account.prefs.eventMentionedDesc"),
    // 提及只发站内，没有邮件
    channels: ["inApp"],
  },
]
