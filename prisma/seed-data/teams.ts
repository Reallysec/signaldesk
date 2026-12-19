// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable no-console -- 种子脚本是 CLI 工具，进度输出走 stdout 是正确做法 */
/**
 * 扩展 SOC 团队结构 — 用户 / 用户组。
 * 让 Users 页面有 ~20 名分析师，Operations 配置可见分组层级。
 */
import type { PrismaClient, User } from '@prisma/client'
import { hash } from 'bcryptjs'
import { daysAgo, pick, rand } from './helpers'

const EXTRA_USERS = [
  { username: 'l1_zhao', email: 'zhao@signaldesk.local', name: '赵磊 (L1)', role: 'L1_ANALYST', skills: ['phishing', 'edr-triage'], dept: 'SOC L1' },
  { username: 'l1_sun', email: 'sun@signaldesk.local', name: '孙宇 (L1)', role: 'L1_ANALYST', skills: ['edr-triage', 'log-review'], dept: 'SOC L1' },
  { username: 'l1_zhou', email: 'zhou@signaldesk.local', name: '周杰 (L1)', role: 'L1_ANALYST', skills: ['malware-triage'], dept: 'SOC L1' },
  { username: 'l1_wu', email: 'wu@signaldesk.local', name: '吴斌 (L1)', role: 'L1_ANALYST', skills: ['phishing', 'log-review'], dept: 'SOC L1' },
  { username: 'l2_zheng', email: 'zheng@signaldesk.local', name: '郑欣 (L2)', role: 'L2_ANALYST', skills: ['threat-hunting', 'splunk', 'mitre-attack'], dept: 'SOC L2' },
  { username: 'l2_yang', email: 'yang@signaldesk.local', name: '杨帆 (L2)', role: 'L2_ANALYST', skills: ['malware-analysis', 'reverse-engineering'], dept: 'SOC L2' },
  { username: 'l2_huang', email: 'huang@signaldesk.local', name: '黄磊 (L2)', role: 'L2_ANALYST', skills: ['network-forensics', 'wireshark'], dept: 'SOC L2' },
  { username: 'l3_xu', email: 'xu@signaldesk.local', name: '徐云 (L3)', role: 'L3_EXPERT', skills: ['ir-leadership', 'red-team', 'forensics'], dept: 'SOC L3' },
  { username: 'l3_ma', email: 'ma@signaldesk.local', name: '马征 (L3)', role: 'L3_EXPERT', skills: ['malware-rce', 'apt-tracking', 'threat-intel'], dept: 'SOC L3' },
  { username: 'manager_zhu', email: 'zhu@signaldesk.local', name: '朱总监', role: 'SOC_MANAGER', skills: ['incident-management', 'stakeholder-comms'], dept: '安全运营部' },
  { username: 'cust_acme', email: 'acme.contact@signaldesk.local', name: 'ACME 安全负责人', role: 'CUSTOMER_USER', skills: [], dept: '客户' },
  { username: 'cust_globex', email: 'globex.contact@signaldesk.local', name: 'Globex SOC 联系人', role: 'CUSTOMER_USER', skills: [], dept: '客户' },
] as const

export async function seedExtraUsers(
  prisma: PrismaClient,
  tenantId: string
): Promise<User[]> {
  const password = await hash('Analyst@2024', 12)
  const users: User[] = []

  for (const u of EXTRA_USERS) {
    const created = await prisma.user.upsert({
      where: { tenantId_email: { tenantId, email: u.email } },
      update: {},
      create: {
        tenantId,
        username: u.username,
        email: u.email,
        password,
        name: u.name,
        role: u.role as any,
        status: 'ACTIVE',
        avatar: `/avatars/seed/${u.username}.svg`,
        // why 不再种绩效数据：这三个字段现在由工单结案实时累加/派生（见
        // services/user-metrics），种随机值会让看板显示一组永远不动的假绩效。
        maxWip: u.role.startsWith('L1') ? 8 : u.role.startsWith('L2') ? 6 : 4,
        lastLoginAt: daysAgo(rand(0, 5)),
        lastLoginIp: `10.0.${rand(0, 30)}.${rand(2, 254)}`,
        skills: u.skills.map((s) => ({ name: s, level: pick(['intermediate', 'advanced', 'expert']) })),
        specializations: [...u.skills],
        assignmentGroups: u.role === 'L1_ANALYST'
          ? ['soc-team', 'l1-triage']
          : u.role === 'L2_ANALYST'
            ? ['soc-team', 'l2-investigation']
            : u.role === 'L3_EXPERT'
              ? ['soc-team', 'l3-expert', 'incident-response']
              : u.role === 'CUSTOMER_USER'
                ? []
                : ['soc-team'],
        primaryGroup: u.role === 'L1_ANALYST'
          ? 'l1-triage'
          : u.role === 'L2_ANALYST'
            ? 'l2-investigation'
            : u.role === 'L3_EXPERT'
              ? 'l3-expert'
              : null,
      },
    })
    users.push(created)
  }

  console.log(`Created ${users.length} extra users (analysts + manager + customer)`)
  return users
}

export async function seedUserGroups(prisma: PrismaClient, tenantId: string) {
  const groups = [
    {
      name: 'l1-triage',
      type: 'ASSIGNMENT' as const,
      escalationLevel: 1,
      description: 'L1 分流组（默认接收所有 NEW 工单）',
      skills: ['triage', 'edr-alert'],
      maxWip: 30,
      permissions: ['ticket:read', 'ticket:create', 'ticket:update', 'alert:read'],
    },
    {
      name: 'l2-investigation',
      type: 'ASSIGNMENT' as const,
      escalationLevel: 2,
      description: 'L2 调查组（L1 升级后的承接组）',
      skills: ['threat-hunting', 'splunk'],
      maxWip: 20,
      permissions: ['ticket:*', 'alert:*', 'mcp:execute'],
    },
    {
      name: 'l3-expert',
      type: 'ASSIGNMENT' as const,
      escalationLevel: 3,
      description: 'L3 专家组（P1 事件直送）',
      skills: ['ir-leadership', 'forensics'],
      maxWip: 10,
      permissions: ['ticket:*', 'alert:*', 'mcp:*', 'asset:read'],
    },
    {
      name: 'incident-response',
      type: 'FUNCTIONAL' as const,
      description: '跨级别 IR 协调（重大事件抽调）',
      skills: ['ir-leadership', 'communication'],
      maxWip: 0, // 跨组协调不限 WIP
      permissions: ['ticket:read', 'ticket:update'],
    },
  ]

  for (const g of groups) {
    await prisma.userGroup.upsert({
      where: { tenantId_name: { tenantId, name: g.name } },
      update: {},
      create: {
        tenantId,
        ...g,
      },
    })
  }
  console.log(`Created ${groups.length} user groups`)
}
