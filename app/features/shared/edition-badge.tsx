// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 企业版特征的前端展示层：版本徽章、页签锁标、整页锁定、升级弹窗的入口。
 * 真门禁在后端（402），这里只负责让人看得见、点得了、知道要升级哪一档。
 *
 * 放法（2026-10-01 单仓后改定，照 EAC）：付费入口始终显示并带锁标；整页付费功能
 * 未授权时进预览（横幅 + 示例截图），不渲染真实内容；付费动作弹升级框。
 *
 * 特征 → 版本的对照来自 EDITIONS.md，别在别处再抄一份。
 */

import type { ReactNode } from "react"
import { getRouteApi } from "@tanstack/react-router"
import { LockIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import { UPGRADE_EVENT, type UpgradeDetail } from "@/lib/api"
import { cn } from "@/lib/utils"

import { PreviewBanner, PreviewSample, type LockedShot } from "./feature-preview"

/**
 * 后端 server/services/license.ts FEATURES 的键。2026-10-01 起只有社区版 / 企业版两档，
 * 这些全是企业版能力，不再需要「特征 → 版本」的对照。
 */
export const PAID_FEATURES = [
  "ai_triage",
  "ai_guardrail",
  "auto_assignment",
  "automation_rules",
  "reports_scheduled",
  "sso",
  "scim",
  "multi_tenant",
] as const

export type LicensedFeature = (typeof PAID_FEATURES)[number]

const appRoute = getRouteApi("/_app")

export function useFeatureLicensed(feature: LicensedFeature): boolean {
  const { user } = appRoute.useLoaderData()
  return user?.features?.includes(feature) ?? false
}

/** 能导入许可证的人（许可路由 requireRoles('OPS_ADMIN')）；其他人只能请管理员升级 */
export function useCanManageLicense(): boolean {
  const { user } = appRoute.useLoaderData()
  return user?.role === "OPS_ADMIN"
}

/** 在付费动作上直接弹升级框（不等后端 402），与后端兜底走同一个事件 */
export function openUpgrade(detail: UpgradeDetail): void {
  window.dispatchEvent(new CustomEvent<UpgradeDetail>(UPGRADE_EVENT, { detail }))
}

/** 页签 / 视图切换里付费入口旁的锁标：未授权才显示 */
export function LockMark({ feature, className }: { feature: LicensedFeature; className?: string }) {
  const { t } = useLanguage()
  if (useFeatureLicensed(feature)) return null
  return (
    <LockIcon
      className={cn("size-3 shrink-0 text-muted-foreground", className)}
      aria-label={t("edition.locked")}
    />
  )
}

export function EditionBadge({ feature, className }: { feature: LicensedFeature; className?: string }) {
  const { t } = useLanguage()
  const licensed = useFeatureLicensed(feature)
  const label = t(licensed ? "edition.enterprise" : "edition.upgradeToEnterprise")
  return (
    // 模板标准：Badge 一律 size="default"，见 settings/components/setting-field.tsx
    <Badge variant="primary-light" size="default" className={className}>
      {label}
    </Badge>
  )
}

/**
 * 未授权时用预览（横幅 + 示例截图）替掉 children。action 留给视图切换器之类必须
 * 一直在的控件，放在横幅上方右侧，跟有证时它在卡头里的位置对齐。
 */
export function EditionGate({
  feature,
  title,
  shot,
  action,
  children,
}: {
  feature: LicensedFeature
  title: ReactNode
  /** 示例截图（public/locked/<shot>.<lang>.webp）。还没有截图的页面不传，只显示升级横幅 */
  shot?: LockedShot
  action?: ReactNode
  children: ReactNode
}) {
  const licensed = useFeatureLicensed(feature)
  if (licensed) return <>{children}</>
  return (
    <div className="flex w-full flex-col gap-3">
      {action ? <div className="flex flex-wrap items-center justify-end gap-2">{action}</div> : null}
      <PreviewBanner feature={feature} />
      {shot ? <PreviewSample feature={feature} title={title} shot={shot} /> : null}
    </div>
  )
}
