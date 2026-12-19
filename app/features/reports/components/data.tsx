// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * /reports 概览视图的词汇表与行派生。
 *
 * 三个捐赠 block 都还在这个目录里：
 *   - `chart-15`  (operational-metrics.tsx) 三张带走势的指标卡
 *   - `chart-28`  (segmented-chart.tsx) 分段条
 *   - `solution-agents-8` (agent-scorecard.tsx + scorecard-columns.tsx) 记分卡网格
 *
 * 模板这里放的是十个演示坐席（AGENT_SCORECARDS）加七月 / 八月两套假月度数字。
 * 数据换成真实接口之后，这个文件只剩词汇表与一个派生函数。
 *
 * 模板字段与后端字段的对应，改列的人先看这张表：
 *
 *   name / avatar            -> WorkloadItem 同名
 *   team                     -> assignmentGroups[0]。列表接口不带 primaryGroup，
 *                               第一个分组是唯一能拿到的「所属团队」
 *   queue / lead             -> 删。后端没有队列与直属主管的概念
 *   handled                  -> totalTicketsHandled
 *   breached                 -> 派生：round(handled * (1 - slaComplianceRate))
 *   baseline / current       -> 删。后端没有上月对比值，不编
 *   status                   -> 按 slaComplianceRate 分档派生，见 SLA_TIERS
 *   priority / lastCoached / note -> 删。没有教练记录
 */

import type { WorkloadItem } from "@/features/team/api"
import { formatMinutes } from "@/features/automation/sla/sla-rules-panel"

type Translate = (keyOrZh: string, ...args: string[]) => string

/**
 * 平均时长的展示：formatMinutes 只在整小时 / 整天时换单位，平均值几乎不会是整数，
 * 直接喂会显示「17435 分钟」。这里先按量级取整（超过两天按天、超过两小时按小时），
 * 是显示取整，不改后端口径。
 */
export function formatAvgMinutes(minutes: number, t: Translate): string {
  const m = Math.round(minutes)
  if (m >= 2880) return formatMinutes(Math.round(m / 1440) * 1440, t)
  if (m >= 120) return formatMinutes(Math.round(m / 60) * 60, t)
  return formatMinutes(m, t)
}

/**
 * 达标率分档，只用模板四个徽章里的三个（improving 需要上月对比，后端没有）。
 * 这是派生值：后端只给 slaComplianceRate，档位阈值是这页自己定的，不是数据字段。
 */
export type ScorecardStatus = "slipping" | "uneven" | "steady"

export const SLA_TIERS = {
  /** >= 95 稳定 */
  steady: 95,
  /** 85 到 95 之间不稳，低于 85 下滑 */
  uneven: 85,
} as const

export function scorecardStatusFor(rate: number | null): ScorecardStatus {
  // 没处理过工单的人达标率是 null（见 server/services/user-metrics 的 why），
  // 不能按 0 算成下滑，按稳定处理
  if (rate === null) return "steady"
  if (rate >= SLA_TIERS.steady) return "steady"
  if (rate >= SLA_TIERS.uneven) return "uneven"
  return "slipping"
}

export interface IAgentScorecard {
  id: string
  name: string
  avatar: string | null
  role: string
  team: string
  handled: number
  /** 达标率，百分比；未处理过工单时 null */
  slaRate: number | null
  /** 派生：handled * (1 - slaRate)，四舍五入 */
  breached: number
  avgResolutionMinutes: number
  status: ScorecardStatus
}

/** 徽章档位与模板一致：destructive / warning / secondary */
export const scorecardStatusBadgeVariant: Record<
  ScorecardStatus,
  "destructive-light" | "warning-light" | "secondary"
> = {
  slipping: "destructive-light",
  uneven: "warning-light",
  steady: "secondary",
}

/** 字典缺这三个键，t(key, 中文兜底) */
export const SCORECARD_STATUS_LABEL: Record<
  ScorecardStatus,
  [key: string, zh: string]
> = {
  slipping: ["report.statusSlipping", "下滑"],
  uneven: ["report.statusUneven", "不稳"],
  steady: ["report.statusSteady", "稳定"],
}

/** 记分卡只列在岗的分析师与 SOC 主管；运维管理员与客户账号不处理工单 */
export const SCORECARD_ROLES = new Set([
  "L1_ANALYST",
  "L2_ANALYST",
  "L3_EXPERT",
  "SOC_MANAGER",
])

export function toScorecardRows(items: WorkloadItem[]): IAgentScorecard[] {
  return items
    .filter((u) => u.status === "ACTIVE" && SCORECARD_ROLES.has(u.role))
    .map((u) => ({
      id: u.id,
      name: u.name,
      avatar: u.avatar,
      role: u.role,
      team: u.assignmentGroups[0] ?? "",
      handled: u.totalTicketsHandled,
      slaRate: u.slaComplianceRate,
      breached:
        u.slaComplianceRate === null
          ? 0
          : Math.round(u.totalTicketsHandled * (1 - u.slaComplianceRate / 100)),
      avgResolutionMinutes: u.avgResolutionTimeMinutes,
      status: scorecardStatusFor(u.slaComplianceRate),
    }))
}
