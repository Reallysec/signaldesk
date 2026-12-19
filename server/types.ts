// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { AuthUser } from './middleware/auth'

/**
 * Hono 自定义环境变量类型
 */
export type AppEnv = {
  Variables: {
    user: AuthUser
    tenantId: string
    /** 本次请求的机器身份持有的作用域（ApiKey.permissions 或旧 webhook 的隐式作用域） */
    apiKeyScopes?: string[]
    /** 本次请求用的是「租户强制 2FA、尚未绑定」的半会话（/2fa/enable 据此判断这一步是否完成登录） */
    mfaSetupSession?: boolean
    /** 新体系 ApiKey 的 id / 名称；旧 WebhookConfig 路径为 undefined */
    apiKeyId?: string
    apiKeyName?: string
    webhookConfig?: {
      id: string
      tenantId: string
      name: string
      secret: string
      verifySignature: boolean
      signatureAlgorithm: string
      signatureHeader: string
      eventTypes: string[]
    }
  }
}
