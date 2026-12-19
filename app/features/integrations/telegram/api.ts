// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Telegram 渠道页数据层。读写的是同一张 channels 表（GET/POST /api/configs/channels、
 * PATCH/DELETE /:id、POST /:id/test），列表、删除、测试直接复用 email/api.ts 的 hooks，
 * 查询键也共用 —— 两页看到的是同一份数据。
 *
 * config 形状跟 server/services/soc/telegram/config.ts：{ chatId, forumTopics, topicThreadId?, role?, secret }，
 * secret 是 Bot Token，后端加密存储、出站打码（1234****abcd），原样回传 = 不改。
 * webhookUrl 由后端按 chatId 生成，前端不传。
 */
import { useMutation, useQueryClient } from "@tanstack/react-query"

import { mutate } from "../mutate"
import { channelKeys, type NotificationChannel } from "../email/api"

export type TelegramChannelRole = "notify" | "interactive"

export const TELEGRAM_CHANNEL_ROLES: readonly TelegramChannelRole[] = ["interactive", "notify"]

export interface TelegramConfig {
  chatId?: string
  forumTopics?: boolean
  /** 指定话题的 message_thread_id；与 forumTopics=true 互斥，不用时不传 */
  topicThreadId?: number
  /** 渠道角色：notify 仅通知（告警群）、interactive 交互（值班群）；不传 = interactive */
  role?: TelegramChannelRole
  /** Bot Token（掩码） */
  secret?: string
}

export interface TelegramChannelInput {
  name: string
  type: "TELEGRAM"
  description?: string
  events: string[]
  config: TelegramConfig
}

export type TelegramChannelPatch = Partial<TelegramChannelInput> & { enabled?: boolean }

export function telegramConfigOf(item: NotificationChannel): TelegramConfig {
  return (item.config ?? {}) as TelegramConfig
}

export function useSaveTelegramChannel() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & TelegramChannelPatch) =>
      id
        ? mutate<NotificationChannel>(`/api/configs/channels/${id}`, "PATCH", input)
        : mutate<NotificationChannel>("/api/configs/channels", "POST", input),
    onSettled: () => queryClient.invalidateQueries({ queryKey: channelKeys.list }),
  })
}
