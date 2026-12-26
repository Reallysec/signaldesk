// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { z } from 'zod'
import { partialWithoutDefaults } from '../lib/zod-update'
import { HTTPException } from 'hono/http-exception'
import { serverTimezone } from '../lib/locale'
import { prisma } from '../lib/prisma'
import { logger } from '../lib/logger'
import { auth, type AuthUser, requireRoles } from '../middleware/auth'
import { hashWebhookSecret } from '../middleware/api-key'
import { writeAuditLog } from '../services/audit'
import {
  verifySmtpConnection,
  sendEmail,
  loadEmailBrand,
  withEmailBrand,
  renderSmtpTest,
  type SmtpConfig,
} from '../services/email'
import { dispatchWebhook, isWebhookChannelType } from '../services/webhook-notify'
import { assertFeature } from '../middleware/feature'
import { assertMailHost, assertOutboundUrl, outboundPost } from '../lib/outbound-url'
import { decryptSecret, encryptSecret, isEncrypted } from '../lib/secret-box'
import { TG_TOKEN_RE, TOPIC_ISSUE, telegramConfigSchema, telegramWebhookUrl } from '../services/soc/telegram/config'
import { resolveAiEndpoint } from '../services/ai'
import { FEATURES } from '../services/license'
import { isPremiumStrategy, skillNames } from '../services/assignment-basic'
import { validateSlaBusinessHours, type BusinessHours } from '../services/sla'
import {
  escalationStepsSchema,
  legacyEscalationEntries,
  stampActivation,
  toEscalationsJson,
  validateEscalationSteps,
  type EscalationStep,
} from '../services/escalation-policy'
import type { AppEnv } from '../types'
import crypto from 'crypto'

export const configRoutes = new Hono<AppEnv>()

configRoutes.use('*', auth())
// 全部配置(webhook/渠道/SLA/分派/AI)含 secret、apiKey 等敏感字段,
// 仅管理员可读写;普通分析师无需接触配置面板。
configRoutes.use('*', requireRoles('SOC_MANAGER', 'OPS_ADMIN'))

// ================================================================
// 凭据脱敏
// ================================================================

/**
 * 出站响应里的凭据掩码。
 *
 * why:AI 的 apiKey、SMTP 密码这些是「写进去就不该再读出来」的凭据。此前
 * findMany 的结果整行返回,明文进浏览器 —— 管理员会话一旦被窃取(或前端存在
 * 任意 XSS),等于直接泄露全部第三方凭据。掩码后只剩首尾几位供人辨认是哪把 key。
 *
 * 例外:WebhookConfig.secret 不掩码。它的用途就是让管理员复制到 SIEM 侧配置,
 * 掩掉等于功能失效。它的防线是 requireRoles + 可随时 regenerate。
 */
const MASK_SENTINEL_RE = /^.{0,4}\*{4}/

export function maskSecret(value: unknown): string {
  if (typeof value !== 'string' || !value) return ''
  return value.length >= 12 ? `${value.slice(0, 4)}****${value.slice(-4)}` : '****'
}

/**
 * 库里存的是 secret-box 密文，掩码要对明文做，首尾几位才有辨认意义。
 * JWT_SECRET 轮换后解不开的旧密文只给 `****`，不让接口 500。
 */
function maskStoredSecret(value: unknown): string {
  if (typeof value !== 'string' || !value) return ''
  try {
    return maskSecret(decryptSecret(value))
  } catch {
    return '****'
  }
}

/** 入库前加密 NotificationChannel.config 里的 SMTP 口令；掩码合并后调用，已是密文的原样返回 */
function encryptConfigJson(config: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!config || typeof config.password !== 'string' || !config.password) return config
  return { ...config, password: encryptSecret(config.password) }
}

/** 客户端把掩码原样回传 = 用户没改这个字段，应保留库里的原值 */
function isMasked(value: unknown): boolean {
  return typeof value === 'string' && MASK_SENTINEL_RE.test(value)
}

/** NotificationChannel.config 里按键名判定的敏感字段 */
const SENSITIVE_CONFIG_KEYS = ['password', 'pass', 'secret', 'token', 'apiKey', 'accessKey']

function maskConfigJson(config: unknown): unknown {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return config
  const out: Record<string, unknown> = { ...(config as Record<string, unknown>) }
  for (const key of Object.keys(out)) {
    if (SENSITIVE_CONFIG_KEYS.includes(key)) out[key] = maskStoredSecret(out[key])
  }
  return out
}

function maskChannel<T extends { config: unknown }>(item: T): T {
  return { ...item, config: maskConfigJson(item.config) }
}

function maskAiConfig<T extends { auth: unknown }>(item: T): T {
  const auth = (item.auth ?? {}) as Record<string, unknown>
  return { ...item, auth: { ...auth, apiKey: maskStoredSecret(auth.apiKey) } }
}

/** 合并掩码回传:客户端送回掩码的字段一律保留库里原值 */
function mergePreservingMasked(
  incoming: Record<string, unknown> | undefined,
  existing: Record<string, unknown>,
  keys: string[]
): Record<string, unknown> | undefined {
  if (!incoming) return undefined
  const out = { ...incoming }
  for (const key of keys) {
    if (isMasked(out[key])) out[key] = existing[key]
  }
  return out
}

// ================================================================
// Webhook 配置
// ================================================================

const webhookCreateSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  eventTypes: z.array(z.string()).min(1),
  verifySignature: z.boolean().default(false),
  signatureAlgorithm: z.string().default('HMAC_SHA256'),
  signatureHeader: z.string().default('X-Webhook-Signature'),
  payloadMapping: z.record(z.string(), z.unknown()).optional(),
  defaultValues: z.record(z.string(), z.unknown()).optional(),
})

const webhookUpdateSchema = partialWithoutDefaults(webhookCreateSchema).extend({
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
})

/** GET /api/configs/webhooks - 列表 */
configRoutes.get('/webhooks', async (c) => {
  const tenantId = c.get('tenantId') as string

  const items = await prisma.webhookConfig.findMany({
    where: { tenantId, isDeleted: false },
    orderBy: { createdAt: 'desc' },
  })

  return c.json({ success: true, data: items })
})

/** POST /api/configs/webhooks - 创建 */
configRoutes.post('/webhooks', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = webhookCreateSchema.parse(await c.req.json())

  // 自动生成 secret
  const secret = crypto.randomBytes(32).toString('hex')

  const item = await prisma.webhookConfig.create({
    data: {
      tenantId,
      name: body.name,
      description: body.description,
      eventTypes: body.eventTypes,
      secret,
      secretHash: hashWebhookSecret(secret),
      verifySignature: body.verifySignature,
      signatureAlgorithm: body.signatureAlgorithm,
      signatureHeader: body.signatureHeader,
      payloadMapping: (body.payloadMapping || {}) as any,
      defaultValues: (body.defaultValues || {}) as any,
      status: 'ACTIVE',
      createdBy: user.userId,
    },
  })

  writeAuditLog({ tenantId, userId: user.userId, userName: user.name, type: 'CONFIG_CREATE', action: '创建 Webhook 配置', resourceType: 'WebhookConfig', resourceId: item.id, resourceName: item.name })

  return c.json({ success: true, data: item }, 201)
})

/** PATCH /api/configs/webhooks/:id - 更新 */
configRoutes.patch('/webhooks/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = webhookUpdateSchema.parse(await c.req.json())

  const existing = await prisma.webhookConfig.findFirst({
    where: { id, tenantId, isDeleted: false },
  })
  if (!existing) throw new HTTPException(404, { message: 'Webhook 配置不存在' })

  const item = await prisma.webhookConfig.update({
    where: { id },
    data: {
      ...body,
      payloadMapping: body.payloadMapping ? (body.payloadMapping as any) : undefined,
      defaultValues: body.defaultValues ? (body.defaultValues as any) : undefined,
      updatedBy: user.userId,
    },
  })

  return c.json({ success: true, data: item })
})

/** POST /api/configs/webhooks/:id/regenerate-secret - 重新生成密钥 */
configRoutes.post('/webhooks/:id/regenerate-secret', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const existing = await prisma.webhookConfig.findFirst({
    where: { id, tenantId, isDeleted: false },
  })
  if (!existing) throw new HTTPException(404, { message: 'Webhook 配置不存在' })

  const secret = crypto.randomBytes(32).toString('hex')
  const item = await prisma.webhookConfig.update({
    where: { id },
    data: { secret, secretHash: hashWebhookSecret(secret) },
  })

  return c.json({ success: true, data: item })
})

/** DELETE /api/configs/webhooks/:id - 软删除 */
configRoutes.delete('/webhooks/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const existing = await prisma.webhookConfig.findFirst({
    where: { id, tenantId, isDeleted: false },
  })
  if (!existing) throw new HTTPException(404, { message: 'Webhook 配置不存在' })

  await prisma.webhookConfig.update({
    where: { id },
    data: { isDeleted: true },
  })

  const user = c.get('user') as AuthUser
  writeAuditLog({ tenantId, userId: user.userId, userName: user.name, type: 'CONFIG_DELETE', action: '删除 Webhook 配置', severity: 'WARNING', resourceType: 'WebhookConfig', resourceId: id, resourceName: existing.name })

  return c.json({ success: true })
})

/** POST /api/configs/webhooks/:id/test - 测试 Webhook 连接 */
configRoutes.post('/webhooks/:id/test', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const config = await prisma.webhookConfig.findFirst({
    where: { id, tenantId, isDeleted: false },
  })
  if (!config) throw new HTTPException(404, { message: 'Webhook 配置不存在' })

  // 返回测试信息：端点 URL + Secret + 示例 curl 命令
  const baseUrl = process.env.API_DOMAIN || 'http://localhost:3000'
  const testPayload = {
    title: 'SignalDesk Webhook 测试告警',
    description: '这是一条测试告警，用于验证 Webhook 连接是否正常。',
    severity: 'LOW',
    fingerprint: `test-${Date.now()}`,
    alertTime: new Date().toISOString(),
    tags: ['test'],
  }

  // 实际发送测试请求到自身的 webhook 端点
  try {
    const res = await fetch(`${baseUrl}/api/alerts/webhook/other`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.secret}`,
      },
      body: JSON.stringify(testPayload),
      signal: AbortSignal.timeout(10_000),
    })

    if (res.ok) {
      const data = await res.json()
      await prisma.webhookConfig.update({
        where: { id },
        data: { lastTestedAt: new Date(), lastTestResult: true, lastTestError: null } as any,
      }).catch(() => {})
      return c.json({ success: true, data: { message: '测试成功，已创建测试告警和工单', ...data.data } })
    }

    const errText = await res.text().catch(() => '')
    await prisma.webhookConfig.update({
      where: { id },
      data: { lastTestedAt: new Date(), lastTestResult: false, lastTestError: errText.slice(0, 500) } as any,
    }).catch(() => {})
    return c.json({ success: false, message: `测试失败 (${res.status}): ${errText.slice(0, 200)}` }, 400)
  } catch (err: any) {
    return c.json({ success: false, message: `连接失败: ${err.message}` }, 400)
  }
})

// ================================================================
// 通知渠道（含 SMTP 邮件）
// ================================================================

const channelCreateSchema = z.object({
  name: z.string().min(1).max(100),
  // why 没有 SMS：短信要接网关，本仓一直没有实现。之前允许建 SMS 渠道，
  // 建完能订阅事件、界面上也显示已启用，但 triggerNotification 既不当它是邮件、
  // 也不当它是 webhook —— 悄无声息地什么都不发。值班以为配了告警短信，
  // 实际一条也收不到。接上网关再把它加回来。
  type: z.enum(['TEAMS', 'FEISHU', 'DINGTALK', 'WECOM', 'SLACK', 'EMAIL', 'WEBHOOK', 'TELEGRAM']),
  description: z.string().optional(),
  webhookUrl: z.string().optional(),
  events: z.array(z.string()).default([]),
  config: z.record(z.string(), z.unknown()).default({}),
})

const channelUpdateSchema = partialWithoutDefaults(channelCreateSchema).extend({
  enabled: z.boolean().optional(),
})

/**
 * TELEGRAM 渠道入库前的规整：校验 chatId / Bot Token，token 加密进 config.secret，
 * webhookUrl 由 chatId（与指定话题）生成（客户端传的一律不认）。形状与 why 见 services/soc/telegram/config.ts。
 * 入参是掩码合并之后的 config：没改 token 时 secret 已经是库里的密文。
 */
function normalizeTelegramChannel(config: Record<string, unknown>): { config: Record<string, unknown>; webhookUrl: string } {
  const parsed = telegramConfigSchema.safeParse(config)
  if (!parsed.success) {
    // 指定话题的错误单独报，别让管理员以为是 token / chatId 填错了。
    // 按 schema 打的分类标记区分（见 TOPIC_ISSUE），其余都是数值校验没过
    const topicIssue = parsed.error.issues.find((i) => i.path[0] === 'topicThreadId')
    if (topicIssue?.message === TOPIC_ISSUE.conflict) throw new HTTPException(400, { message: '「话题模式」与「指定话题」不能同时设置' })
    if (topicIssue?.message === TOPIC_ISSUE.general) throw new HTTPException(400, { message: 'General 话题无需填写，留空即可' })
    if (topicIssue) throw new HTTPException(400, { message: '指定话题 ID 必须是正整数' })
    throw new HTTPException(400, { message: 'Telegram 配置不完整：需要 Bot Token 与数字 Chat ID' })
  }
  const secret = parsed.data.secret.trim()
  if (!isEncrypted(secret) && !TG_TOKEN_RE.test(secret)) {
    throw new HTTPException(400, { message: 'Bot Token 格式不正确' })
  }
  const { chatId, forumTopics, topicThreadId, role } = parsed.data
  return {
    // 没设指定话题、角色是默认的 interactive 就不写这两个键：存量渠道的 config 形状保持原样
    config: {
      chatId,
      forumTopics,
      ...(topicThreadId !== undefined ? { topicThreadId } : {}),
      ...(role === 'notify' ? { role } : {}),
      secret: encryptSecret(secret),
    },
    webhookUrl: telegramWebhookUrl(chatId, topicThreadId),
  }
}

/** GET /api/configs/channels - 列表 */
configRoutes.get('/channels', async (c) => {
  const tenantId = c.get('tenantId') as string

  const items = await prisma.notificationChannel.findMany({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
  })

  return c.json({ success: true, data: items.map(maskChannel) })
})

/**
 * TELEGRAM 渠道新建 / 更新（含 enabled、role）/ 删除成功后，让本实例的入站轮询立即换用新配置，
 * 不等 60 秒的定时刷新（理由与多实例下的边界见 poller.ts refreshPollersNow）。
 * 动态 import 同 ticket-lifecycle 调 soc 的写法：不让配置路由一加载就拉起整条 Telegram 入站链路。
 * 失败只记日志，保存本身已经成功
 */
async function refreshTelegramPolling(): Promise<void> {
  await import('../services/soc/telegram/poller')
    .then((m) => m.refreshPollersNow())
    .catch((err) => logger.warn({ err: (err as Error).message }, '[Telegram] 渠道变更后刷新轮询失败'))
}

/** POST /api/configs/channels - 创建 */
configRoutes.post('/channels', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = channelCreateSchema.parse(await c.req.json())
  const telegram = body.type === 'TELEGRAM' ? normalizeTelegramChannel(body.config) : null
  if (body.webhookUrl && !telegram) await assertOutboundUrl(body.webhookUrl, 'webhookUrl')
  if (body.type === 'EMAIL' && typeof body.config.host === 'string') await assertMailHost(body.config.host, 'SMTP', 'config.host')

  const item = await prisma.notificationChannel.create({
    data: {
      tenantId,
      name: body.name,
      type: body.type,
      description: body.description,
      webhookUrl: telegram ? telegram.webhookUrl : body.webhookUrl,
      events: body.events,
      config: (telegram ? telegram.config : encryptConfigJson(body.config as Record<string, unknown> | undefined)) as any,
      enabled: true,
      createdById: user.userId,
      createdByName: user.name,
    },
  })

  writeAuditLog({ tenantId, userId: user.userId, userName: user.name, type: 'CONFIG_CREATE', action: `创建通知渠道 (${body.type})`, resourceType: 'NotificationChannel', resourceId: item.id, resourceName: item.name })
  if (telegram) await refreshTelegramPolling()

  return c.json({ success: true, data: maskChannel(item) }, 201)
})

/** PATCH /api/configs/channels/:id - 更新 */
configRoutes.patch('/channels/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')
  const body = channelUpdateSchema.parse(await c.req.json())

  const existing = await prisma.notificationChannel.findFirst({
    where: { id, tenantId },
  })
  if (!existing) throw new HTTPException(404, { message: '通知渠道不存在' })
  const isTelegram = (body.type ?? existing.type) === 'TELEGRAM'
  // TELEGRAM 的 webhookUrl 只由 chatId 生成，客户端传的丢掉（也就不必过出站地址校验）
  if (isTelegram) delete body.webhookUrl
  if (body.webhookUrl) await assertOutboundUrl(body.webhookUrl, 'webhookUrl')
  if (typeof body.config?.host === 'string') await assertMailHost(body.config.host, 'SMTP', 'config.host')

  // 客户端表单回传的是掩码值时保留库里原密码，否则一次「只改端口」的保存
  // 会把 SMTP 密码覆盖成 `abcd****wxyz`。
  const mergedConfig = mergePreservingMasked(
    body.config as Record<string, unknown> | undefined,
    (existing.config ?? {}) as Record<string, unknown>,
    SENSITIVE_CONFIG_KEYS
  )
  // 渠道角色只有显式传了才改：老客户端 / 脚本的 PATCH 不带 role 时沿用库里的，不让仅通知渠道被静默改回交互
  if (isTelegram && mergedConfig && !('role' in mergedConfig)) {
    const prev = (existing.config as Record<string, unknown> | null)?.role
    if (prev !== undefined) mergedConfig.role = prev
  }
  const telegram = isTelegram && mergedConfig ? normalizeTelegramChannel(mergedConfig) : null
  const nextConfig = telegram ? telegram.config : mergedConfig ? encryptConfigJson(mergedConfig) : undefined

  const item = await prisma.notificationChannel.update({
    where: { id },
    data: {
      ...body,
      ...(telegram ? { webhookUrl: telegram.webhookUrl } : {}),
      config: nextConfig as any,
    },
  })
  // 改成别的类型也算：原来的 TELEGRAM 渠道没了，轮询要停掉它
  if (isTelegram || existing.type === 'TELEGRAM') await refreshTelegramPolling()

  return c.json({ success: true, data: maskChannel(item) })
})

/** DELETE /api/configs/channels/:id */
configRoutes.delete('/channels/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const existing = await prisma.notificationChannel.findFirst({
    where: { id, tenantId },
  })
  if (!existing) throw new HTTPException(404, { message: '通知渠道不存在' })

  await prisma.notificationChannel.delete({ where: { id } })

  const user = c.get('user') as AuthUser
  writeAuditLog({ tenantId, userId: user.userId, userName: user.name, type: 'CONFIG_DELETE', action: `删除通知渠道 (${existing.type})`, severity: 'WARNING', resourceType: 'NotificationChannel', resourceId: id, resourceName: existing.name })
  if (existing.type === 'TELEGRAM') await refreshTelegramPolling()

  return c.json({ success: true })
})

/** POST /api/configs/channels/:id/test - 测试邮件发送 */
configRoutes.post('/channels/:id/test', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  const channel = await prisma.notificationChannel.findFirst({
    where: { id, tenantId },
  })
  if (!channel) throw new HTTPException(404, { message: '通知渠道不存在' })

  // IM / 通用 Webhook 渠道：向 webhookUrl 发一条测试消息
  if (isWebhookChannelType(channel.type)) {
    if (!channel.webhookUrl) throw new HTTPException(400, { message: '未配置 webhookUrl' })
    const websiteDomain = process.env.WEBSITE_DOMAIN || 'http://localhost:5173'
    const secret = (channel.config as Record<string, unknown> | null)?.secret as string | undefined
    try {
      await dispatchWebhook(channel.type, channel.webhookUrl, {
        title: 'SignalDesk 测试通知',
        text: `来自通道「${channel.name}」的测试消息，用于验证 ${channel.type} 接入是否正常。`,
        url: websiteDomain,
      }, secret)
      await prisma.notificationChannel.update({
        where: { id },
        data: { lastTestedAt: new Date(), lastTestResult: true, lastTestError: null },
      })
      return c.json({ success: true, data: { message: `测试消息已推送至 ${channel.type} 通道` } })
    } catch (err: any) {
      await prisma.notificationChannel.update({
        where: { id },
        data: { lastTestedAt: new Date(), lastTestResult: false, lastTestError: err.message?.slice(0, 500) },
      }).catch(() => {})
      // 不回显上游错误正文：webhookUrl 由管理员可配，错误文本里带的是目标主机的响应，
      // 回显等于把这个接口变成内网探测器。详细错误留在 lastTestError 里（同样只存 500 字）。
      return c.json({ success: false, message: '发送失败，目标未接受测试消息' }, 400)
    }
  }

  if (channel.type !== 'EMAIL') throw new HTTPException(400, { message: `${channel.type} 渠道暂不支持测试发送` })

  const smtpConfig = channel.config as unknown as SmtpConfig
  if (!smtpConfig.host || !smtpConfig.fromAddress) {
    throw new HTTPException(400, { message: 'SMTP 配置不完整' })
  }

  try {
    // 先验证 SMTP 连接
    await verifySmtpConnection(smtpConfig)

    // 发送测试邮件给当前用户，走租户品牌壳：测试看到的就是客户将来收到的样子
    const brand = await loadEmailBrand(tenantId)
    const websiteDomain = process.env.WEBSITE_DOMAIN || 'http://localhost:5173'
    const payload = withEmailBrand(brand, () =>
      renderSmtpTest(channel.name, { host: smtpConfig.host, port: (smtpConfig as any).port }, user.email, websiteDomain)
    )
    const result = await sendEmail(channel.id, smtpConfig, payload)

    await prisma.notificationChannel.update({
      where: { id },
      data: { lastTestedAt: new Date(), lastTestResult: true, lastTestError: null },
    })

    return c.json({ success: true, data: { message: `测试邮件已发送至 ${user.email}`, messageId: result.messageId } })
  } catch (err: any) {
    await prisma.notificationChannel.update({
      where: { id },
      data: { lastTestedAt: new Date(), lastTestResult: false, lastTestError: err.message?.slice(0, 500) },
    }).catch(() => {})

    // 同 webhook 分支：nodemailer 的错误文本带目标主机、端口与系统错误码，不回显
    return c.json({ success: false, message: '发送失败，SMTP 连接或投递未成功' }, 400)
  }
})

// ================================================================
// SLA 规则
// ================================================================

const slaTimingSchema = z.object({
  firstResponseMinutes: z.number().min(1),
  firstHandleMinutes: z.number().min(1),
  resolveMinutes: z.number().min(1),
  closeMinutes: z.number().min(1),
})

// 原来是 z.record(unknown)，任意 JSON 都能写进去，写坏一个字段 SLA 引擎就按畸形配置算截止时间。
// 结构在这里校验，语义（开始早于结束、时区存在等）交给 validateSlaBusinessHours。
const slaBusinessHoursSchema = z.object({
  mode: z.enum(['business', '24x7']).default('business'),
  workDays: z.array(z.number().int().min(0).max(6)).max(7).transform((d) => [...new Set(d)].sort()),
  startTime: z.string().max(5),
  endTime: z.string().max(5),
  timezone: z.string().min(1).max(64),
  holidays: z.array(z.string().max(10)).max(366).default([]),
})

/** 语义校验不过直接 400，错误文案在 messages.ts 有英文 */
function assertSlaBusinessHours(bh: BusinessHours | undefined) {
  if (!bh) return
  const err = validateSlaBusinessHours(bh)
  if (err) throw new HTTPException(400, { message: err })
}

/**
 * 升级级别的语义校验 + 引用校验（组 / 用户必须是本租户的）。
 * why 校验引用：配错的组名在运行期只会触发兜底（转给值班主管），管理员要到出事那天才发现
 * 升级链是断的；保存时就拦下来。组之后被删 / 停用仍由运行期兜底处理。
 */
async function assertEscalationSteps(
  tenantId: string,
  steps: EscalationStep[] | undefined
) {
  if (!steps) return
  const err = validateEscalationSteps(steps)
  if (err) throw new HTTPException(400, { message: err })

  const groups = new Set<string>()
  const userIds = new Set<string>()
  for (const s of steps) {
    s.notifyGroups.forEach((g) => groups.add(g))
    s.notifyUserIds.forEach((u) => userIds.add(u))
    if (s.reassign?.group) groups.add(s.reassign.group)
  }
  if (groups.size) {
    const found = await prisma.userGroup.count({
      // 与运行期 groupStatus 同口径：停用的组也算不存在
      where: { tenantId, name: { in: [...groups] }, isDeleted: false, isActive: true },
    })
    if (found !== groups.size) throw new HTTPException(400, { message: '升级级别引用的用户组不存在' })
  }
  if (userIds.size) {
    const found = await prisma.user.count({
      where: { tenantId, id: { in: [...userIds] }, isDeleted: false, role: { not: 'CUSTOMER_USER' } },
    })
    if (found !== userIds.size) throw new HTTPException(400, { message: '升级通知对象中有用户不存在' })
  }
}

const slaCreateSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  ticketPriority: z.enum(['P1', 'P2', 'P3', 'P4']),
  businessHoursConfig: slaTimingSchema,
  nonBusinessHoursConfig: slaTimingSchema,
  businessHours: slaBusinessHoursSchema.optional(),
  notifyOnBreach: z.boolean().default(true),
  notifyBeforeBreach: z.boolean().default(true),
  notifyBeforeBreachMinutes: z.number().default(15),
  isDefault: z.boolean().default(false),
  // 升级策略的级别（新格式）。老格式条目（违约升级目标组）不经界面编辑，保存时原样保留
  escalations: escalationStepsSchema.optional(),
})

// 去掉默认值：否则行上的启停 Switch 只发 { isActive } 也会把 isDefault 重置成 false、
// 通知设置重置回默认 —— 默认规则丢了，兜底匹配随之失效（见 lib/zod-update.ts）
const slaUpdateSchema = partialWithoutDefaults(slaCreateSchema).extend({
  isActive: z.boolean().optional(),
})

/** GET /api/configs/sla-rules - 列表 */
configRoutes.get('/sla-rules', async (c) => {
  const tenantId = c.get('tenantId') as string

  const items = await prisma.slaRule.findMany({
    where: { tenantId, isDeleted: false },
    orderBy: [{ ticketPriority: 'asc' }, { createdAt: 'asc' }],
  })

  return c.json({ success: true, data: items })
})

/** POST /api/configs/sla-rules - 创建 */
configRoutes.post('/sla-rules', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = slaCreateSchema.parse(await c.req.json())
  assertSlaBusinessHours(body.businessHours)
  await assertEscalationSteps(tenantId, body.escalations)

  const item = await prisma.slaRule.create({
    data: {
      tenantId,
      name: body.name,
      description: body.description,
      ticketPriority: body.ticketPriority,
      businessHoursConfig: body.businessHoursConfig as any,
      nonBusinessHoursConfig: body.nonBusinessHoursConfig as any,
      // 没给计时口径的新规则默认 7x24：SOC 夜里和周末照样要响应，
      // 按工作时间算的话周六凌晨的单要到周一 09:00 才开始计时。工作日 / 时段只作为切回工作时间时的初始值。
      // 已有规则不迁移；显式传了 businessHours 却没写 mode 的（老客户端）仍按工作时间，那是在声明工作时段
      businessHours: (body.businessHours || {
        mode: '24x7',
        workDays: [1, 2, 3, 4, 5],
        startTime: '09:00',
        endTime: '18:00',
        timezone: serverTimezone(),
        holidays: [],
      }) as any,
      notifyOnBreach: body.notifyOnBreach,
      notifyBeforeBreach: body.notifyBeforeBreach,
      notifyBeforeBreachMinutes: body.notifyBeforeBreachMinutes,
      isDefault: body.isDefault,
      isActive: true,
      escalations: toEscalationsJson(stampActivation(body.escalations ?? [], [])),
    },
  })

  writeAuditLog({ tenantId, userId: user.userId, userName: user.name, type: 'CONFIG_CREATE', action: '创建 SLA 规则', resourceType: 'SlaRule', resourceId: item.id, resourceName: item.name })

  return c.json({ success: true, data: item }, 201)
})

/** PATCH /api/configs/sla-rules/:id - 更新 */
configRoutes.patch('/sla-rules/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')
  const body = slaUpdateSchema.parse(await c.req.json())
  assertSlaBusinessHours(body.businessHours)
  await assertEscalationSteps(tenantId, body.escalations)

  const existing = await prisma.slaRule.findFirst({
    where: { id, tenantId, isDeleted: false },
  })
  if (!existing) throw new HTTPException(404, { message: 'SLA 规则不存在' })

  const item = await prisma.slaRule.update({
    where: { id },
    data: {
      ...body,
      businessHoursConfig: body.businessHoursConfig ? (body.businessHoursConfig as any) : undefined,
      nonBusinessHoursConfig: body.nonBusinessHoursConfig ? (body.nonBusinessHoursConfig as any) : undefined,
      businessHours: body.businessHours ? (body.businessHours as any) : undefined,
      // 只替换新格式的级别，老格式的违约升级目标组保留
      escalations: body.escalations
        ? toEscalationsJson(
            stampActivation(body.escalations, existing.escalations),
            legacyEscalationEntries(existing.escalations)
          )
        : undefined,
    },
  })

  return c.json({ success: true, data: item })
})

/** DELETE /api/configs/sla-rules/:id - 软删除 */
configRoutes.delete('/sla-rules/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const existing = await prisma.slaRule.findFirst({
    where: { id, tenantId, isDeleted: false },
  })
  if (!existing) throw new HTTPException(404, { message: 'SLA 规则不存在' })

  await prisma.slaRule.update({
    where: { id },
    data: { isDeleted: true },
  })

  const user = c.get('user') as AuthUser
  writeAuditLog({ tenantId, userId: user.userId, userName: user.name, type: 'CONFIG_DELETE', action: '删除 SLA 规则', severity: 'WARNING', resourceType: 'SlaRule', resourceId: id, resourceName: existing.name })

  return c.json({ success: true })
})

// ================================================================
// 分派规则
// ================================================================

const assignmentRuleCreateSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  priority: z.number().int().default(0),
  conditions: z.array(z.object({
    field: z.string(),
    operator: z.enum(['eq', 'neq', 'in', 'contains']),
    value: z.union([z.string(), z.array(z.string())]),
  })).default([]),
  strategy: z.enum(['LEAST_LOADED', 'SKILL_MATCH', 'ROUND_ROBIN', 'CUSTOMER_OWNER', 'MANUAL']),
  targetGroup: z.string().min(1),
  fallbackGroups: z.array(z.string()).default([]),
  /** 只对 SKILL_MATCH 生效：处理人须具备列出的全部技能 */
  skillRequirements: z.array(z.string().trim().min(1).max(50)).max(20).default([]),
  respectMaxWip: z.boolean().default(true),
  onlyAvailableUsers: z.boolean().default(false),
  isDefault: z.boolean().default(false),
})

const assignmentRuleUpdateSchema = partialWithoutDefaults(assignmentRuleCreateSchema).extend({
  isActive: z.boolean().optional(),
})

/** 没有技能要求的技能匹配等于最低负载，管理员却以为在按技能派，所以不让存 */
function assertSkillRequirements(strategy: string, skillRequirements: unknown) {
  if (strategy === 'SKILL_MATCH' && skillNames(skillRequirements).length === 0) {
    throw new HTTPException(400, { message: '技能匹配规则至少要填一项技能' })
  }
}

/** GET /api/configs/assignment-rules - 列表 */
configRoutes.get('/assignment-rules', async (c) => {
  const tenantId = c.get('tenantId') as string

  const items = await prisma.assignmentRule.findMany({
    where: { tenantId, isDeleted: false },
    orderBy: { priority: 'desc' },
  })

  return c.json({
    success: true,
    data: items.map((r) => ({ ...r, skillRequirements: skillNames(r.skillRequirements) })),
  })
})

/** POST /api/configs/assignment-rules - 创建 */
configRoutes.post('/assignment-rules', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = assignmentRuleCreateSchema.parse(await c.req.json())
  // 规则本身社区版可建;技能匹配 / 客户归属策略属于 auto_assignment
  if (isPremiumStrategy(body.strategy)) assertFeature(c, FEATURES.AUTO_ASSIGNMENT)
  assertSkillRequirements(body.strategy, body.skillRequirements)

  const item = await prisma.assignmentRule.create({
    data: {
      tenantId,
      name: body.name,
      description: body.description,
      priority: body.priority,
      conditions: body.conditions as any,
      strategy: body.strategy,
      targetGroup: body.targetGroup,
      fallbackGroups: body.fallbackGroups,
      skillRequirements: skillNames(body.skillRequirements),
      respectMaxWip: body.respectMaxWip,
      onlyAvailableUsers: body.onlyAvailableUsers,
      isDefault: body.isDefault,
      isActive: true,
    },
  })

  writeAuditLog({ tenantId, userId: user.userId, userName: user.name, type: 'CONFIG_CREATE', action: '创建分派规则', resourceType: 'AssignmentRule', resourceId: item.id, resourceName: item.name })

  return c.json({ success: true, data: item }, 201)
})

/** PATCH /api/configs/assignment-rules/:id - 更新 */
configRoutes.patch('/assignment-rules/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')
  const body = assignmentRuleUpdateSchema.parse(await c.req.json())

  const existing = await prisma.assignmentRule.findFirst({
    where: { id, tenantId, isDeleted: false },
  })
  if (!existing) throw new HTTPException(404, { message: '分派规则不存在' })
  // 只拦「改成付费策略」:许可证过期后,已有的付费规则仍可改名、调优先级或改回社区版策略
  if (body.strategy && body.strategy !== existing.strategy && isPremiumStrategy(body.strategy)) {
    assertFeature(c, FEATURES.AUTO_ASSIGNMENT)
  }
  // 只在动到策略或技能时查：1.4.0 及以前存下的空技能规则仍可停用、改名
  if (body.strategy !== undefined || body.skillRequirements !== undefined) {
    assertSkillRequirements(
      body.strategy ?? existing.strategy,
      body.skillRequirements ?? existing.skillRequirements
    )
  }

  const item = await prisma.assignmentRule.update({
    where: { id },
    data: {
      ...body,
      conditions: body.conditions ? (body.conditions as any) : undefined,
      skillRequirements: body.skillRequirements ? skillNames(body.skillRequirements) : undefined,
    },
  })

  return c.json({ success: true, data: { ...item, skillRequirements: skillNames(item.skillRequirements) } })
})

/** DELETE /api/configs/assignment-rules/:id - 软删除 */
configRoutes.delete('/assignment-rules/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const existing = await prisma.assignmentRule.findFirst({
    where: { id, tenantId, isDeleted: false },
  })
  if (!existing) throw new HTTPException(404, { message: '分派规则不存在' })

  await prisma.assignmentRule.update({
    where: { id },
    data: { isDeleted: true },
  })

  const user = c.get('user') as AuthUser
  writeAuditLog({ tenantId, userId: user.userId, userName: user.name, type: 'CONFIG_DELETE', action: '删除分派规则', severity: 'WARNING', resourceType: 'AssignmentRule', resourceId: id, resourceName: existing.name })

  return c.json({ success: true })
})

// ================================================================
// AI 模型配置
// ================================================================

const aiCreateSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  provider: z.enum(['OPENAI', 'ANTHROPIC', 'AZURE_OPENAI', 'DOUBAO', 'QWEN', 'ZHIPU', 'DEEPSEEK', 'BAICHUAN', 'MINIMAX', 'MOONSHOT', 'SPARK', 'HUNYUAN', 'CUSTOM']),
  auth: z.object({
    apiKey: z.string().min(1, 'API Key 不能为空'),
    organizationId: z.string().optional(),
  }),
  modelParams: z.object({
    model: z.string().min(1, '模型名称不能为空'),
    maxTokens: z.number().min(1).default(4096),
    temperature: z.number().min(0).max(2).default(0.7),
    topP: z.number().min(0).max(1).default(1),
  }),
  endpoint: z.object({
    baseUrl: z.string().optional(),
    apiVersion: z.string().optional(),
    timeout: z.number().default(30000),
  }).prefault({}),
  features: z.object({
    summaryEnabled: z.boolean().default(true),
    classificationEnabled: z.boolean().default(true),
    threatIntelEnabled: z.boolean().default(true),
    // ===== AI 护栏（3-4）。放进既有的 features Json 列，免一次迁移 =====
    /** AI 输出落库前的字符上限；0 表示不限 */
    maxOutputChars: z.number().int().min(0).max(200_000).default(20_000),
    /** 命中即打码（不是拒绝：整次分诊已经花了 token，不该整份丢弃） */
    sensitiveWords: z.array(z.string().trim().min(1).max(100)).max(200).default([]),
    /**
     * 高置信度自动应用 AI 建议的优先级/分类。**默认关闭** ——
     * 让模型直接改工单是有后果的动作，必须是租户显式打开的选择。
     */
    autoApplyTriage: z.object({
      enabled: z.boolean().default(false),
      minConfidence: z.number().min(0).max(1).default(0.9),
    }).prefault({}),
  }).prefault({}),
  rateLimit: z.object({
    enabled: z.boolean().default(true),
    maxRequestsPerMinute: z.number().default(60),
    maxTokensPerDay: z.number().default(100000),
  }).prefault({}),
  isDefault: z.boolean().default(false),
})

/**
 * 更新时**所有字段都不给默认值**：没传就不动，传了就与库里的值合并。
 *
 * why：create 里的 .default / .prefault 在 partial() 之后照样生效 —— 实测一次只改名称的 PATCH
 * 会解析出 isDefault:false（租户的默认模型被取消，分诊与调查全停）、rateLimit 与 features
 * 回到默认（配额回 10 万 / 60 次，敏感词清空，分诊自动采纳关掉），只传 model 时 maxTokens /
 * temperature 也被重置。endpoint 早先踩过同一个坑（抹掉 baseUrl）。
 */
const aiUpdateSchema = partialWithoutDefaults(aiCreateSchema).extend({
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  modelParams: z.object({
    model: z.string().min(1, '模型名称不能为空').optional(),
    maxTokens: z.number().min(1).optional(),
    temperature: z.number().min(0).max(2).optional(),
    topP: z.number().min(0).max(1).optional(),
  }).optional(),
  endpoint: z.object({
    baseUrl: z.string().optional(),
    apiVersion: z.string().optional(),
    timeout: z.number().optional(),
  }).optional(),
  features: z.object({
    summaryEnabled: z.boolean().optional(),
    classificationEnabled: z.boolean().optional(),
    threatIntelEnabled: z.boolean().optional(),
    maxOutputChars: z.number().int().min(0).max(200_000).optional(),
    sensitiveWords: z.array(z.string().trim().min(1).max(100)).max(200).optional(),
    autoApplyTriage: z.object({
      enabled: z.boolean().optional(),
      minConfidence: z.number().min(0).max(1).optional(),
    }).optional(),
  }).optional(),
  rateLimit: z.object({
    enabled: z.boolean().optional(),
    maxRequestsPerMinute: z.number().optional(),
    maxTokensPerDay: z.number().optional(),
  }).optional(),
})

/** 只合并传了的键（值为 undefined 的不覆盖），嵌套对象逐层合并 */
function mergeDefined(base: unknown, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...((base && typeof base === 'object' ? base : {}) as Record<string, unknown>) }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue
    out[k] =
      v && typeof v === 'object' && !Array.isArray(v) ? mergeDefined(out[k], v as Record<string, unknown>) : v
  }
  return out
}

/** GET /api/configs/ai - AI 配置列表 */
configRoutes.get('/ai', async (c) => {
  const tenantId = c.get('tenantId') as string

  const items = await prisma.aIConfig.findMany({
    where: { tenantId, isDeleted: false },
    orderBy: { createdAt: 'desc' },
  })

  return c.json({ success: true, data: items.map(maskAiConfig) })
})

/** POST /api/configs/ai - 创建 AI 配置 */
configRoutes.post('/ai', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = aiCreateSchema.parse(await c.req.json())
  if (body.endpoint.baseUrl) await assertOutboundUrl(body.endpoint.baseUrl, 'endpoint.baseUrl')
  // Azure 的资源端点是租户自己的域名，没有可内置的默认值，不填就是一条永远 401 的死配置
  if (body.provider === 'AZURE_OPENAI' && !body.endpoint.baseUrl) {
    throw new HTTPException(400, { message: 'Azure OpenAI 必须填写资源端点 baseUrl' })
  }

  // 如果设为默认，取消其他默认配置
  if (body.isDefault) {
    await prisma.aIConfig.updateMany({
      where: { tenantId, isDeleted: false, isDefault: true },
      data: { isDefault: false },
    })
  }

  const item = await prisma.aIConfig.create({
    data: {
      tenantId,
      name: body.name,
      description: body.description,
      provider: body.provider,
      auth: { ...body.auth, apiKey: encryptSecret(body.auth.apiKey) } as any,
      modelParams: body.modelParams as any,
      endpoint: body.endpoint as any,
      features: body.features as any,
      rateLimit: body.rateLimit as any,
      isDefault: body.isDefault,
      status: 'ACTIVE',
      createdBy: user.userId,
    },
  })

  writeAuditLog({ tenantId, userId: user.userId, userName: user.name, type: 'CONFIG_CREATE', action: `创建 AI 配置 (${body.provider})`, resourceType: 'AIConfig', resourceId: item.id, resourceName: item.name })

  return c.json({ success: true, data: maskAiConfig(item) }, 201)
})

/** PATCH /api/configs/ai/:id - 更新 AI 配置 */
configRoutes.patch('/ai/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = aiUpdateSchema.parse(await c.req.json())

  const existing = await prisma.aIConfig.findFirst({
    where: { id, tenantId, isDeleted: false },
  })
  if (!existing) throw new HTTPException(404, { message: 'AI 配置不存在' })

  // 改 baseUrl 必须同时重填 apiKey。apiKey 对 SOC_MANAGER 是掩码的，如果允许只改 baseUrl，
  // 他把地址指到自己的主机再点「测试」，服务端就会把库里的明文 key 以 Bearer 送过去。
  const newBaseUrl = body.endpoint?.baseUrl
  const oldBaseUrl = (existing.endpoint as { baseUrl?: string } | null)?.baseUrl
  if (newBaseUrl !== undefined && newBaseUrl !== oldBaseUrl) {
    if (newBaseUrl) await assertOutboundUrl(newBaseUrl, 'endpoint.baseUrl')
    const key = body.auth?.apiKey
    if (!key || isMasked(key)) {
      throw new HTTPException(400, { message: '修改 API 端点时必须重新填写 API Key' })
    }
  }

  // 如果设为默认，取消其他
  if (body.isDefault) {
    await prisma.aIConfig.updateMany({
      where: { tenantId, isDeleted: false, isDefault: true, id: { not: id } },
      data: { isDefault: false },
    })
  }

  // 表单回传掩码时保留库里原 apiKey（同 channels，避免「只改温度」把 key 覆盖掉）
  const mergedAuth = mergePreservingMasked(
    body.auth as Record<string, unknown> | undefined,
    (existing.auth ?? {}) as Record<string, unknown>,
    ['apiKey']
  )

  const item = await prisma.aIConfig.update({
    where: { id },
    data: {
      ...body,
      // 掩码回传保留的是库里的密文，encryptSecret 对密文不再套一层；新填的明文在这里加密
      auth: mergedAuth
        ? ({ ...mergedAuth, apiKey: typeof mergedAuth.apiKey === 'string' ? encryptSecret(mergedAuth.apiKey) : mergedAuth.apiKey } as any)
        : undefined,
      // 都与库里的值合并：只传一部分不该把其余的抹掉或重置（见 aiUpdateSchema 的注释）
      modelParams: body.modelParams ? (mergeDefined(existing.modelParams, body.modelParams) as any) : undefined,
      endpoint: body.endpoint ? (mergeDefined(existing.endpoint, body.endpoint) as any) : undefined,
      features: body.features ? (mergeDefined(existing.features, body.features) as any) : undefined,
      rateLimit: body.rateLimit ? (mergeDefined(existing.rateLimit, body.rateLimit) as any) : undefined,
      updatedBy: user.userId,
    },
  })

  return c.json({ success: true, data: maskAiConfig(item) })
})

/** DELETE /api/configs/ai/:id - 软删除 */
configRoutes.delete('/ai/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const existing = await prisma.aIConfig.findFirst({
    where: { id, tenantId, isDeleted: false },
  })
  if (!existing) throw new HTTPException(404, { message: 'AI 配置不存在' })

  await prisma.aIConfig.update({
    where: { id },
    data: { isDeleted: true },
  })

  const user = c.get('user') as AuthUser
  writeAuditLog({ tenantId, userId: user.userId, userName: user.name, type: 'CONFIG_DELETE', action: '删除 AI 配置', severity: 'WARNING', resourceType: 'AIConfig', resourceId: id, resourceName: existing.name })

  return c.json({ success: true })
})

/** POST /api/configs/ai/:id/test - 测试 AI 连接 */
configRoutes.post('/ai/:id/test', async (c) => {
  const tenantId = c.get('tenantId') as string
  const id = c.req.param('id')

  const config = await prisma.aIConfig.findFirst({
    where: { id, tenantId, isDeleted: false },
  })
  if (!config) throw new HTTPException(404, { message: 'AI 配置不存在' })

  const auth = config.auth as any
  const params = config.modelParams as any
  const ep = config.endpoint as any

  // 地址与鉴权头跟真实调用共用同一份（Azure 走 api-key 头 + 部署路径）；
  // 出站地址校验也在里面，上线前写入的配置行在这里再拦一次，别把 key 送到内网
  let endpoint: { url: string; headers: Record<string, string> }
  try {
    endpoint = resolveAiEndpoint({ provider: config.provider, auth, modelParams: params, endpoint: ep })
  } catch (err: any) {
    throw new HTTPException(400, { message: err.message })
  }

  try {
    const start = Date.now()
    const res = await outboundPost(endpoint.url, {
      headers: endpoint.headers,
      body: JSON.stringify({
        model: params.model,
        messages: [{ role: 'user', content: '请回复"连接成功"四个字，不要其他内容。' }],
        max_tokens: 20,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(ep.timeout || 30000),
    })

    const duration = Date.now() - start

    // 只回 ok / 状态码 / 耗时，不回显目标响应体：baseUrl 由管理员可配，
    // 回显正文等于拿服务端当内网探测器
    if (!res.ok) {
      await prisma.aIConfig.update({
        where: { id },
        data: { lastTestedAt: new Date(), lastTestResult: { success: false, status: res.status, duration } as any },
      })
      return c.json({ success: false, message: `API 返回 ${res.status}`, data: { status: res.status, duration: `${duration}ms` } }, 400)
    }

    const data = await res.json().catch(() => ({})) as any
    const tokensUsed = data.usage?.total_tokens || 0

    await prisma.aIConfig.update({
      where: { id },
      data: {
        lastTestedAt: new Date(),
        lastTestResult: { success: true, status: res.status, tokensUsed, duration } as any,
      },
    })

    return c.json({
      success: true,
      data: {
        message: '连接成功',
        status: res.status,
        model: params.model,
        tokensUsed,
        duration: `${duration}ms`,
      },
    })
  } catch (err: any) {
    // 网络层错误（超时 / 连接被拒）只记类型名，err.message 里可能带目标地址与系统错误码
    const error = err?.name === 'TimeoutError' ? 'timeout' : 'network_error'
    await prisma.aIConfig.update({
      where: { id },
      data: { lastTestedAt: new Date(), lastTestResult: { success: false, error } as any },
    }).catch(() => {})
    return c.json({ success: false, message: error === 'timeout' ? '连接超时' : '连接失败' }, 400)
  }
})
