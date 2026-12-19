// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable no-console -- 种子脚本是 CLI 工具，进度输出走 stdout 是正确做法 */
/**
 * 服务目录与工单模板种子（5-5）。
 *
 * 刻意同时种**对外目录项**和**内部模板**：门户的隔离（报单人只看得到
 * catalogVisible 的项）如果只种目录项，就永远验不出来 —— 界面看起来正常，
 * 而实际上过滤条件写错了也没人发现。
 */
import type { PrismaClient } from '@prisma/client'

const CATALOG = [
  {
    name: '账号异常 / 无法登录',
    description: '账号被锁、登录失败、疑似被盗用。',
    category: 'ACCOUNT',
    icon: 'key',
    catalogOrder: 1,
    defaultValues: { priority: 'P2', category: '账号安全' },
  },
  {
    name: '可疑邮件 / 钓鱼举报',
    description: '收到可疑邮件、附件或链接，需要研判。',
    category: 'PHISHING',
    icon: 'mail',
    catalogOrder: 2,
    defaultValues: { priority: 'P2', category: '钓鱼邮件' },
  },
  {
    name: '终端异常 / 疑似恶意软件',
    description: '电脑变慢、弹窗、杀毒告警、文件被加密。',
    category: 'ENDPOINT',
    icon: 'laptop',
    catalogOrder: 3,
    defaultValues: { priority: 'P2', category: '终端安全' },
  },
  {
    name: '安全事件上报',
    description: '发现疑似安全事件，需要 SOC 介入。',
    category: 'INCIDENT',
    icon: 'shield',
    catalogOrder: 4,
    defaultValues: { priority: 'P2', category: '安全事件' },
  },
  {
    name: '安全咨询 / 建议',
    description: '策略咨询、加固建议、合规问题。',
    category: 'CONSULT',
    icon: 'help',
    catalogOrder: 5,
    defaultValues: { priority: 'P4', category: '咨询' },
  },
]

/** 内部模板：分析师建单时用，绝不能出现在客户门户里 */
const INTERNAL = [
  {
    name: '内部应急响应流程',
    description: 'IR 标准流程，含取证与遏制步骤（内部）',
    category: 'IR',
    defaultValues: { priority: 'P1', category: '应急响应' },
  },
  {
    name: '漏洞修复跟进',
    description: '按 CVE 跟进修复窗口（内部）',
    category: 'VULN',
    defaultValues: { priority: 'P2', category: '漏洞管理' },
  },
]

export async function seedCatalog(prisma: PrismaClient, tenantId: string, createdById: string) {
  const existing = await prisma.ticketTemplate.count({ where: { tenantId } })
  if (existing > 0) {
    console.log(`Ticket templates already seeded (${existing}), skipped`)
    return existing
  }

  for (const c of CATALOG) {
    await prisma.ticketTemplate.create({
      data: {
        tenantId,
        name: c.name,
        description: c.description,
        category: c.category,
        defaultValues: c.defaultValues,
        icon: c.icon,
        catalogVisible: true,
        catalogOrder: c.catalogOrder,
        isActive: true,
        isShared: true,
        createdById,
        createdByName: '系统管理员',
      },
    })
  }
  for (const t of INTERNAL) {
    await prisma.ticketTemplate.create({
      data: {
        tenantId,
        name: t.name,
        description: t.description,
        category: t.category,
        defaultValues: t.defaultValues,
        catalogVisible: false,
        isActive: true,
        createdById,
        createdByName: '系统管理员',
      },
    })
  }

  console.log(`Created ${CATALOG.length} catalog items + ${INTERNAL.length} internal templates`)
  return CATALOG.length + INTERNAL.length
}
