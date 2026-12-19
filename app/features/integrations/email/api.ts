// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 邮件服务页数据层：GET/POST /api/configs/channels、PATCH/DELETE /:id、POST /:id/test。
 *
 * channels 表存全部通知渠道（TEAMS / FEISHU / DINGTALK / WECOM / SLACK / EMAIL /
 * WEBHOOK），这页只显示 EMAIL；过滤在页面里做，loader 与 useQuery 的数据保持
 * 一致。config.password 后端打过码（abcd****wxyz），原样回传 = 不改。
 * 测试邮件发给当前登录用户，接口不收收件人参数。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { fetchList, mutate, type ListResult } from "../mutate"

export interface SmtpConfig {
  host?: string
  port?: number
  secure?: boolean
  username?: string
  password?: string
  fromAddress?: string
  fromName?: string
}

/** GET /api/configs/channels 的一行 */
export interface NotificationChannel {
  id: string
  name: string
  type: string
  description: string | null
  enabled: boolean
  events: string[]
  config: SmtpConfig
  lastTestedAt: string | null
  lastTestResult: boolean | null
  lastTestError: string | null
  createdAt: string
  updatedAt: string
}

export type ChannelsResult = ListResult<NotificationChannel>

/** POST body 跟 server/routes/configs.ts 的 channelCreateSchema */
export interface ChannelInput {
  name: string
  type: "EMAIL"
  description?: string
  events: string[]
  config: SmtpConfig
}

export type ChannelPatch = Partial<ChannelInput> & { enabled?: boolean }

export interface ChannelTestResponse {
  message: string
  messageId?: string
}

export const channelKeys = {
  list: ["configs", "channels"] as const,
}

export function fetchChannels(): Promise<ChannelsResult> {
  return fetchList<NotificationChannel>("/api/configs/channels")
}

export function useChannels(initialData?: ChannelsResult) {
  return useQuery({ queryKey: channelKeys.list, queryFn: fetchChannels, initialData })
}

function useInvalidate() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: channelKeys.list })
}

export function useSaveChannel() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & ChannelPatch) =>
      id
        ? mutate<NotificationChannel>(`/api/configs/channels/${id}`, "PATCH", input)
        : mutate<NotificationChannel>("/api/configs/channels", "POST", input),
    onSettled: invalidate,
  })
}

export function useDeleteChannel() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (id: string) => mutate<null>(`/api/configs/channels/${id}`, "DELETE"),
    onSettled: invalidate,
  })
}

/** 失败 400 由 mutate 抛成 Error；成功失败都写了 lastTestedAt / lastTestResult */
export function useTestChannel() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (id: string) =>
      mutate<ChannelTestResponse>(`/api/configs/channels/${id}/test`, "POST"),
    onSettled: invalidate,
  })
}
