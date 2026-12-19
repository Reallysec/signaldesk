// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { HTTPException } from 'hono/http-exception'
import type { Context, MiddlewareHandler } from 'hono'
import { resolveLang } from '../lib/locale'
import { FEATURES, hasFeature, type FeatureKey } from '../services/license'

/**
 * 特征的展示名。**402 的文案是潜在付费客户看到的第一句话** —— 它必须说客户的语言。
 *
 * why 收在这里而不是各路由传参：原先 requireFeature(key, label) 由 9 个调用点各传
 * 一个中文 label，等于把 9 条面向客户的中文文案散在路由里，且没有英文版。
 * 表放在这一处，调用点只传 key，两种语言一起维护。
 */
const FEATURE_LABELS: Record<FeatureKey, { zh: string; en: string }> = {
  [FEATURES.AI_TRIAGE]: { zh: 'AI 调查', en: 'AI investigation' },
  [FEATURES.AI_GUARDRAIL]: { zh: 'AI 护栏', en: 'AI guardrails' },
  [FEATURES.AUTO_ASSIGNMENT]: { zh: '智能分派', en: 'Smart assignment' },
  [FEATURES.AUTOMATION_RULES]: { zh: '自动化规则', en: 'Automation rules' },
  [FEATURES.REPORTS_SCHEDULED]: { zh: '报表与定时报告', en: 'Reports and scheduled delivery' },
  [FEATURES.SSO]: { zh: 'SSO 单点登录', en: 'Single sign-on' },
  [FEATURES.SCIM]: { zh: 'SCIM 用户供给', en: 'SCIM provisioning' },
  [FEATURES.MULTI_TENANT]: { zh: '多租户', en: 'Multi-tenancy' },
  [FEATURES.HIGH_AVAILABILITY]: { zh: '多实例高可用', en: 'High availability (multiple instances)' },
}

/**
 * 商业特征门禁中间件 —— 与 requireRoles 同一分层:**后端才是真源**,
 * 前端的 EE 徽章只负责不让用户白点一次。
 *
 * 402 Payment Required:明确区分「没买」和「没权限(403)」/「没登录(401)」,
 * 前端据此弹升级引导而不是权限错误。
 */
export const requireFeature = (feature: FeatureKey): MiddlewareHandler => {
  return async (c, next) => {
    assertFeature(c, feature)
    await next()
  }
}

/**
 * 同 requireFeature,给「同一接口只有部分取值收费」的场景在处理函数里按条件调用
 * (如分派规则只有技能匹配 / 客户归属两种策略要 auto_assignment)。
 */
export function assertFeature(c: Context, feature: FeatureKey): void {
  if (hasFeature(feature)) return
  const label = FEATURE_LABELS[feature]
  throw new HTTPException(402, {
    // 前端按 code 统一弹升级框，feature 决定弹窗里说的是哪项能力
    cause: { code: 'feature_not_licensed', feature },
    message:
      resolveLang(c) === 'en'
        ? `${label.en} is an Enterprise Edition feature and is not included in your current license. See EDITIONS.md`
        : `${label.zh} 属于企业版功能，当前许可证未包含。详见 EDITIONS.md`,
  })
}
