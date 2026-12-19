// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `solution-users-1`.
 * Source: https://reui.io/r/base-nova/solution-users-1.json (components/data.tsx)
 * Preview: https://reui.io/preview/base/solution-users-1
 *
 * 模板这里放的是十五个演示成员（MEMBERS 常量）加它自己那套词汇（Owner / Admin、
 * Tier 1 … Quality）。数据换成 GET /api/users 的真实行之后，这个文件只剩词汇表：
 * 角色顺序、状态顺序、分组徽章配色。
 *
 * 模板字段与后端字段的对应，改列的人先看这张表：
 *
 *   name / email / avatar  -> 同名
 *   title（职位）          -> username。后端没有职位字段，用户名是唯一能区分同名
 *                             同角色两个人的列
 *   role                   -> role，六个 SOC 角色，按权限从高到低排
 *   scope（Access）        -> 删。后端没有独立于角色的权限范围，角色列已经按权限排序
 *   teams                  -> assignmentGroups，成员关系的唯一真源是这个字段
 *   status                 -> status，四个值
 *   openTickets / overdue  -> currentWip / maxWip，在手量按工单表实算
 *   auth / twoFactor       -> 本地密码 + totpEnabled，没有 SSO
 *   lastActive             -> lastLoginAt
 *   seat / provisioning    -> 删。没有席位数，页头改成成员总数与活跃数
 */

import type { UserRole, UserStatus } from "../api"

/** 权限从高到低。角色列按这个顺序排，而不是按字母 */
export const ROLE_ORDER: UserRole[] = [
  "OPS_ADMIN",
  "SOC_MANAGER",
  "L3_EXPERT",
  "L2_ANALYST",
  "L1_ANALYST",
  "CUSTOMER_USER",
]

export const STATUS_ORDER: UserStatus[] = [
  "ACTIVE",
  "INACTIVE",
  "ON_LEAVE",
  "SUSPENDED",
]

/** 旧页字典里角色与状态的键，两套徽章都从这里查 */
export const ROLE_LABEL_KEY: Record<UserRole, string> = {
  OPS_ADMIN: "users.roleOpsAdmin",
  SOC_MANAGER: "users.roleSocManager",
  L3_EXPERT: "users.roleL3Expert",
  L2_ANALYST: "users.roleL2Analyst",
  L1_ANALYST: "users.roleL1Analyst",
  CUSTOMER_USER: "users.roleCustomerUser",
}

export const STATUS_LABEL_KEY: Record<UserStatus, string> = {
  ACTIVE: "users.statusActive",
  INACTIVE: "users.statusInactive",
  ON_LEAVE: "users.statusOnLeave",
  SUSPENDED: "users.statusSuspended",
}

/**
 * 分组徽章的色板，模板那八个 team 各占一色。分组名是运营自己建的，没有闭合
 * 词汇表，所以按名字哈希到色板上：同一个组在网格、筛选菜单、详情面板里永远
 * 同一个颜色，颜色本身不带含义。
 */
const GROUP_BADGE_CLASSES = [
  "border-blue-200 bg-blue-100 text-blue-700 dark:border-blue-500/25 dark:bg-blue-950/50 dark:text-blue-300",
  "border-indigo-200 bg-indigo-100 text-indigo-700 dark:border-indigo-500/25 dark:bg-indigo-950/50 dark:text-indigo-300",
  "border-cyan-200 bg-cyan-100 text-cyan-700 dark:border-cyan-500/25 dark:bg-cyan-950/50 dark:text-cyan-300",
  "border-emerald-200 bg-emerald-100 text-emerald-700 dark:border-emerald-500/25 dark:bg-emerald-950/50 dark:text-emerald-300",
  "border-sky-200 bg-sky-100 text-sky-700 dark:border-sky-500/25 dark:bg-sky-950/50 dark:text-sky-300",
  "border-violet-200 bg-violet-100 text-violet-700 dark:border-violet-500/25 dark:bg-violet-950/50 dark:text-violet-300",
  "border-amber-200 bg-amber-100 text-amber-700 dark:border-amber-500/25 dark:bg-amber-950/50 dark:text-amber-300",
  "border-rose-200 bg-rose-100 text-rose-700 dark:border-rose-500/25 dark:bg-rose-950/50 dark:text-rose-300",
]

export function groupBadgeClass(name: string): string {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return GROUP_BADGE_CLASSES[hash % GROUP_BADGE_CLASSES.length]
}

export function initials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .map((part) => part[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase()
}

