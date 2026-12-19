// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable no-console -- 种子脚本是 CLI 工具，进度输出走 stdout 是正确做法 */
/**
 * 近 30 天的历史已结工单。
 *
 * why：演示库里的工单都是「正在处理」的样子，已结的只有个位数，报表的解决率曲线、
 * 坐席记分卡（seedHandlingMetrics 从已结工单反推）几乎全是 0，截图没法看。
 * 这里按真实节奏补一批已结单：分给在岗的 L1 / L2 / L3，时长按优先级落在 SLA 目标附近，
 * 约一成超了解决时限并写 SlaBreach，记分卡的达标率与「下滑」状态才有事实源。
 *
 * 可重复执行：用 customFields.seedHistory 标记，每次先删本租户旧的历史单再建。
 * 编号接在该月已有最大序号之后，并把 TicketCounter 推到不小于已用值，运行时新建工单不会撞号。
 * 文案由调用方传入（中文数据集与英文数据集各一份，演示数据不做双语切换）。
 */
import type { PrismaClient, TicketPriority, TicketSource } from '@prisma/client'
import { pick, rand } from './helpers'

export interface HistoryTemplate {
  title: string
  category: string
  subcategory: string
  priority: TicketPriority
  source: TicketSource
}

export interface HistoryText {
  created: (by: string) => string
  assigned: (to: string) => string
  resolved: string
  closed: string
}

/** 解决时长（分钟）的常规区间与 SLA 解决目标，按优先级 */
const DURATION: Record<TicketPriority, { min: number; max: number; target: number }> = {
  P1: { min: 60, max: 220, target: 240 },
  P2: { min: 120, max: 460, target: 480 },
  P3: { min: 240, max: 1400, target: 1440 },
  P4: { min: 480, max: 2800, target: 2880 },
}

const LEVEL_WEIGHT = { L1_ANALYST: 3, L2_ANALYST: 2, L3_EXPERT: 1 } as const
const LEVEL = { L1_ANALYST: 'L1', L2_ANALYST: 'L2', L3_EXPERT: 'L3' } as const

export async function seedResolvedHistory(
  prisma: PrismaClient,
  tenantId: string,
  opts: { count: number; templates: HistoryTemplate[]; text: HistoryText; creatorId: string; creatorName: string }
) {
  // 1. 清掉上一轮的历史单（SlaBreach 无级联外键，先删；评价、时间线随工单级联）
  const old = await prisma.ticket.findMany({
    where: { tenantId, customFields: { path: ['seedHistory'], equals: true } },
    select: { id: true },
  })
  const oldIds = old.map((t) => t.id)
  if (oldIds.length > 0) {
    await prisma.slaBreach.deleteMany({ where: { tenantId, ticketId: { in: oldIds } } })
    await prisma.ticket.deleteMany({ where: { tenantId, id: { in: oldIds } } })
  }

  const analysts = await prisma.user.findMany({
    where: { tenantId, isDeleted: false, status: 'ACTIVE', role: { in: ['L1_ANALYST', 'L2_ANALYST', 'L3_EXPERT'] } },
    select: { id: true, name: true, role: true, assignmentGroups: true },
  })
  if (analysts.length === 0) return 0
  const pool = analysts.flatMap((u) => Array(LEVEL_WEIGHT[u.role as keyof typeof LEVEL_WEIGHT]).fill(u) as typeof analysts)

  const slaRules = await prisma.slaRule.findMany({ where: { tenantId, isActive: true } })
  const ruleFor = (p: TicketPriority) => slaRules.find((r) => r.ticketPriority === p) ?? slaRules[0]

  // 2. 先生成、按创建时间排序，编号才随时间递增
  const now = Date.now()
  const drafts = Array.from({ length: opts.count }, () => {
    const tpl = pick(opts.templates)
    const d = DURATION[tpl.priority]
    const breached = Math.random() < 0.1
    const minutes = breached ? rand(Math.round(d.target * 1.1), Math.round(d.target * 1.6)) : rand(d.min, d.max)
    // 结案时刻至少早于现在 1 小时，创建时刻落在近 30 天
    const resolvedAt = new Date(now - rand(1, 29 * 24) * 3_600_000)
    const createdAt = new Date(resolvedAt.getTime() - minutes * 60_000)
    return { tpl, breached, minutes, createdAt, resolvedAt, assignee: pick(pool) }
  }).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())

  const nextSeq = new Map<string, number>()
  const allocate = async (at: Date) => {
    const month = `${at.getFullYear()}${String(at.getMonth() + 1).padStart(2, '0')}`
    if (!nextSeq.has(month)) {
      const rows = await prisma.ticket.findMany({
        where: { tenantId, ticketNumber: { startsWith: `TKT-${month}-` } },
        select: { ticketNumber: true },
      })
      const max = rows.reduce((m, r) => Math.max(m, Number(r.ticketNumber.split('-')[2]) || 0), 0)
      nextSeq.set(month, max)
    }
    const seq = nextSeq.get(month)! + 1
    nextSeq.set(month, seq)
    return `TKT-${month}-${String(seq).padStart(6, '0')}`
  }

  let breaches = 0
  for (const d of drafts) {
    const ticketNumber = await allocate(d.createdAt)
    const target = DURATION[d.tpl.priority].target
    const at = (mins: number) => new Date(d.createdAt.getTime() + mins * 60_000).toISOString()
    // 结案后 3 天内的停在「已解决」，更早的已关闭
    const closed = now - d.resolvedAt.getTime() > 3 * 86_400_000
    const closedAt = new Date(d.resolvedAt.getTime() + rand(30, 240) * 60_000)
    const rule = ruleFor(d.tpl.priority)
    const level = LEVEL[d.assignee.role as keyof typeof LEVEL]

    const ticket = await prisma.ticket.create({
      data: {
        tenantId,
        ticketNumber,
        title: d.tpl.title,
        description: d.tpl.title,
        source: d.tpl.source,
        priority: d.tpl.priority,
        status: closed ? 'CLOSED' : 'RESOLVED',
        category: d.tpl.category,
        subcategory: d.tpl.subcategory,
        assigneeId: d.assignee.id,
        assignmentGroup: d.assignee.assignmentGroups[0] ?? null,
        currentLevel: level,
        createdById: opts.creatorId,
        closedById: closed ? d.assignee.id : null,
        slaRuleId: rule?.id ?? null,
        slaStatus: {
          slaRuleId: rule?.id ?? '',
          slaRuleName: rule?.name ?? `${d.tpl.priority} SLA`,
          attachedAt: d.createdAt.toISOString(),
          firstResponseDue: at(Math.round(target / 16)),
          firstHandleDue: at(Math.round(target / 8)),
          resolveDue: at(target),
          closeDue: at(target * 2),
          firstResponseAt: at(Math.max(1, Math.round(d.minutes / 30))),
          firstHandleAt: at(Math.max(2, Math.round(d.minutes / 12))),
          resolvedAt: d.resolvedAt.toISOString(),
          closedAt: closed ? closedAt.toISOString() : null,
          breached: d.breached,
          breachedNodes: d.breached ? ['resolve'] : [],
          pausedAt: null,
          totalPausedMs: 0,
        },
        resolvedAt: d.resolvedAt,
        customFields: { seedHistory: true },
        createdAt: d.createdAt,
        updatedAt: closed ? closedAt : d.resolvedAt,
        timeline: {
          create: [
            { action: 'CREATED', description: opts.text.created(opts.creatorName), performedById: opts.creatorId, performedByName: opts.creatorName, createdAt: d.createdAt },
            { action: 'ASSIGNED', description: opts.text.assigned(d.assignee.name), isAutomatic: true, performedByName: 'Automation', createdAt: new Date(d.createdAt.getTime() + 60_000) },
            { action: 'STATUS_CHANGED', description: opts.text.resolved, performedById: d.assignee.id, performedByName: d.assignee.name, createdAt: d.resolvedAt },
            ...(closed
              ? [{ action: 'STATUS_CHANGED', description: opts.text.closed, performedById: d.assignee.id, performedByName: d.assignee.name, createdAt: closedAt }]
              : []),
          ],
        },
      },
    })

    if (d.breached && rule) {
      const dueAt = new Date(d.createdAt.getTime() + target * 60_000)
      await prisma.slaBreach.create({
        data: {
          tenantId,
          ticketId: ticket.id,
          ticketNumber,
          slaRuleId: rule.id,
          breachedNode: 'resolve',
          dueAt,
          breachedAt: dueAt,
          delayMinutes: d.minutes - target,
          assigneeId: d.assignee.id,
          assigneeName: d.assignee.name,
          assignmentGroup: d.assignee.assignmentGroups[0] ?? null,
          createdAt: dueAt,
        },
      })
      breaches += 1
    }
  }

  // 3. 计数器推到不小于已用序号（ON CONFLICT 路径是 seq + 1，存的就是「最后已用」）
  for (const [month, seq] of nextSeq) {
    await prisma.$executeRaw`
      INSERT INTO "TicketCounter" ("tenantId", "dateStr", "seq", "createdAt", "updatedAt")
      VALUES (${tenantId}, ${month}, ${seq}, NOW(), NOW())
      ON CONFLICT ("tenantId", "dateStr")
      DO UPDATE SET "seq" = GREATEST("TicketCounter"."seq", ${seq}), "updatedAt" = NOW()
    `
  }

  console.log(`Resolved history: ${drafts.length} tickets, ${breaches} SLA breaches`)
  return drafts.length
}

/** 中文数据集的历史单模板（标题取自 SOC 日常高频事件） */
export const HISTORY_ZH: { templates: HistoryTemplate[]; text: HistoryText } = {
  templates: [
    { title: 'VPN 账号异地登录，已确认为员工出差', category: '账号安全', subcategory: '异常登录', priority: 'P3', source: 'SIEM' },
    { title: '办公网终端检出挖矿进程，已隔离清除', category: '恶意软件', subcategory: '挖矿木马', priority: 'P2', source: 'SIEM' },
    { title: '仿冒财务通知的钓鱼邮件批量投递', category: '钓鱼攻击', subcategory: '钓鱼邮件', priority: 'P2', source: 'SIEM' },
    { title: '对外 Web 服务 SQL 注入扫描告警', category: 'Web安全', subcategory: 'SQL注入', priority: 'P3', source: 'SIEM' },
    { title: '域控账号多次密码错误触发锁定', category: '暴力破解', subcategory: 'AD', priority: 'P2', source: 'SIEM' },
    { title: '服务器外连已知 C2 地址，已封禁出口', category: '恶意通信', subcategory: 'C2回连', priority: 'P1', source: 'SIEM' },
    { title: '对象存储桶误设为公开读，已收回权限', category: '数据泄露', subcategory: '云配置错误', priority: 'P1', source: 'API' },
    { title: 'OpenSSH 高危漏洞排查与补丁确认', category: '漏洞管理', subcategory: 'CVE', priority: 'P3', source: 'MANUAL' },
    { title: '新员工堡垒机权限开通申请', category: '访问控制', subcategory: '权限申请', priority: 'P4', source: 'CUSTOMER' },
    { title: '防火墙策略变更复核', category: '网络安全', subcategory: '防火墙', priority: 'P4', source: 'MANUAL' },
    { title: 'EDR 离线终端排查', category: '终端安全', subcategory: 'EDR', priority: 'P4', source: 'API' },
    { title: '业务系统弱口令整改确认', category: '账号安全', subcategory: '弱口令', priority: 'P3', source: 'MANUAL' },
  ],
  text: {
    created: (by) => `${by} 创建工单`,
    assigned: (to) => `自动分派给 ${to}`,
    resolved: '状态变更：处理中 → 已解决',
    closed: '状态变更：已解决 → 已关闭',
  },
}
