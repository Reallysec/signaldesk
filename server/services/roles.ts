// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { HTTPException } from 'hono/http-exception'

/**
 * 角色等级表（用户管理的纵向提权防线）。
 *
 * why 需要一张表：users.ts 的增删改停门禁只有 requireRoles('SOC_MANAGER','OPS_ADMIN')，
 * 没有「不能授予高于自身的角色」这一层。SOC_MANAGER 能建一个 OPS_ADMIN 账号登录，
 * 或把自己 PATCH 成 OPS_ADMIN，随后拿到 API Key / SSO / 许可证 / 租户全部管理面。
 *
 * CUSTOMER_USER 与 L1 同级放在最底：它不是运营梯队的一员，但让 SOC_MANAGER 能管客户账号。
 */
const ROLE_RANK: Record<string, number> = {
  CUSTOMER_USER: 0,
  L1_ANALYST: 0,
  L2_ANALYST: 1,
  L3_EXPERT: 2,
  SOC_MANAGER: 3,
  OPS_ADMIN: 4,
}

export function roleRank(role: string): number {
  return ROLE_RANK[role] ?? -1
}

/** SOC_MANAGER 及以上：能改删别人写的知识库文章等「管理面」动作 */
export function isManager(role: string): boolean {
  return roleRank(role) >= ROLE_RANK.SOC_MANAGER
}

/**
 * 操作者能否管理（建 / 改 / 停 / 删）某个角色的账号。
 * 规则：目标角色 <= 操作者等级；OPS_ADMIN 只有 OPS_ADMIN 能碰。
 */
export function canManageRole(actorRole: string, targetRole: string): boolean {
  if (targetRole === 'OPS_ADMIN') return actorRole === 'OPS_ADMIN'
  return roleRank(targetRole) <= roleRank(actorRole)
}

export function assertCanManageRole(actorRole: string, targetRole: string): void {
  if (!canManageRole(actorRole, targetRole)) {
    throw new HTTPException(403, { message: '不能操作高于自身等级的角色' })
  }
}
