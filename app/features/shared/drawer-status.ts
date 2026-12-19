// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 抽屉上的状态。列表行由父组件按当前查询结果现取，刷新后就是新状态。
 * 详情查询在抽屉关上后仍留着缓存，再打开时可能比列表旧。两边都有时用列表，
 * 避免徽章和可转菜单停在上一次打开时的状态，下一次转换被后端拒绝。
 */
export function drawerLiveStatus<T extends string>(
  detailStatus?: T | null,
  listStatus?: T | null,
): T | undefined {
  return listStatus ?? detailStatus ?? undefined
}
