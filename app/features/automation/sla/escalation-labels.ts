// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 升级策略的界面文案拼装（纯函数）：规则抽屉与工单时间线共用。
 * 时间线里服务端写的 description 是中文，这里按 metadata 重新拼一遍，英文界面才不露中文。
 */

type Translate = (key: string, ...args: string[]) => string

/** 「未认领超过 15 分钟」/「解决时限已用 75%」 */
export function describeTrigger(
  step: { trigger?: unknown; afterMinutes?: unknown; slaNode?: unknown; percent?: unknown },
  t: Translate
): string {
  if (step.trigger === "SLA_PERCENT") {
    const node = String(step.slaNode ?? "")
    return t("slaEsc.summaryPercent", t(`slaEsc.node.${node}`, node), String(step.percent ?? ""))
  }
  return t(`slaEsc.summary.${String(step.trigger)}`, String(step.afterMinutes ?? ""))
}

/**
 * 时间线 SLA_ESCALATED 记录的一句话摘要；metadata 不像升级记录（老数据 / 手工写入）时返回 null，
 * 调用方回落到服务端 description。
 */
export function describeEscalationEvent(metadata: Record<string, unknown> | null | undefined, t: Translate): string | null {
  if (!metadata || typeof metadata.trigger !== "string") return null
  const parts: string[] = []
  const name = typeof metadata.stepName === "string" && metadata.stepName ? metadata.stepName : null
  const trigger = describeTrigger(metadata, t)
  parts.push(name ? t("slaEsc.tl.headNamed", name, trigger) : trigger)
  if (metadata.toLevel && metadata.toLevel !== metadata.fromLevel) {
    parts.push(t("slaEsc.tl.level", String(metadata.fromLevel), String(metadata.toLevel)))
  }
  if (metadata.toPriority) {
    parts.push(t("slaEsc.tl.priority", String(metadata.fromPriority), String(metadata.toPriority)))
  }
  const moved = describeOwnershipMove(metadata, t)
  if (moved) {
    parts.push(...moved)
  } else {
    // 老记录没有 fromAssigneeId：只记了转入组和新负责人名
    if (metadata.toGroup && metadata.toGroup !== metadata.fromGroup) {
      parts.push(t("slaEsc.tl.group", String(metadata.toGroup)))
    }
    if (typeof metadata.toAssigneeName === "string" && metadata.toAssigneeName) {
      parts.push(t("slaEsc.tl.assignee", metadata.toAssigneeName))
    }
  }
  return parts.join(t("slaEsc.tl.sep"))
}

/**
 * 转派记录（server/services/ownership-change.ts 的 ownershipMetadata）的「负责人 A → B」「负责组 X → Y」。
 * metadata 不带 fromAssigneeId / toAssigneeId 两个键（老记录、非转派记录）时返回 null，调用方回落到服务端 description。
 */
export function describeOwnershipMove(metadata: Record<string, unknown> | null | undefined, t: Translate): string[] | null {
  if (!metadata || !("fromAssigneeId" in metadata) || !("toAssigneeId" in metadata)) return null
  const person = (id: unknown, name: unknown) =>
    !id ? t("detail.tl.owner.nobody") : typeof name === "string" && name ? name : t("detail.tl.owner.unknownUser")
  const group = (g: unknown) => (typeof g === "string" && g ? g : t("detail.tl.owner.noGroup"))
  const parts: string[] = []
  if ((metadata.fromAssigneeId ?? null) !== (metadata.toAssigneeId ?? null)) {
    parts.push(
      t(
        "detail.tl.owner.assignee",
        person(metadata.fromAssigneeId, metadata.fromAssigneeName),
        person(metadata.toAssigneeId, metadata.toAssigneeName)
      )
    )
  }
  if ((metadata.fromGroup || null) !== (metadata.toGroup || null)) {
    parts.push(t("detail.tl.owner.group", group(metadata.fromGroup), group(metadata.toGroup)))
  }
  return parts
}

/** 兜底原因的界面文案；未知原因原样显示 */
export function fallbackReasonLabel(reason: unknown, t: Translate): string | null {
  if (typeof reason !== "string" || !reason) return null
  return t(`slaEsc.fallback.${reason}`, reason)
}
