// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// 前端角色门禁工具。真源仍在后端（requireRoles 中间件），此处仅用于隐藏无权入口、
// 避免低权用户点进去撞 403。列表类 GET 通常不门禁，只门禁增删改与管理页。
export const MANAGER_ROLES = ["SOC_MANAGER", "OPS_ADMIN"] as const

export function isManager(role?: string | null): boolean {
  return !!role && (MANAGER_ROLES as readonly string[]).includes(role)
}
