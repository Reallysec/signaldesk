// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * TELEGRAM 通知渠道的读取（配置形状与 why 见 config.ts）。
 */
import { prisma } from '../../../lib/prisma'
import { decryptSecret } from '../../../lib/secret-box'
import { logger } from '../../../lib/logger'
import { TG_TOKEN_RE, telegramConfigSchema, type TelegramChannelRole } from './config'

export interface TelegramChannel {
  id: string
  tenantId: string
  name: string
  chatId: string
  forumTopics: boolean
  /** 「指定话题」的 message_thread_id；没设为 null（见 config.ts） */
  topicThreadId: number | null
  /** 渠道角色（见 config.ts）；存量渠道没有这个键，按 interactive */
  role: TelegramChannelRole
  token: string
}

/** 把库里一行转成可用的渠道；配置残缺或 token 解不开（JWT_SECRET 轮换过）返回 null */
export function toTelegramChannel(row: {
  id: string
  tenantId: string
  name: string
  config: unknown
}): TelegramChannel | null {
  const parsed = telegramConfigSchema.safeParse(row.config ?? {})
  if (!parsed.success) {
    // 只记出错字段的路径：config 里有 secret（Bot Token 密文），原文与 zod 的 issue 全文都不进日志
    logger.warn(
      { channelId: row.id, fields: [...new Set(parsed.error.issues.map((i) => i.path.join('.') || '(root)'))] },
      '[Telegram] 渠道配置无效，已跳过'
    )
    return null
  }
  let token: string
  try {
    token = decryptSecret(parsed.data.secret)
  } catch {
    logger.warn({ channelId: row.id }, '[Telegram] Bot Token 无法解密（JWT_SECRET 可能轮换过），需重新填写')
    return null
  }
  if (!TG_TOKEN_RE.test(token)) return null
  return {
    id: row.id,
    tenantId: row.tenantId,
    name: row.name,
    chatId: parsed.data.chatId,
    forumTopics: parsed.data.forumTopics,
    topicThreadId: parsed.data.topicThreadId ?? null,
    role: parsed.data.role,
    token,
  }
}

const CHANNEL_SELECT = { id: true, tenantId: true, name: true, config: true } as const

/** 该租户启用的 TELEGRAM 渠道，按创建时间先后 */
export async function listTenantTelegramChannels(tenantId: string): Promise<TelegramChannel[]> {
  const rows = await prisma.notificationChannel.findMany({
    where: { tenantId, type: 'TELEGRAM', enabled: true },
    orderBy: { createdAt: 'asc' },
    select: CHANNEL_SELECT,
  })
  return rows.map(toTelegramChannel).filter((c): c is TelegramChannel => !!c)
}

export async function getTenantTelegramChannel(tenantId: string, channelId: string): Promise<TelegramChannel | null> {
  const row = await prisma.notificationChannel.findFirst({
    where: { id: channelId, tenantId, type: 'TELEGRAM', enabled: true },
    select: CHANNEL_SELECT,
  })
  return row ? toTelegramChannel(row) : null
}

/**
 * 全部租户启用的 TELEGRAM 渠道 —— 只给长轮询管理器用。
 * why 这里不带 tenantId：轮询是进程级的后台任务，一个 bot token 可能服务多个租户；
 * 入站消息再按 chat_id 反查到具体渠道与租户，之后的所有查询都带回 tenantId。
 */
export async function listAllTelegramChannels(): Promise<TelegramChannel[]> {
  const rows = await prisma.notificationChannel.findMany({
    where: { type: 'TELEGRAM', enabled: true },
    orderBy: { createdAt: 'asc' },
    select: CHANNEL_SELECT,
  })
  return rows.map(toTelegramChannel).filter((c): c is TelegramChannel => !!c)
}
