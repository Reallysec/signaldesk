// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 值班界面的展示小工具：轮换描述、时长、状态徽章色。纯函数，组件只管排版。
 */
import type { HandoverStatus, HandoverSummary, OnCallLayer, PageStatus } from "./api"

type Translate = (key: string, ...args: string[]) => string

/** 「每天 08:00 交接」「每周一 09:00 交接」「每 12 小时（自 08:00 起）」 */
export function describeRotation(layer: OnCallLayer, t: Translate): string {
  const r = layer.rotation
  if (r.type === "DAILY") return t("oncall.rotation.dailyAt", r.handoffTime)
  if (r.type === "WEEKLY") return t("oncall.rotation.weeklyAt", t(`oncall.weekday.${r.handoffWeekday ?? 1}`), r.handoffTime)
  return t("oncall.rotation.customAt", String(r.shiftHours ?? 24), r.handoffTime)
}

/** 层级名：1 = 一线、2 = 二线 … */
export function levelLabel(level: number, t: Translate): string {
  return t(`oncall.level.${Math.min(Math.max(level, 1), 5)}`)
}

export function formatSeconds(sec: number | null | undefined, t: Translate): string {
  if (sec === null || sec === undefined) return "—"
  if (sec < 60) return t("oncall.duration.s", String(sec))
  const m = Math.floor(sec / 60)
  if (m < 60) return t("oncall.duration.ms", String(m), String(sec % 60))
  return t("oncall.duration.hm", String(Math.floor(m / 60)), String(m % 60))
}

/**
 * 交接单所属值班表的显示名：优先用后端带回的名字（值班表是软删的，删了也查得到），
 * 删了的标「已删除」；连名字都没有（彻底删掉）就给通用文案，不显示「—」
 */
export function handoverScheduleLabel(
  h: Pick<HandoverSummary, "scheduleId" | "scheduleName" | "scheduleDeleted">,
  live: Map<string, string>,
  t: Translate
): string {
  const name = h.scheduleName ?? live.get(h.scheduleId) ?? null
  if (!name) return t("oncall.handover.deletedSchedule")
  return h.scheduleDeleted && !live.has(h.scheduleId) ? t("oncall.handover.deletedScheduleNamed", name) : name
}

/** 日历里「已过去」的比例（0..1）：从窗口起点到此刻，用来给今天已过去的部分盖一层灰 */
export function pastFraction(nowMs: number, startMs: number, spanMs: number): number {
  if (spanMs <= 0) return 0
  return Math.min(Math.max((nowMs - startMs) / spanMs, 0), 1)
}

export const PAGE_STATUS_VARIANT: Record<PageStatus, "destructive-light" | "success-light" | "secondary" | "warning-light" | "outline"> = {
  OPEN: "destructive-light",
  ACKED: "success-light",
  RESOLVED: "secondary",
  EXHAUSTED: "warning-light",
  CANCELLED: "outline",
}

export const HANDOVER_STATUS_VARIANT: Record<HandoverStatus, "warning-light" | "info-light" | "success-light"> = {
  OPEN: "warning-light",
  SUBMITTED: "info-light",
  ACCEPTED: "success-light",
}

/** 呼叫的 stage 100 是「值班主管」那一站（server/services/oncall/paging.ts MANAGER_STAGE） */
export const MANAGER_STAGE = 100
