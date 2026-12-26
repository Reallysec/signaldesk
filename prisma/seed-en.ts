// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable no-console -- 种子脚本是 CLI 工具，进度输出走 stdout 是正确做法 */
/**
 * 英文演示数据集的写入器。
 *
 *   npx tsx prisma/seed-en.ts
 *
 * why 独立一个租户而不是覆盖 default-tenant：现有中文 demo 数据是可用的，
 * 覆盖掉就没法在同一个实例上同时演示两种语境；而且清库式的 seed 一旦被人在
 * 非空环境跑一次就是不可逆的损失。建一个平行租户则是纯增量，可重复执行。
 *
 * 与 prisma/seed.ts 的关系：那份负责 default-tenant，这份完全自足，两者互不读写。
 * 重复执行安全：所有写入按业务唯一键 upsert 或先删本租户的旧行再插。
 */
import { PrismaClient, type Prisma } from '@prisma/client'
import { hash } from 'bcryptjs'
import {
  TENANT_ID,
  USERS,
  USER_GROUPS,
  TICKETS,
  ALERTS,
  ASSETS,
  CATALOG,
  ARTICLES,
  PLAYBOOKS,
  ASSIGNMENT_RULES,
  AUTOMATION_RULES,
  AUDIT_EVENTS,
  NOTIFICATIONS,
  SLA_BREACHES,
} from './seed-data/en/data'
import { seedEnExtras, HISTORY_EN, CSAT_COMMENTS_EN } from './seed-data/en/extras'
import { seedResolvedHistory } from './seed-data/history'
import { seedHandlingMetrics } from './seed-data/handling-metrics'

const prisma = new PrismaClient()

const ADMIN_PASSWORD = process.env.SEED_EN_ADMIN_PASSWORD || 'Admin@2024'
const USER_PASSWORD = process.env.SEED_EN_USER_PASSWORD || 'Analyst@2024'

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000)
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000)
const daysAgo = (d: number) => hoursAgo(d * 24)

/** 工单编号用当前年月，与 TicketCounter 的 YYYYMM 口径一致 */
function ticketMonth(): string {
  const now = new Date()
  return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`
}

const SLA_RULES = [
  {
    name: 'P1 Critical SLA', ticketPriority: 'P1' as const, isDefault: true,
    business: { firstResponseMinutes: 15, firstHandleMinutes: 30, resolveMinutes: 240, closeMinutes: 480 },
    nonBusiness: { firstResponseMinutes: 30, firstHandleMinutes: 60, resolveMinutes: 480, closeMinutes: 960 },
  },
  {
    name: 'P2 High SLA', ticketPriority: 'P2' as const, isDefault: true,
    business: { firstResponseMinutes: 30, firstHandleMinutes: 60, resolveMinutes: 480, closeMinutes: 1440 },
    nonBusiness: { firstResponseMinutes: 60, firstHandleMinutes: 120, resolveMinutes: 960, closeMinutes: 2880 },
  },
  {
    name: 'P3 Medium SLA', ticketPriority: 'P3' as const, isDefault: true,
    business: { firstResponseMinutes: 60, firstHandleMinutes: 240, resolveMinutes: 1440, closeMinutes: 2880 },
    nonBusiness: { firstResponseMinutes: 120, firstHandleMinutes: 480, resolveMinutes: 2880, closeMinutes: 5760 },
  },
  {
    name: 'P4 Low SLA', ticketPriority: 'P4' as const, isDefault: true,
    business: { firstResponseMinutes: 240, firstHandleMinutes: 480, resolveMinutes: 2880, closeMinutes: 5760 },
    nonBusiness: { firstResponseMinutes: 480, firstHandleMinutes: 960, resolveMinutes: 5760, closeMinutes: 10080 },
  },
]

/**
 * 24x7 SOC 的工作日历：避免演示数据里出现「周五建单截止时间在周一」。
 * mode: '24x7' 让引擎按墙上时间计时；以前靠 00:00-23:59 近似，每天漏算 1 分钟。
 */
const BUSINESS_HOURS = {
  mode: '24x7' as const,
  workDays: [0, 1, 2, 3, 4, 5, 6],
  startTime: '00:00',
  endTime: '23:59',
  timezone: 'Europe/Berlin',
  holidays: [] as string[],
}

const ROLES = [
  { name: 'L1 Analyst', permissions: ['ticket:read', 'ticket:create', 'ticket:update', 'alert:read', 'alert:update'] },
  { name: 'L2 Analyst', permissions: ['ticket:*', 'alert:*', 'knowledge:read', 'mcp:execute'] },
  { name: 'L3 Expert', permissions: ['ticket:*', 'alert:*', 'knowledge:*', 'mcp:*', 'asset:read'] },
  { name: 'SOC Manager', permissions: ['ticket:*', 'alert:*', 'user:read', 'report:*', 'dashboard:*', 'sla:*'] },
  { name: 'Operations Administrator', permissions: ['*'] },
]

async function main() {
  console.log('Seeding English demo dataset (tenant: %s)...', TENANT_ID)

  // ---------- 租户 ----------
  const tenant = await prisma.tenant.upsert({
    where: { id: TENANT_ID },
    update: { displayName: 'Northwind Security Operations' },
    create: {
      id: TENANT_ID,
      name: 'Northwind',
      displayName: 'Northwind Security Operations',
      type: 'INTERNAL',
      status: 'ACTIVE',
      contactEmail: 'admin@northwind.demo',
    },
  })
  console.log('Tenant: %s', tenant.displayName)

  // ---------- 用户 ----------
  const adminHash = await hash(ADMIN_PASSWORD, 12)
  const userHash = await hash(USER_PASSWORD, 12)

  for (const u of USERS) {
    await prisma.user.upsert({
      where: { tenantId_email: { tenantId: TENANT_ID, email: u.email } },
      update: { name: u.name, role: u.role as never, assignmentGroups: [...u.groups], skills: [...u.skills] },
      create: {
        tenantId: TENANT_ID,
        username: u.username,
        email: u.email,
        password: u.role === 'OPS_ADMIN' ? adminHash : userHash,
        name: u.name,
        role: u.role as never,
        permissions: u.role === 'OPS_ADMIN' ? ['*'] : [],
        status: 'ACTIVE',
        assignmentGroups: [...u.groups],
        skills: [...u.skills],
        avatar: `/avatars/seed/${u.username}.svg`,
      },
    })
  }
  const users = await prisma.user.findMany({ where: { tenantId: TENANT_ID } })
  const byUsername = Object.fromEntries(users.map((u) => [u.username, u]))
  const admin = byUsername['admin']
  console.log('Users: %d', users.length)

  // ---------- 角色与用户组 ----------
  for (const r of ROLES) {
    await prisma.role.upsert({
      where: { tenantId_name: { tenantId: TENANT_ID, name: r.name } },
      update: {},
      create: { tenantId: TENANT_ID, name: r.name, permissions: r.permissions, isSystemRole: true },
    })
  }

  for (const g of USER_GROUPS) {
    await prisma.userGroup.upsert({
      where: { tenantId_name: { tenantId: TENANT_ID, name: g.name } },
      update: { description: g.description, skills: g.skills, maxWip: g.maxWip },
      create: {
        tenantId: TENANT_ID,
        name: g.name,
        description: g.description,
        type: 'ASSIGNMENT',
        escalationLevel: g.escalationLevel,
        skills: g.skills,
        maxWip: g.maxWip,
        isActive: true,
        availableForAssignment: true,
      },
    })
  }
  console.log('Roles: %d, groups: %d', ROLES.length, USER_GROUPS.length)

  // ---------- SLA 规则 ----------
  // 同名规则先清掉再建：SlaRule 没有 (tenantId, name) 唯一约束，重复执行会堆叠出
  // 多条同名规则，匹配时按 priority 取一条，界面上看到四条变八条。
  // 先删违约记录：SlaBreach.slaRuleId 有外键指向 SlaRule，反过来删会撞
  // SlaBreach_slaRuleId_fkey，第二次执行 seed 就失败。
  await prisma.slaBreach.deleteMany({ where: { tenantId: TENANT_ID } })
  await prisma.slaRule.deleteMany({ where: { tenantId: TENANT_ID } })
  const slaRuleByPriority: Record<string, string> = {}
  for (const s of SLA_RULES) {
    const created = await prisma.slaRule.create({
      data: {
        tenantId: TENANT_ID,
        name: s.name,
        ticketPriority: s.ticketPriority,
        businessHours: BUSINESS_HOURS,
        businessHoursConfig: s.business,
        nonBusinessHoursConfig: s.nonBusiness,
        isActive: true,
        isDefault: s.isDefault,
      },
    })
    slaRuleByPriority[s.ticketPriority] = created.id
  }
  console.log('SLA rules: %d', SLA_RULES.length)

  // ---------- 工单 ----------
  const month = ticketMonth()
  const ticketIdBySeq: Record<number, { id: string; number: string }> = {}

  for (const t of TICKETS) {
    const ticketNumber = `TKT-${month}-${String(t.seq).padStart(6, '0')}`
    const createdAt = daysAgo(t.createdDaysAgo)
    const assignee = t.assignee ? byUsername[t.assignee] : null
    const creator = byUsername[t.createdBy] ?? admin
    const assetIds = await resolveAssetIds(t.assetHostnames ?? [])

    const existing = await prisma.ticket.findUnique({
      where: { tenantId_ticketNumber: { tenantId: TENANT_ID, ticketNumber } },
      select: { id: true },
    })
    if (existing) {
      // 重复执行时把评论与时间线清掉重建，否则每跑一次就多一份
      await prisma.ticketComment.deleteMany({ where: { ticketId: existing.id } })
      await prisma.ticketTimeline.deleteMany({ where: { ticketId: existing.id } })
    }

    const ticket = await prisma.ticket.upsert({
      where: { tenantId_ticketNumber: { tenantId: TENANT_ID, ticketNumber } },
      update: {
        title: t.title, description: t.description, status: t.status, priority: t.priority,
        assigneeId: assignee?.id ?? null, assignmentGroup: t.group, assetIds,
        slaRuleId: slaRuleByPriority[t.priority], slaStatus: buildSlaStatus(t, createdAt),
        aiSummary: t.aiSummary ?? null, aiSummaryGeneratedAt: t.aiSummary ? hoursAgo(t.createdDaysAgo * 24 - 2) : null,
      },
      create: {
        tenantId: TENANT_ID,
        ticketNumber,
        title: t.title,
        description: t.description,
        source: t.source,
        priority: t.priority,
        status: t.status,
        category: t.category,
        subcategory: t.subcategory,
        tags: t.tags,
        assigneeId: assignee?.id ?? null,
        assignmentGroup: t.group,
        createdById: creator.id,
        closedById: t.status === 'CLOSED' ? (assignee?.id ?? admin.id) : null,
        currentLevel: t.currentLevel,
        customerName: t.customerName ?? null,
        assetIds,
        slaRuleId: slaRuleByPriority[t.priority],
        slaStatus: buildSlaStatus(t, createdAt),
        aiSummary: t.aiSummary ?? null,
        aiSummaryGeneratedAt: t.aiSummary ? hoursAgo(t.createdDaysAgo * 24 - 2) : null,
        resolvedAt: ['RESOLVED', 'CLOSED'].includes(t.status) ? hoursAgo(t.createdDaysAgo * 24 - 6) : null,
        createdAt,
      },
    })
    ticketIdBySeq[t.seq] = { id: ticket.id, number: ticketNumber }

    await prisma.ticketTimeline.create({
      data: {
        ticketId: ticket.id,
        action: 'CREATED',
        description: `Ticket created by ${creator.name}`,
        performedById: creator.id,
        performedByName: creator.name,
        createdAt,
      },
    })
    for (const ev of t.timeline ?? []) {
      const actor = byUsername[ev.by]
      await prisma.ticketTimeline.create({
        data: {
          ticketId: ticket.id,
          action: ev.action,
          description: ev.description,
          performedById: actor?.id ?? null,
          performedByName: actor?.name ?? 'Automation',
          isAutomatic: ev.automatic ?? false,
          createdAt: new Date(createdAt.getTime() + ev.hoursAfter * 3_600_000),
        },
      })
    }
    for (const c of t.comments ?? []) {
      const author = byUsername[c.author]
      await prisma.ticketComment.create({
        data: {
          ticketId: ticket.id,
          content: c.body,
          authorId: author?.id ?? null,
          authorName: author?.name ?? 'Unknown',
          isInternal: c.internal ?? false,
          createdAt: new Date(createdAt.getTime() + c.hoursAfter * 3_600_000),
        },
      })
    }
  }
  console.log('Tickets: %d (with comments and timeline)', TICKETS.length)

  // 把编号计数器推到已用的最大值之后，否则下一张新建工单会撞唯一约束
  await prisma.ticketCounter.upsert({
    where: { tenantId_dateStr: { tenantId: TENANT_ID, dateStr: month } },
    update: { seq: TICKETS.length + 1 },
    create: { tenantId: TENANT_ID, dateStr: month, seq: TICKETS.length + 1 },
  })

  // ---------- 告警 ----------
  await prisma.alert.deleteMany({ where: { tenantId: TENANT_ID } })
  for (let i = 0; i < ALERTS.length; i++) {
    const a = ALERTS[i]
    const alertTime = hoursAgo(a.hoursAgo)
    const linked = a.ticketSeq ? ticketIdBySeq[a.ticketSeq] : null
    await prisma.alert.create({
      data: {
        tenantId: TENANT_ID,
        alertId: `ALT-EN-${String(i + 1).padStart(4, '0')}`,
        externalAlertId: `${a.platform.toLowerCase()}-${100000 + i * 37}`,
        sourcePlatform: a.platform,
        title: a.title,
        description: a.description,
        severity: a.severity,
        status: a.status,
        fingerprint: fingerprint(a.ruleName, a.hostnames[0] ?? a.sourceIps[0] ?? a.usernames[0] ?? a.title),
        occurrenceCount: a.occurrenceCount,
        firstOccurrence: alertTime,
        lastOccurrence: a.occurrenceCount > 1 ? hoursAgo(Math.max(0, a.hoursAgo - 2)) : alertTime,
        ticketId: linked?.id ?? null,
        ticketNumber: linked?.number ?? null,
        ruleName: a.ruleName,
        ruleId: slug(a.ruleName),
        category: a.category,
        mitreTactics: a.mitreTactics,
        mitreTechniques: a.mitreTechniques,
        hostnames: a.hostnames,
        sourceIps: a.sourceIps,
        destIps: a.destIps,
        usernames: a.usernames,
        tags: a.tags,
        rawPayload: buildRawPayload(a),
        acknowledgedAt: ['ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'].includes(a.status)
          ? new Date(alertTime.getTime() + 900_000)
          : null,
        resolvedAt: ['RESOLVED', 'CLOSED', 'FALSE_POSITIVE'].includes(a.status)
          ? new Date(alertTime.getTime() + 7_200_000)
          : null,
        resolution: a.resolution ?? null,
        alertTime,
        receivedAt: new Date(alertTime.getTime() + 4_000),
      },
    })
  }
  console.log('Alerts: %d', ALERTS.length)

  // 工单反向记录关联告警。存 Alert.id 而不是展示用的 alertId：告警入库建单
  // （routes/alerts.ts）与工单详情查询都按 id 匹配，存 alertId 详情页就一条也查不到
  for (const t of Object.values(ticketIdBySeq)) {
    const related = await prisma.alert.findMany({
      where: { tenantId: TENANT_ID, ticketId: t.id },
      select: { id: true },
    })
    if (related.length > 0) {
      await prisma.ticket.update({
        where: { id: t.id },
        data: { relatedAlertIds: related.map((r) => r.id) },
      })
    }
  }

  // ---------- 资产 ----------
  await prisma.asset.deleteMany({ where: { tenantId: TENANT_ID } })
  for (const a of ASSETS) {
    await prisma.asset.create({
      data: {
        tenantId: TENANT_ID,
        name: a.name,
        type: a.type as never,
        criticality: a.criticality as never,
        status: a.name === 'LT-ENG-2291' ? 'MAINTENANCE' : 'ACTIVE',
        description: a.description,
        hostname: a.hostname,
        ipAddresses: a.ips,
        operatingSystem: a.os,
        osVersion: a.osVersion,
        location: a.location,
        department: a.department,
        owner: a.owner,
        tags: [a.department.toLowerCase().replace(/\s+/g, '-')],
        createdByName: 'Dana Whitfield',
      },
    })
  }
  console.log('Assets: %d', ASSETS.length)

  // 资产建好之后回填工单的 assetIds（首轮建单时资产表还是空的）
  for (const t of TICKETS) {
    if (!t.assetHostnames?.length) continue
    const ids = await resolveAssetIds(t.assetHostnames)
    if (ids.length > 0) {
      await prisma.ticket.update({ where: { id: ticketIdBySeq[t.seq].id }, data: { assetIds: ids } })
    }
  }

  // ---------- 服务目录 ----------
  await prisma.ticketTemplate.deleteMany({ where: { tenantId: TENANT_ID } })
  for (const c of CATALOG) {
    await prisma.ticketTemplate.create({
      data: {
        tenantId: TENANT_ID,
        name: c.name,
        description: c.description,
        category: c.category,
        defaultValues: { priority: c.priority, category: c.category },
        customFields: [],
        isActive: true,
        isShared: true,
        catalogVisible: true,
        catalogOrder: c.order,
        icon: c.icon,
        createdByName: 'Marisol Reyes',
      },
    })
  }
  console.log('Service catalog items: %d', CATALOG.length)

  // ---------- 知识库与剧本 ----------
  await prisma.knowledgeArticle.deleteMany({ where: { tenantId: TENANT_ID } })
  for (const a of ARTICLES) {
    await prisma.knowledgeArticle.create({
      data: {
        tenantId: TENANT_ID,
        title: a.title,
        summary: a.summary,
        content: a.content,
        status: 'PUBLISHED',
        category: a.category,
        tags: a.tags,
        createdByName: 'Rafael Castellanos',
        updatedByName: 'Rafael Castellanos',
        viewCount: 40 + Math.floor(Math.random() * 200),
        helpfulCount: 5 + Math.floor(Math.random() * 30),
        version: 1,
      },
    })
  }

  await prisma.playbook.deleteMany({ where: { tenantId: TENANT_ID } })
  for (const p of PLAYBOOKS) {
    await prisma.playbook.create({
      data: {
        tenantId: TENANT_ID,
        title: p.title,
        description: p.description,
        status: 'PUBLISHED',
        steps: p.steps,
        ticketCategories: p.categories,
        tags: p.tags,
        estimatedDuration: p.duration,
        createdByName: 'Rafael Castellanos',
        usageCount: 3 + Math.floor(Math.random() * 15),
        lastUsedAt: daysAgo(Math.floor(Math.random() * 10) + 1),
        version: 1,
      },
    })
  }
  console.log('Articles: %d, playbooks: %d', ARTICLES.length, PLAYBOOKS.length)

  // ---------- 派工与自动化规则 ----------
  await prisma.assignmentRule.deleteMany({ where: { tenantId: TENANT_ID } })
  for (const r of ASSIGNMENT_RULES) {
    await prisma.assignmentRule.create({
      data: {
        tenantId: TENANT_ID,
        name: r.name,
        description: r.description,
        isActive: true,
        priority: r.priority,
        conditions: r.conditions,
        strategy: r.strategy as never,
        targetGroup: r.targetGroup,
        fallbackGroups: r.fallbackGroups,
        skillRequirements: r.skills,
        isDefault: (r as { isDefault?: boolean }).isDefault ?? false,
      },
    })
  }

  await prisma.automationRule.deleteMany({ where: { tenantId: TENANT_ID } })
  for (const r of AUTOMATION_RULES) {
    await prisma.automationRule.create({
      data: {
        tenantId: TENANT_ID,
        name: r.name,
        description: r.description,
        status: r.status as never,
        trigger: r.trigger as never,
        triggerConfig: r.triggerConfig,
        conditions: r.conditions,
        actions: r.actions,
        priority: r.priority,
        createdByName: 'Marisol Reyes',
        executionCount: r.executionCount,
        successCount: r.successCount,
        failureCount: r.failureCount,
        lastExecutedAt: r.executionCount > 0 ? hoursAgo(Math.floor(Math.random() * 48) + 1) : null,
      },
    })
  }
  console.log('Assignment rules: %d, automation rules: %d', ASSIGNMENT_RULES.length, AUTOMATION_RULES.length)

  // ---------- SLA 违约 ----------
  await prisma.slaBreach.deleteMany({ where: { tenantId: TENANT_ID } })
  for (const b of SLA_BREACHES) {
    const t = TICKETS.find((x) => x.seq === b.ticketSeq)!
    const ref = ticketIdBySeq[b.ticketSeq]
    const assignee = t.assignee ? byUsername[t.assignee] : null
    const breachedAt = hoursAgo(b.hoursAgo)
    await prisma.slaBreach.create({
      data: {
        tenantId: TENANT_ID,
        ticketId: ref.id,
        ticketNumber: ref.number,
        slaRuleId: slaRuleByPriority[t.priority],
        breachedNode: b.node,
        dueAt: new Date(breachedAt.getTime() - b.delayMinutes * 60_000),
        breachedAt,
        delayMinutes: b.delayMinutes,
        assigneeId: assignee?.id ?? null,
        assigneeName: assignee?.name ?? null,
        assignmentGroup: t.group,
        escalated: b.escalated,
        escalatedAt: b.escalated ? new Date(breachedAt.getTime() + 300_000) : null,
        escalationTarget: b.escalationTarget ?? null,
      },
    })
  }
  console.log('SLA breaches: %d', SLA_BREACHES.length)

  // ---------- 审计日志 ----------
  // AuditLog 只追加（触发器拒绝 DELETE）。演示数据重灌要清掉旧的示例审计，
  // 在单个事务里临时关掉触发器 —— 需要超级用户（compose 里的 signaldesk 就是）。
  await prisma.$transaction([
    prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'),
    prisma.auditLog.deleteMany({ where: { tenantId: TENANT_ID } }),
  ])
  for (const e of AUDIT_EVENTS) {
    const actor = e.user ? byUsername[e.user] : null
    await prisma.auditLog.create({
      data: {
        tenantId: TENANT_ID,
        userId: actor?.id ?? null,
        userName: actor?.name ?? 'System',
        type: e.type,
        action: e.action,
        description: e.action,
        severity: e.severity as never,
        resourceType: e.resourceType,
        resourceName: (e as { resourceName?: string }).resourceName ?? null,
        ipAddress: e.ip,
        success: (e as { success?: boolean }).success ?? true,
        errorMessage: (e as { error?: string }).error ?? null,
        createdAt: minutesAgo(e.minutesAgo),
      },
    })
  }
  console.log('Audit events: %d', AUDIT_EVENTS.length)

  // ---------- 站内通知（发给管理员，让通知中心有内容） ----------
  await prisma.notification.deleteMany({ where: { tenantId: TENANT_ID } })
  for (const n of NOTIFICATIONS) {
    const ref = n.ticketSeq ? ticketIdBySeq[n.ticketSeq] : null
    await prisma.notification.create({
      data: {
        tenantId: TENANT_ID,
        userId: admin.id,
        type: n.type as never,
        title: n.title,
        message: n.message,
        priority: n.priority as never,
        entityType: ref ? 'Ticket' : null,
        entityId: ref?.id ?? null,
        entityNumber: ref?.number ?? null,
        actionUrl: ref ? `/tickets/${ref.id}` : null,
        channels: ['IN_APP'],
        isRead: n.read,
        readAt: n.read ? minutesAgo(n.minutesAgo - 5) : null,
        createdAt: minutesAgo(n.minutesAgo),
      },
    })
  }
  console.log('Notifications: %d', NOTIFICATIONS.length)

  // ---------- 问题 / 变更 / 审批 / AI / 集成 / 报表 ----------
  await seedEnExtras(prisma, {
    tenantId: TENANT_ID,
    admin,
    ticketIds: TICKETS.map((t) => ticketIdBySeq[t.seq].id),
  })

  // ---------- 历史已结单 + 处理人绩效 / CSAT（报表与记分卡的事实源） ----------
  await seedResolvedHistory(prisma, TENANT_ID, { count: 30, ...HISTORY_EN, creatorId: admin.id, creatorName: admin.name })
  await seedHandlingMetrics(prisma, TENANT_ID, CSAT_COMMENTS_EN)

  console.log('\nEnglish demo dataset ready.')
  console.log('  Tenant     : Northwind Security Operations')
  console.log('  Admin      : admin@northwind.demo / %s', ADMIN_PASSWORD)
  console.log('  Analyst    : iyer@northwind.demo / %s', USER_PASSWORD)
  console.log('  Portal user: security@contoso-retail.demo / %s', USER_PASSWORD)
}

// ============================================================
// 辅助
// ============================================================

async function resolveAssetIds(hostnames: string[]): Promise<string[]> {
  if (hostnames.length === 0) return []
  const rows = await prisma.asset.findMany({
    where: { tenantId: TENANT_ID, hostname: { in: hostnames } },
    select: { id: true },
  })
  return rows.map((r) => r.id)
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

function fingerprint(ruleName: string, entity: string): string {
  return `${slug(ruleName)}::${slug(entity)}`
}

/**
 * 构造各平台的 rawPayload。结构对齐真实平台，让「原始日志」页签有可看的内容：
 * Wazuh 是 rule/agent/data/decoder，Splunk 是 _raw + 索引字段，ELK 是 ECS 字段。
 */
function buildRawPayload(a: (typeof ALERTS)[number]): Prisma.InputJsonObject {
  const host = a.hostnames[0] ?? 'unknown'
  const src = a.sourceIps[0] ?? '0.0.0.0'
  const dst = a.destIps[0] ?? ''
  const user = a.usernames[0] ?? '-'
  const ts = hoursAgo(a.hoursAgo).toISOString()

  if (a.platform === 'WAZUH') {
    const level: Record<string, number> = { CRITICAL: 14, HIGH: 12, MEDIUM: 8, LOW: 5, INFO: 3 }
    return {
      rule: { id: 100000 + a.title.length, level: level[a.severity], description: a.ruleName, mitre: { id: a.mitreTechniques, tactic: a.mitreTactics }, groups: ['security_event', a.category.toLowerCase().replace(/\s+/g, '_')] },
      agent: { id: '007', name: host, ip: src },
      manager: { name: 'nw-wazuh-mgr-01' },
      decoder: { name: 'json' },
      data: { srcip: src, dstip: dst, srcuser: user, occurrences: a.occurrenceCount },
      timestamp: ts,
    }
  }

  if (a.platform === 'SPLUNK') {
    return {
      _raw: `${ts} src_ip=${src} dest_ip=${dst} user=${user} host=${host} signature="${a.ruleName}" severity=${a.severity} count=${a.occurrenceCount}`,
      _time: ts,
      index: 'security',
      sourcetype: 'nw:detection',
      source: 'saved_search',
      host,
      search_name: a.ruleName,
      result_count: a.occurrenceCount,
    }
  }

  if (a.platform === 'ELK') {
    return {
      '@timestamp': ts,
      event: { kind: 'alert', category: [a.category.toLowerCase()], severity: a.severity, risk_score: a.severity === 'CRITICAL' ? 95 : a.severity === 'HIGH' ? 73 : 45 },
      rule: { name: a.ruleName, id: slug(a.ruleName) },
      host: { hostname: host, ip: [src] },
      source: { ip: src },
      destination: dst ? { ip: dst } : undefined,
      user: { name: user },
      threat: { tactic: { id: a.mitreTactics }, technique: { id: a.mitreTechniques } },
    }
  }

  return {
    vendor: 'northwind-cloud-posture',
    detected_at: ts,
    finding: { title: a.title, severity: a.severity, category: a.category },
    resource: { hostname: host || null, principal: user },
    occurrences: a.occurrenceCount,
  }
}

/**
 * 生成一份与工单状态自洽的 slaStatus。演示数据如果 SLA 面板和状态对不上
 * （已解决的单还挂着未完成的首响节点），第一眼就露馅。
 */
function buildSlaStatus(t: (typeof TICKETS)[number], createdAt: Date) {
  const target = { P1: [15, 30, 240], P2: [30, 60, 480], P3: [60, 240, 1440], P4: [240, 480, 2880] }[t.priority]
  const at = (mins: number) => new Date(createdAt.getTime() + mins * 60_000).toISOString()
  const fromNow = (mins: number) => new Date(Date.now() + mins * 60_000).toISOString()

  const responded = t.status !== 'NEW'
  const handled = ['IN_PROGRESS', 'PENDING', 'RESOLVED', 'CLOSED', 'REOPENED'].includes(t.status)
  const resolved = ['RESOLVED', 'CLOSED'].includes(t.status)
  const breachNodes = SLA_BREACHES.filter((b) => b.ticketSeq === t.seq).map((b) => b.node)
  const breached = breachNodes.length > 0

  /**
   * 未完成节点的截止时间要落在**将来**，否则演示数据里几乎每张开着的工单都是
   * 「SLA overdue」：截止时间从 createdAt 加固定分钟算，而工单本身设定成几天前建的，
   * 一算就全过期，列表整片飘红，看不出 SLA 到底在表达什么。
   *
   * 规则：该节点已完成就用真实的完成时刻推算；未完成且不在 SLA_BREACHES 里的，
   * 把截止时间推到当前时间之后，读起来是「还在处理，剩余 X」。
   */
  const due = (node: string, mins: number, done: boolean) => {
    if (done || breachNodes.includes(node)) return at(mins)
    return fromNow(Math.round(mins * 0.35) + 20)
  }

  return {
    slaRuleId: '',
    slaRuleName: `${t.priority} SLA`,
    attachedAt: createdAt.toISOString(),
    firstResponseDue: due('firstResponse', target[0], responded),
    firstHandleDue: due('firstHandle', target[1], handled),
    resolveDue: due('resolve', target[2], resolved),
    closeDue: due('close', target[2] * 2, t.status === 'CLOSED'),
    firstResponseAt: responded ? at(Math.round(target[0] * (breachNodes.includes('firstResponse') ? 1.6 : 0.5))) : null,
    firstHandleAt: handled ? at(Math.round(target[1] * (breachNodes.includes('firstHandle') ? 1.5 : 0.7))) : null,
    resolvedAt: resolved ? at(Math.round(target[2] * 0.8)) : null,
    closedAt: t.status === 'CLOSED' ? at(Math.round(target[2] * 1.2)) : null,
    breached,
    breachedNodes: breachNodes,
    pausedAt: t.status === 'PENDING' ? new Date(Date.now() - 20 * 3_600_000).toISOString() : null,
    totalPausedMs: 0,
  }
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
