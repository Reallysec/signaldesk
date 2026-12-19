// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { Context } from 'hono'
import type { TriggerContext } from './services/automation-events'
import type { AppEnv } from './types'

/**
 * 核心代码调用付费能力的挂载口。
 *
 * 核心不静态 import server/ee/（见 ee-loader.ts 的来由），凡是核心流程里要「有付费模块就多做一步」
 * 的地方，都经这里转一手：默认实现就是社区版行为，ee/ 加载时用 registerEeHooks 覆盖。
 */

/** 登录成功后签会话需要的字段：本地账号和目录（LDAP）落地的账号都收敛到这个形状 */
export type SignedInAccount = {
  id: string
  tenantId: string
  email: string
  name: string
  role: string
  permissions: string[]
  tokenVersion: number
  totpEnabled: boolean
}

/** 登录页上可用的身份源（公开信息，不含任何凭据） */
export interface LoginProvider {
  key: string
  name: string
  forceSSO: boolean
  authorizeUrl: string
}

export interface EeHooks {
  /** 本地口令验过之后的附加门禁（强制 SSO）。返回 Response 即拒绝，原样回给客户端 */
  passwordLoginGate(
    c: Context<AppEnv>,
    account: { id: string; tenantId: string; name: string },
    email: string
  ): Promise<Response | null>
  /** 本地口令验不过时的目录登录回落（LDAP 域口令） */
  directorySignIn(identifier: string, password: string): Promise<SignedInAccount | null>
  /** 登录页探测可用的身份源 */
  listLoginProviders(): Promise<LoginProvider[]>
  /** 自动化规则事件入队（规则引擎与 worker 都在 ee） */
  enqueueAutomation(ctx: TriggerContext, opts?: { jobId?: string }): Promise<void>
  /** 打模型前的配额闸门（ai_guardrail）。超限抛 AiQuotaExceededError；社区版不限 */
  assertAiQuota(tenantId: string, rateLimitRaw: unknown, ctx?: { operation?: string }): Promise<void>
}

const hooks: EeHooks = {
  passwordLoginGate: async () => null,
  directorySignIn: async () => null,
  listLoginProviders: async () => [],
  enqueueAutomation: async () => {},
  assertAiQuota: async () => {},
}

export const eeHooks: Readonly<EeHooks> = hooks

export function registerEeHooks(impl: Partial<EeHooks>): void {
  Object.assign(hooks, impl)
}
