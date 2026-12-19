// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import crypto from 'node:crypto'
import { outboundPost, resolvedHostError } from '../lib/outbound-url'
import { decryptSecret } from '../lib/secret-box'
import { sendText } from './soc/telegram/api'
import { parseTelegramWebhookUrl } from './soc/telegram/config'

// 统一的通知消息（与渠道无关），由 dispatchWebhook 按平台格式投递
export interface ChannelMessage {
  title: string // 如「新工单 SD-1024」
  text: string // 正文，如「钓鱼邮件告警（P1）」
  url?: string // 工单深链
}

// 支持 incoming-webhook 投递的渠道类型（SMS 需短信网关，不在此列）。
// TELEGRAM 不是 incoming webhook，但同样是「一条消息发到一个目标」，复用这条管线：
// webhookUrl 存 `telegram:<chatId>[/<topicThreadId>]`，config.secret 存加密的 Bot Token（见 soc/telegram/channels.ts）
const WEBHOOK_TYPES = new Set(['SLACK', 'TEAMS', 'WECOM', 'DINGTALK', 'FEISHU', 'WEBHOOK', 'TELEGRAM'])

export function isWebhookChannelType(type: string): boolean {
  return WEBHOOK_TYPES.has(type)
}

/**
 * 把统一消息投递到 IM / 通用 Webhook 渠道。
 *
 * 各平台的 incoming-webhook JSON 结构互不相同，这里按 type 分别构造。
 * 钉钉 / 飞书 若在 config.secret 配了加签密钥则附加签名 —— 很多机器人
 * 开启「加签」安全模式后不签名会被拒，属于国内 SOC 最常见的接入坑。
 *
 * 失败时抛异常（HTTP 非 2xx，或平台在 200 响应体里返回非 0 业务码），
 * 交由 BullMQ 重试 + Worker 记录，绝不静默吞掉。
 */
/**
 * 按平台构造请求（纯函数，无网络）：返回最终 URL 与 JSON body。
 * 抽出来是为了能在无网络下断言签名与各平台报文结构（见文件末 self-check）。
 */
export function buildRequest(
  type: string,
  webhookUrl: string,
  message: ChannelMessage,
  secret?: string
): { url: string; body: unknown } {
  const plain = message.url
    ? `${message.title}\n${message.text}\n${message.url}`
    : `${message.title}\n${message.text}`
  const md = message.url
    ? `**${message.title}**\n${message.text}\n[查看工单](${message.url})`
    : `**${message.title}**\n${message.text}`

  let url = webhookUrl

  switch (type) {
    case 'SLACK':
    case 'TEAMS':
      // Teams 的 incoming webhook 兼容 Slack 的 { text } 简单格式
      return { url, body: { text: plain } }

    case 'WECOM': // 企业微信群机器人
      return { url, body: { msgtype: 'markdown', markdown: { content: md } } }

    case 'DINGTALK': { // 钉钉群机器人
      if (secret) {
        const ts = Date.now()
        const sign = crypto.createHmac('sha256', secret).update(`${ts}\n${secret}`).digest('base64')
        url += `${url.includes('?') ? '&' : '?'}timestamp=${ts}&sign=${encodeURIComponent(sign)}`
      }
      return { url, body: { msgtype: 'markdown', markdown: { title: message.title, text: md } } }
    }

    case 'FEISHU': { // 飞书自定义机器人
      if (secret) {
        const ts = Math.floor(Date.now() / 1000)
        // 飞书签名：以 `${timestamp}\n${secret}` 为密钥对空串做 HMAC-SHA256
        const sign = crypto.createHmac('sha256', `${ts}\n${secret}`).update('').digest('base64')
        return { url, body: { timestamp: String(ts), sign, msg_type: 'text', content: { text: plain } } }
      }
      return { url, body: { msg_type: 'text', content: { text: plain } } }
    }

    case 'WEBHOOK': // 通用：发结构化 JSON，便于对端自行解析
    default:
      return { url, body: { title: message.title, text: message.text, url: message.url ?? null } }
  }
}

export async function dispatchWebhook(
  type: string,
  webhookUrl: string,
  message: ChannelMessage,
  secret?: string
): Promise<void> {
  if (!webhookUrl) throw new Error('渠道未配置 webhookUrl')
  if (type === 'TELEGRAM') return dispatchTelegram(webhookUrl, message, secret)

  const { url, body } = buildRequest(type, webhookUrl, message, secret)

  // 出站前按解析结果再拦一次（DNS rebinding），写入时的校验见 routes/configs.ts
  const hostErr = await resolvedHostError(new URL(url).hostname)
  if (hostErr) throw new Error(`Webhook 地址不允许：${hostErr}`)

  const res = await outboundPost(url, {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  })

  const respText = await res.text().catch(() => '')

  if (!res.ok) {
    throw new Error(`Webhook 返回 ${res.status}: ${respText.slice(0, 200)}`)
  }

  // 钉钉/企业微信/飞书 即使 HTTP 200，业务失败也会在 body 里带非 0 错误码
  const biz = parseBizError(respText)
  if (biz) throw new Error(biz)
}

/**
 * Telegram：sendMessage 到 chatId。目标主机固定是 api.telegram.org，不需要 DNS rebinding 校验。
 * 错误文本只带 Telegram 的 description，不带请求 URL —— URL 里有 token。
 */
async function dispatchTelegram(target: string, message: ChannelMessage, secret?: string): Promise<void> {
  const parsed = parseTelegramWebhookUrl(target)
  if (!parsed) throw new Error('Telegram 渠道 chatId 无效')
  if (!secret) throw new Error('Telegram 渠道未配置 Bot Token')
  const plain = message.url ? `${message.title}\n${message.text}\n${message.url}` : `${message.title}\n${message.text}`
  // 「指定话题」渠道：事件通知也发进那个公用话题（编码方式见 telegram/config.ts），其余落在 General
  const res = await sendText(decryptSecret(secret), parsed.chatId, plain, { threadId: parsed.topicThreadId })
  if (!res.ok) throw new Error(`Telegram 返回 ${res.status}: ${res.description}`)
}

/** 部分 IM 平台 HTTP 200 但在响应体返回错误码，需二次判定 */
function parseBizError(text: string): string | null {
  if (!text) return null
  try {
    const j = JSON.parse(text)
    // 钉钉/企业微信: errcode；飞书: code 或 StatusCode
    const code = j.errcode ?? j.code ?? j.StatusCode
    if (typeof code === 'number' && code !== 0) {
      return `平台返回错误 ${code}: ${j.errmsg || j.msg || j.StatusMessage || ''}`.slice(0, 200)
    }
  } catch {
    // 非 JSON（如 Slack 成功时返回纯文本 "ok"）→ 视为成功
  }
  return null
}
