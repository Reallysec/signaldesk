// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 资产页的常量：枚举文案键、徽章配色、类型图标。枚举本身引后端唯一真源（api.ts
 * 转出 server/domain/enums），这里只放前端表现。
 */
import type { ComponentType } from "react"
import {
  BoxIcon,
  CloudIcon,
  ContainerIcon,
  CpuIcon,
  DatabaseIcon,
  LayoutGridIcon,
  MonitorIcon,
  NetworkIcon,
  ServerIcon,
  ShieldIcon,
} from "lucide-react"

import type { BadgeProps } from "@/components/reui/badge"
import type { AssetCriticality, AssetStatus, AssetType } from "./api"
import { toKey } from "@/lib/utils"

export { toKey }

export const typeLabelKey = (type: string) => `asset.type${toKey(type)}`
export const critLabelKey = (crit: string) => `asset.crit${toKey(crit)}`
export const statusLabelKey = (status: string) => `asset.status${toKey(status)}`

/** 重要度是级别，用 `*-light`（同工单优先级） */
export const CRITICALITY_BADGE_VARIANT: Record<AssetCriticality, BadgeProps["variant"]> = {
  CRITICAL: "destructive-light",
  HIGH: "warning-light",
  MEDIUM: "info-light",
  LOW: "secondary",
}

/** 状态用 `*-outline`（同工单状态） */
export const STATUS_BADGE_VARIANT: Record<AssetStatus, BadgeProps["variant"]> = {
  ACTIVE: "success-outline",
  INACTIVE: "outline",
  MAINTENANCE: "warning-outline",
  DECOMMISSIONED: "secondary",
}

/** 健康条三段的颜色，跟 block 的 in stock / low stock / out of stock 一一对应 */
export const STATUS_BAR_CLASS: Record<AssetStatus, string> = {
  ACTIVE: "bg-emerald-500",
  MAINTENANCE: "bg-amber-400",
  INACTIVE: "bg-muted-foreground/40",
  DECOMMISSIONED: "bg-destructive",
}

export const TYPE_ICON: Record<AssetType, ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" }>> = {
  SERVER: ServerIcon,
  WORKSTATION: MonitorIcon,
  NETWORK_DEVICE: NetworkIcon,
  FIREWALL: ShieldIcon,
  DATABASE: DatabaseIcon,
  APPLICATION: LayoutGridIcon,
  CLOUD_RESOURCE: CloudIcon,
  CONTAINER: ContainerIcon,
  IOT_DEVICE: CpuIcon,
  OTHER: BoxIcon,
}
