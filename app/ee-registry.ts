// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import type { ComponentType, ReactNode } from "react"

import type { AiConfigsResult } from "@/features/settings/ai/api"

/**
 * 前端付费模块（app/ee/）的注册表。
 *
 * 核心代码不静态 import app/ee/：开源的社区版源码不带 ee/，官方构建里 ee/ 总在
 * （两种情况 tests/client/ee-registry.test.ts 都钉住）。
 * import.meta.glob 在文件不存在时得到空对象，不报错，所以用它来「有就加载」。
 *
 * 付费页面的路由文件仍留在 app/routes 下（routeTree.gen.ts 不随版本变），只是个壳：
 * 取数和渲染都从这里拿；社区版构建里拿不到，壳就回 404，导航里的入口也一并隐藏。
 */

/** 一块付费界面：load 给路由 loader 用（SSR 预取），Component 拿它的结果渲染 */
export interface EePage<T = unknown, P = object> {
  load: () => Promise<T>
  Component: ComponentType<{ data: T } & P>
}

/**
 * settings.aiSocResponse：设置 → AI 值班下半的自动处置设置（automation_rules），上半的模式与脱敏在核心
 * settings.tenants：设置 → 租户管理（multi_tenant）
 */
export type EePageKey = "settings.sso" | "automation.rules" | "settings.aiSocResponse" | "settings.tenants"

/** 报表页（/reports）上的付费视图，与核心的概览、审计日志并列在同一个切换器里 */
export type EeReportsViewKey = "reports" | "schedules"
export interface ReportsViewProps {
  canManage: boolean
  viewToggle: ReactNode
}

export interface EeRegistry {
  pages: Partial<Record<EePageKey, EePage>>
  reportsViews: Partial<Record<EeReportsViewKey, EePage<unknown, ReportsViewProps>>>
  /** /settings/ai 下半的 AI 护栏表单卡（ai_guardrail） */
  aiGuardrailSettings?: ComponentType<{ initialConfigs?: AiConfigsResult }>
  /** 工单详情上的 AI 调查卡片（ai_triage） */
  ticketInvestigationCard?: ComponentType<{ ticketId: string }>
  /** 工单详情上的 AI 处置动作面板（automation_rules） */
  ticketActionsPanel?: ComponentType<{ ticketId: string }>
}

/**
 * ee 侧定义界面时用：把具体的数据类型收成注册表里统一的 unknown。
 * P 不从组件 props 反推（NoInfer），否则 TS 会把 { data } 也算进 P、T 推成 unknown。
 */
export function defineEePage<T, P = object>(page: EePage<T, NoInfer<P>>): EePage<unknown, P> {
  return page as unknown as EePage<unknown, P>
}

const modules = import.meta.glob<{ registry: EeRegistry }>("./ee/register.ts", {
  eager: true,
})

export const ee: EeRegistry = Object.values(modules)[0]?.registry ?? {
  pages: {},
  reportsViews: {},
}
