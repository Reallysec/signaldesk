// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable no-console -- 种子脚本是 CLI 工具，进度输出走 stdout 是正确做法 */
import { PrismaClient } from '@prisma/client'
import { hash } from 'bcryptjs'
import { serverLang, serverTimezone } from '../server/lib/locale'
import { seedExtraUsers, seedUserGroups } from './seed-data/teams'
import { seedAlerts, linkAlertsToTickets } from './seed-data/alerts'
import { seedAssets, linkTicketsToAssets } from './seed-data/assets'
import { seedCatalog } from './seed-data/catalog'
import { seedRealCveTickets, enrichExistingTickets, expandCommentsAndTimeline } from './seed-data/tickets-enrich'
import {
  seedAuditLogs,
  seedAIConfigs,
  seedIntegrations,
  seedAssignmentRules,
  seedAutomationRules,
} from './seed-data/operations'
import { seedNotifications, seedSlaBreaches, seedReports } from './seed-data/notifications'
import { seedHandlingMetrics } from './seed-data/handling-metrics'
import { seedResolvedHistory, HISTORY_ZH } from './seed-data/history'
import {
  seedKnowledge,
  seedPlaybooks,
  seedItsm,
  seedApprovals,
} from './seed-data/knowledge-itsm'

const prisma = new PrismaClient()

/**
 * 种子文案的语言 —— 跟 DEFAULT_LOCALE 走（server/lib/locale.ts 是唯一判定处）。
 *
 * why 要管：角色名、SLA 规则名、管理员显示名是**每个安装都会落库**的行，不受
 * SEED_SAMPLES 约束。写死中文的话，海外客户装完打开用户管理看到的就是
 * 「L1 分析师 / 运维管理员」，而且这些是业务数据，改起来得逐条改库。
 */
const L = <T,>(zh: T, en: T): T => (serverLang() === 'en' ? en : zh)

const IS_PROD = process.env.NODE_ENV === 'production'
const SEED_SAMPLES = process.env.SEED_SAMPLES === '1' || !IS_PROD
// Allow operator to override the admin email at first boot.
const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL || 'signaldesk@reallysec.com'

function resolveAdminPassword(): string {
  const envPw = process.env.SEED_ADMIN_PASSWORD
  if (envPw && envPw.length >= 10) return envPw
  if (IS_PROD) {
    throw new Error(
      'SEED_ADMIN_PASSWORD is required in production (minimum 10 characters). Refusing to seed a well-known default.'
    )
  }
  console.warn(
    'SEED_ADMIN_PASSWORD not set — using dev default "Admin@2024". Do NOT run this seed against a production DB.'
  )
  return 'Admin@2024'
}

async function main() {
  console.log(`Seeding database (env=${process.env.NODE_ENV || 'development'}, samples=${SEED_SAMPLES})...`)

  // 1. 创建默认租户
  const tenant = await prisma.tenant.upsert({
    where: { id: 'default-tenant' },
    update: {},
    create: {
      id: 'default-tenant',
      name: 'SignalDesk',
      displayName: 'SignalDesk SOC',
      type: 'INTERNAL',
      status: 'ACTIVE',
      contactEmail: ADMIN_EMAIL,
    },
  })

  console.log(`Tenant: ${tenant.name}`)

  // 2. 创建默认管理员（生产要求通过 SEED_ADMIN_PASSWORD 提供强密码）
  const adminPassword = await hash(resolveAdminPassword(), 12)
  const admin = await prisma.user.upsert({
    where: { tenantId_email: { tenantId: tenant.id, email: ADMIN_EMAIL } },
    update: {},
    create: {
      tenantId: tenant.id,
      username: 'admin',
      email: ADMIN_EMAIL,
      password: adminPassword,
      name: L('系统管理员', 'System Administrator'),
      role: 'OPS_ADMIN',
      permissions: ['*'],
      status: 'ACTIVE',
      // 演示头像：DiceBear notionists（CC0，手绘风），public/avatars/seed/<username>.svg
      avatar: '/avatars/seed/admin.svg',
    },
  })

  console.log(`Admin: ${admin.email}`)

  // 3. 创建示例分析师（仅 dev / 显式开启 SEED_SAMPLES）
  if (SEED_SAMPLES) {
    const analystPassword = await hash('Analyst@2024', 12)
    const analysts = [
      // 用户名/邮箱不翻 —— 它们是文档里写死的测试账号，翻了登录不上
      { username: 'l1_zhang', email: 'zhang@signaldesk.local', name: L('张明 (L1)', 'Ming Zhang (L1)'), role: 'L1_ANALYST' as const },
      { username: 'l1_li', email: 'li@signaldesk.local', name: L('李华 (L1)', 'Hua Li (L1)'), role: 'L1_ANALYST' as const },
      { username: 'l2_wang', email: 'wang@signaldesk.local', name: L('王伟 (L2)', 'Wei Wang (L2)'), role: 'L2_ANALYST' as const },
      { username: 'l3_chen', email: 'chen@signaldesk.local', name: L('陈安 (L3)', 'An Chen (L3)'), role: 'L3_EXPERT' as const },
      { username: 'manager_liu', email: 'liu@signaldesk.local', name: L('刘经理', 'Manager Liu'), role: 'SOC_MANAGER' as const },
    ]

    for (const a of analysts) {
      await prisma.user.upsert({
        where: { tenantId_email: { tenantId: tenant.id, email: a.email } },
        update: {},
        create: {
          tenantId: tenant.id,
          username: a.username,
          email: a.email,
          password: analystPassword,
          name: a.name,
          role: a.role,
          status: 'ACTIVE',
          assignmentGroups: ['soc-team'],
          avatar: `/avatars/seed/${a.username}.svg`,
        },
      })
    }

    console.log(`Created ${analysts.length} analysts`)
  } else {
    console.log('Skipping sample analysts in production')
  }

  // 4. 创建默认角色
  const roles = [
    { name: L('L1 分析师', 'L1 Analyst'), permissions: ['ticket:read', 'ticket:create', 'ticket:update', 'alert:read', 'alert:update'] },
    { name: L('L2 分析师', 'L2 Analyst'), permissions: ['ticket:*', 'alert:*', 'knowledge:read', 'mcp:execute'] },
    { name: L('L3 专家', 'L3 Expert'), permissions: ['ticket:*', 'alert:*', 'knowledge:*', 'mcp:*', 'asset:read'] },
    { name: L('SOC 经理', 'SOC Manager'), permissions: ['ticket:*', 'alert:*', 'user:read', 'report:*', 'dashboard:*', 'sla:*'] },
    { name: L('运维管理员', 'Operations Administrator'), permissions: ['*'] },
  ]

  for (const r of roles) {
    await prisma.role.upsert({
      where: { tenantId_name: { tenantId: tenant.id, name: r.name } },
      update: {},
      create: {
        tenantId: tenant.id,
        name: r.name,
        permissions: r.permissions,
        isSystemRole: true,
      },
    })
  }

  console.log(`Created ${roles.length} roles`)

  // 5. 创建示例 SLA 规则
  const slaRules = [
    {
      name: L('P1 紧急 SLA', 'P1 Critical SLA'),
      ticketPriority: 'P1' as const,
      businessHoursConfig: { firstResponseMinutes: 15, firstHandleMinutes: 30, resolveMinutes: 240, closeMinutes: 480 },
      nonBusinessHoursConfig: { firstResponseMinutes: 30, firstHandleMinutes: 60, resolveMinutes: 480, closeMinutes: 960 },
    },
    {
      name: L('P2 高优先级 SLA', 'P2 High SLA'),
      ticketPriority: 'P2' as const,
      businessHoursConfig: { firstResponseMinutes: 30, firstHandleMinutes: 60, resolveMinutes: 480, closeMinutes: 1440 },
      nonBusinessHoursConfig: { firstResponseMinutes: 60, firstHandleMinutes: 120, resolveMinutes: 960, closeMinutes: 2880 },
    },
    {
      name: L('P3 中优先级 SLA', 'P3 Medium SLA'),
      ticketPriority: 'P3' as const,
      businessHoursConfig: { firstResponseMinutes: 60, firstHandleMinutes: 240, resolveMinutes: 1440, closeMinutes: 2880 },
      nonBusinessHoursConfig: { firstResponseMinutes: 120, firstHandleMinutes: 480, resolveMinutes: 2880, closeMinutes: 5760 },
    },
    {
      name: L('P4 低优先级 SLA', 'P4 Low SLA'),
      ticketPriority: 'P4' as const,
      businessHoursConfig: { firstResponseMinutes: 240, firstHandleMinutes: 480, resolveMinutes: 2880, closeMinutes: 5760 },
      nonBusinessHoursConfig: { firstResponseMinutes: 480, firstHandleMinutes: 960, resolveMinutes: 5760, closeMinutes: 10080 },
    },
  ]

  // 默认升级策略（SlaRule.escalations 新格式，结构见 server/services/escalation-policy.ts）。
  // 只给 P1 / P2：高危事件没人接、没人响应、解决时限快到时要逐级拉主管进来。
  // 必装区没有任何用户组，所以目标只用角色与「值班主管」—— 组名是客户自己的数据，不能预设。
  // 值班主管落空（租户里没有在职主管）时由运行期兜底并记原因，见 ee/services/escalation-policy.ts。
  const defaultEscalations: Record<'P1' | 'P2', unknown[]> = {
    P1: [
      {
        id: 'p1-unassigned',
        name: L('无人认领，通知主管', 'Unclaimed: notify managers'),
        trigger: 'UNASSIGNED',
        afterMinutes: 10,
        notifyRoles: ['SOC_MANAGER'],
        notifyUserIds: [],
        notifyGroups: [],
        telegram: true,
      },
      {
        id: 'p1-first-response-due',
        name: L('首响到期，转值班主管', 'First response due: hand to duty manager'),
        trigger: 'SLA_PERCENT',
        slaNode: 'firstResponse',
        percent: 100,
        notifyRoles: ['SOC_MANAGER', 'OPS_ADMIN'],
        notifyUserIds: [],
        notifyGroups: [],
        reassign: { type: 'DUTY_MANAGER' },
        toLevel: 'L2',
        telegram: true,
      },
      {
        id: 'p1-resolve-75',
        name: L('解决时限已用 75%', 'Resolution 75% elapsed'),
        trigger: 'SLA_PERCENT',
        slaNode: 'resolve',
        percent: 75,
        notifyRoles: ['SOC_MANAGER'],
        notifyUserIds: [],
        notifyGroups: [],
        telegram: true,
      },
      {
        id: 'p1-resolve-due',
        name: L('解决时限到期，升至 L3', 'Resolution due: escalate to L3'),
        trigger: 'SLA_PERCENT',
        slaNode: 'resolve',
        percent: 100,
        notifyRoles: ['SOC_MANAGER', 'OPS_ADMIN'],
        notifyUserIds: [],
        notifyGroups: [],
        toLevel: 'L3',
        telegram: true,
      },
    ],
    P2: [
      {
        id: 'p2-unassigned',
        name: L('无人认领，通知主管', 'Unclaimed: notify managers'),
        trigger: 'UNASSIGNED',
        afterMinutes: 30,
        notifyRoles: ['SOC_MANAGER'],
        notifyUserIds: [],
        notifyGroups: [],
        telegram: false,
      },
      {
        id: 'p2-first-response-due',
        name: L('首响到期，转值班主管', 'First response due: hand to duty manager'),
        trigger: 'SLA_PERCENT',
        slaNode: 'firstResponse',
        percent: 100,
        notifyRoles: ['SOC_MANAGER'],
        notifyUserIds: [],
        notifyGroups: [],
        reassign: { type: 'DUTY_MANAGER' },
        telegram: true,
      },
      {
        id: 'p2-resolve-due',
        name: L('解决时限到期，升至 L2', 'Resolution due: escalate to L2'),
        trigger: 'SLA_PERCENT',
        slaNode: 'resolve',
        percent: 100,
        notifyRoles: ['SOC_MANAGER', 'OPS_ADMIN'],
        notifyUserIds: [],
        notifyGroups: [],
        toLevel: 'L2',
        telegram: true,
      },
    ],
  }

  // SlaRule 没有唯一键，按「租户 + 优先级 + 默认规则」查重再建，SEED_ON_BOOT 重启
  // 多少次都只留一套默认规则；已有的不覆盖，管理员在界面上的调整不能被 seed 抹掉
  for (const sla of slaRules) {
    const existing = await prisma.slaRule.findFirst({
      where: { tenantId: tenant.id, ticketPriority: sla.ticketPriority, isDefault: true },
      select: { id: true },
    })
    if (existing) continue
    // P1 / P2 按 7x24 计时：SOC 夜里和周末照样要响应高危事件，按工作时间算的话
    // 周六凌晨的 P1 要到周一 09:00 才开始计时。P3 / P4 仍走默认的工作时间。
    // 其余字段只是切回「工作时间」时的初始值。
    const is24x7 = sla.ticketPriority === 'P1' || sla.ticketPriority === 'P2'
    await prisma.slaRule.create({
      data: {
        tenantId: tenant.id,
        name: sla.name,
        ticketPriority: sla.ticketPriority,
        ...(is24x7
          ? {
              businessHours: {
                mode: '24x7',
                workDays: [1, 2, 3, 4, 5],
                startTime: '09:00',
                endTime: '18:00',
                timezone: serverTimezone(),
                holidays: [],
              },
            }
          : {}),
        businessHoursConfig: sla.businessHoursConfig,
        nonBusinessHoursConfig: sla.nonBusinessHoursConfig,
        ...(is24x7 ? { escalations: defaultEscalations[sla.ticketPriority as 'P1' | 'P2'] as object[] } : {}),
        isActive: true,
        isDefault: true,
      },
    })
  }

  console.log(`Ensured ${slaRules.length} default SLA rules`)

  // ============ 示例业务数据（仅 dev / 显式 SEED_SAMPLES=1） ============
  if (!SEED_SAMPLES) {
    console.log('Skipping sample tickets / alerts / comments in production')
    console.log('\nSeed completed (production minimal mode)!')
    return
  }

  // 示例数据的写入大多是 create / createMany，不幂等：seed 跑第二遍会把 AI 配置、
  // Webhook、自动化规则各再复制一份（2026-09-15 本地库实测重复 3–5 份）。
  // 必装区（租户 / admin / 角色 / SLA）上面已经是 upsert，可以反复跑；示例区用租户
  // settings 里的标记只装一次，要重装先清库或 SEED_SAMPLES_FORCE=1。
  const tenantSettings = (tenant.settings && typeof tenant.settings === 'object' ? tenant.settings : {}) as Record<string, unknown>
  if (tenantSettings.demoSeededAt && process.env.SEED_SAMPLES_FORCE !== '1') {
    console.log(`Sample data already seeded at ${String(tenantSettings.demoSeededAt)} — skipping (SEED_SAMPLES_FORCE=1 to override)`)
    console.log('\nSeed completed (samples skipped)!')
    return
  }

  // 6. 创建示例工单
  const allUsers = await prisma.user.findMany({ where: { tenantId: tenant.id } })
  const userMap = Object.fromEntries(allUsers.map(u => [u.username, u]))

  // 辅助函数：生成 N 天前的日期
  function daysAgo(n: number): Date {
    const d = new Date()
    d.setDate(d.getDate() - n)
    d.setHours(Math.floor(Math.random() * 12) + 8, Math.floor(Math.random() * 60))
    return d
  }

  const tickets = [
    {
      ticketNumber: 'TKT-202604-000001',
      title: '多台服务器检测到异常外联行为',
      description: '安全态势感知平台告警：10.0.1.15、10.0.1.22、10.0.1.30 三台内网服务器在凌晨 02:00-04:00 期间持续向境外 IP 198.51.100.xx 发起 HTTPS 连接，每次连接持续时间约 30 秒，疑似 C2 通信或数据外泄。\n\n涉及资产均为生产环境 Web 服务器，已部署 EDR Agent。需要紧急排查是否存在后门植入。',
      priority: 'P1' as const,
      source: 'SIEM' as const,
      status: 'IN_PROGRESS' as const,
      category: '恶意通信',
      subcategory: 'C2回连',
      tags: ['外联告警', 'C2', '生产环境'],
      assignee: 'l2_wang',
      createdBy: 'admin',
      currentLevel: 'L2',
      relatedAlertIds: ['ALT-20260401-001', 'ALT-20260401-002'],
      createdDaysAgo: 1,
    },
    {
      ticketNumber: 'TKT-202604-000002',
      title: 'OA 系统登录页面发现 XSS 漏洞',
      description: '安全扫描发现 OA 系统登录页 /login 的 redirect_url 参数存在反射型 XSS 漏洞。攻击者可构造恶意链接窃取用户 Cookie。\n\nPOC: /login?redirect_url="><script>alert(1)</script>\n\n该系统面向全公司 2000+ 员工开放，需尽快修复。',
      priority: 'P2' as const,
      source: 'MANUAL' as const,
      status: 'TRIAGE' as const,
      category: 'Web安全',
      subcategory: 'XSS',
      tags: ['漏洞', 'XSS', 'OA系统'],
      assignee: 'l1_zhang',
      createdBy: 'l3_chen',
      currentLevel: 'L1',
      createdDaysAgo: 3,
    },
    {
      ticketNumber: 'TKT-202604-000003',
      title: '财务部多名员工收到钓鱼邮件',
      description: '财务部 5 名员工报告收到主题为"紧急：发票确认"的邮件，发件人伪装为 cfo@company.com（实际为外部地址）。邮件附件为加密 ZIP（密码在正文中），内含伪装成 PDF 的 .exe 文件。\n\n已确认 2 名员工点击了附件但被 EDR 拦截。需确认是否有漏网感染。',
      priority: 'P1' as const,
      source: 'CUSTOMER' as const,
      status: 'IN_PROGRESS' as const,
      category: '钓鱼攻击',
      subcategory: '鱼叉钓鱼',
      tags: ['钓鱼', '邮件安全', '财务部'],
      assignee: 'l2_wang',
      createdBy: 'manager_liu',
      currentLevel: 'L2',
      createdDaysAgo: 2,
    },
    {
      ticketNumber: 'TKT-202604-000004',
      title: 'VPN 账号暴力破解告警',
      description: 'SIEM 检测到来自 IP 203.0.113.xx 对 VPN 网关的暴力破解攻击，30 分钟内产生 2000+ 次失败登录尝试，目标账号包括 admin、root、vpnuser 等常见用户名。\n\n目前防火墙已自动封禁该 IP，但需要确认是否有账号被成功爆破。',
      priority: 'P2' as const,
      source: 'SIEM' as const,
      status: 'RESOLVED' as const,
      category: '暴力破解',
      subcategory: 'VPN',
      tags: ['暴力破解', 'VPN', '自动封禁'],
      assignee: 'l1_li',
      createdBy: 'admin',
      currentLevel: 'L1',
      createdDaysAgo: 7,
    },
    {
      ticketNumber: 'TKT-202604-000005',
      title: 'AWS S3 存储桶权限配置错误导致数据泄露',
      description: '云安全平台告警：生产环境 S3 存储桶 prod-user-uploads 被配置为公开可读。初步排查发现包含约 5000 条用户上传的身份证照片。\n\n已第一时间关闭公开访问权限。需进一步排查泄露影响范围、通知相关方并配合合规团队处理。',
      priority: 'P1' as const,
      source: 'API' as const,
      status: 'PENDING' as const,
      category: '数据泄露',
      subcategory: '云配置错误',
      tags: ['数据泄露', 'AWS', 'S3', '合规'],
      assignee: 'l3_chen',
      createdBy: 'admin',
      currentLevel: 'L3',
      createdDaysAgo: 5,
    },
    {
      ticketNumber: 'TKT-202604-000006',
      title: '内部 GitLab 服务器 CVE-2024-XXXX 高危漏洞',
      description: '漏洞情报平台推送：GitLab CE/EE 存在未授权远程代码执行漏洞（CVSS 9.8），当前内部 GitLab 版本 16.8.1 受影响。\n\n需协调开发运维团队在维护窗口完成升级，升级前评估临时缓解措施。',
      priority: 'P2' as const,
      source: 'API' as const,
      status: 'NEW' as const,
      category: '漏洞管理',
      subcategory: 'CVE',
      tags: ['漏洞', 'GitLab', 'RCE', '高危'],
      assignee: null,
      createdBy: 'admin',
      currentLevel: 'L1',
      createdDaysAgo: 0,
    },
    {
      ticketNumber: 'TKT-202604-000007',
      title: '员工笔记本感染挖矿木马',
      description: 'EDR 平台告警：研发部员工 workstation-dev-018 检测到挖矿进程 xmrig.exe，CPU 持续占用 95%+。初步判断感染源为非官方渠道下载的开发工具。\n\n已远程隔离该终端，需分析感染链并确认是否横向移动。',
      priority: 'P3' as const,
      source: 'SIEM' as const,
      status: 'IN_PROGRESS' as const,
      category: '恶意软件',
      subcategory: '挖矿木马',
      tags: ['挖矿', 'EDR', '终端安全'],
      assignee: 'l1_zhang',
      createdBy: 'l1_zhang',
      currentLevel: 'L1',
      createdDaysAgo: 4,
    },
    {
      ticketNumber: 'TKT-202604-000008',
      title: '季度安全策略审计 — 防火墙规则清理',
      description: '按照季度安全运营计划，需对所有防火墙规则进行审计：\n1. 清理过期/冗余规则\n2. 确认 any-any 规则的业务合理性\n3. 更新规则文档\n4. 输出审计报告给合规团队',
      priority: 'P4' as const,
      source: 'MANUAL' as const,
      status: 'NEW' as const,
      category: '安全审计',
      subcategory: '防火墙',
      tags: ['审计', '防火墙', '合规'],
      assignee: 'l1_li',
      createdBy: 'manager_liu',
      currentLevel: 'L1',
      createdDaysAgo: 10,
    },
    {
      ticketNumber: 'TKT-202604-000009',
      title: 'DDoS 攻击导致官网间歇性不可用',
      description: '监控平台报告官网 www.example.com 在 14:00 开始遭受 DDoS 攻击，流量峰值达到 50Gbps，主要为 UDP Flood 和 HTTP Flood 混合攻击。\n\nCDN 已启动 DDoS 防护，但仍有部分请求被打穿。需协调 CDN 厂商调整清洗策略，并评估是否需要切换备用线路。',
      priority: 'P1' as const,
      source: 'SIEM' as const,
      status: 'CLOSED' as const,
      category: 'DDoS',
      subcategory: 'UDP Flood',
      tags: ['DDoS', 'CDN', '官网'],
      assignee: 'l3_chen',
      createdBy: 'admin',
      currentLevel: 'L3',
      createdDaysAgo: 15,
    },
    {
      ticketNumber: 'TKT-202604-000010',
      title: '第三方供应商 VPN 接入权限到期复核',
      description: '外包供应商 A 的 VPN 接入权限将于 2026-04-15 到期。需确认：\n1. 项目是否仍在进行\n2. 是否需要续期\n3. 当前授权范围是否合理\n4. 供应商人员是否有变动\n\n请联系业务对接人确认后处理。',
      priority: 'P4' as const,
      source: 'MANUAL' as const,
      status: 'NEW' as const,
      category: '访问控制',
      subcategory: '供应商管理',
      tags: ['供应商', 'VPN', '权限复核'],
      assignee: 'l1_li',
      createdBy: 'manager_liu',
      currentLevel: 'L1',
      createdDaysAgo: 8,
    },
  ]

  for (let i = 0; i < tickets.length; i++) {
    const t = tickets[i]
    const assigneeUser = t.assignee ? userMap[t.assignee] : null
    const creatorUser = userMap[t.createdBy] || admin

    const createdAt = daysAgo((t as any).createdDaysAgo ?? 0)

    await prisma.ticket.upsert({
      // 编号租户内唯一
      where: { tenantId_ticketNumber: { tenantId: tenant.id, ticketNumber: t.ticketNumber } },
      update: {},
      create: {
        tenantId: tenant.id,
        ticketNumber: t.ticketNumber,
        title: t.title,
        description: t.description,
        priority: t.priority,
        source: t.source,
        status: t.status,
        category: t.category || null,
        subcategory: t.subcategory || null,
        tags: t.tags || [],
        assigneeId: assigneeUser?.id || null,
        createdById: creatorUser.id,
        currentLevel: t.currentLevel || 'L1',
        relatedAlertIds: (t as any).relatedAlertIds || [],
        customFields: {},
        createdAt,
        timeline: {
          create: {
            action: 'CREATED',
            description: `工单由 ${creatorUser.name} 创建`,
            performedById: creatorUser.id,
            performedByName: creatorUser.name,
            createdAt,
          },
        },
      },
    })
  }

  console.log(`Created ${tickets.length} sample tickets`)

  // 6.5 额外生成更多工单，让趋势图更丰富（分散在近 30 天）
  const extraTitles = [
    '内网扫描行为检测', 'DNS 隧道疑似告警', '异常大文件外传', '特权账号异地登录',
    'WAF 拦截 SQL 注入', '终端 Agent 离线告警', 'SSL 证书即将过期', '新增未授权设备接入',
    '邮件网关异常退信', '日志采集中断告警', '蜜罐触发告警', '基线偏离告警',
    '弱口令检测', '异常进程启动告警', '数据库慢查询告警', '防火墙策略变更审计',
    '跨区域访问告警', '文件完整性校验失败', '备份任务执行失败', 'API 接口异常调用',
  ]
  const extraStatuses = ['NEW', 'TRIAGE', 'IN_PROGRESS', 'PENDING', 'RESOLVED', 'CLOSED'] as const
  const extraPriorities = ['P1', 'P2', 'P3', 'P4'] as const
  const extraSources = ['SIEM', 'API', 'MANUAL', 'CUSTOMER'] as const
  const extraCategories = ['恶意通信', 'Web安全', '暴力破解', '恶意软件', '数据泄露', '漏洞管理', '访问控制', '安全审计']
  const usernames = ['l1_zhang', 'l1_li', 'l2_wang', 'l3_chen']

  for (let i = 0; i < extraTitles.length; i++) {
    const num = String(11 + i).padStart(6, '0')
    const ticketNumber = `TKT-202604-${num}`
    const dayOffset = Math.floor(Math.random() * 28) + 1 // 1~28 天前
    const createdAt = daysAgo(dayOffset)
    const status = extraStatuses[Math.floor(Math.random() * extraStatuses.length)]
    const priority = extraPriorities[Math.floor(Math.random() * extraPriorities.length)]
    const assigneeUsername = usernames[Math.floor(Math.random() * usernames.length)]
    const assigneeUser = userMap[assigneeUsername]

    await prisma.ticket.upsert({
      where: { tenantId_ticketNumber: { tenantId: tenant.id, ticketNumber } },
      update: {},
      create: {
        tenantId: tenant.id,
        ticketNumber,
        title: extraTitles[i],
        description: `自动生成的演示工单：${extraTitles[i]}。用于仪表盘趋势数据展示。`,
        priority,
        source: extraSources[Math.floor(Math.random() * extraSources.length)],
        status,
        category: extraCategories[Math.floor(Math.random() * extraCategories.length)],
        tags: [],
        assigneeId: assigneeUser?.id || null,
        createdById: admin.id,
        currentLevel: 'L1',
        customFields: {},
        createdAt,
        timeline: {
          create: {
            action: 'CREATED',
            description: `工单由 系统管理员 创建`,
            performedById: admin.id,
            performedByName: admin.name,
            createdAt,
          },
        },
      },
    })
  }

  console.log(`Created ${extraTitles.length} extra tickets for trends`)

  // 6.6 创建告警数据 — 调用模块（含真实 IoC / MITRE / SIEM rawPayload）
  await seedAlerts(prisma, tenant.id)

  // 7. 为部分工单添加示例评论和时间线
  const ticket1 = await prisma.ticket.findUnique({
    where: { tenantId_ticketNumber: { tenantId: tenant.id, ticketNumber: 'TKT-202604-000001' } },
  })
  const ticket3 = await prisma.ticket.findUnique({
    where: { tenantId_ticketNumber: { tenantId: tenant.id, ticketNumber: 'TKT-202604-000003' } },
  })

  if (ticket1) {
    await prisma.ticketComment.createMany({
      data: [
        {
          ticketId: ticket1.id,
          content: '已在 SIEM 中确认告警，三台服务器的外联 IP 198.51.100.xx 在威胁情报平台中标记为 Cobalt Strike C2 服务器。',
          authorId: userMap['l1_zhang']?.id,
          authorName: '张明 (L1)',
          isInternal: false,
        },
        {
          ticketId: ticket1.id,
          content: '已提取 10.0.1.15 的 EDR 日志，发现可疑进程 svchost32.exe（注意不是 svchost.exe），路径为 C:\\Users\\Public\\svchost32.exe，hash: a1b2c3...。正在进行样本分析。',
          authorId: userMap['l2_wang']?.id,
          authorName: '王伟 (L2)',
          isInternal: false,
        },
        {
          ticketId: ticket1.id,
          content: '【内部备注】已联系网络组准备在必要时断开三台服务器的网络连接，等待样本分析结果后决定。',
          authorId: userMap['l2_wang']?.id,
          authorName: '王伟 (L2)',
          isInternal: true,
        },
      ],
    })

    await prisma.ticketTimeline.createMany({
      data: [
        {
          ticketId: ticket1.id,
          action: 'STATUS_CHANGED',
          description: '状态变更: NEW → TRIAGE',
          performedById: userMap['l1_zhang']?.id,
          performedByName: '张明 (L1)',
          metadata: { from: 'NEW', to: 'TRIAGE' },
        },
        {
          ticketId: ticket1.id,
          action: 'ASSIGNED',
          description: '工单分配给 王伟 (L2)',
          performedById: userMap['manager_liu']?.id,
          performedByName: '刘经理',
        },
        {
          ticketId: ticket1.id,
          action: 'STATUS_CHANGED',
          description: '状态变更: TRIAGE → IN_PROGRESS',
          performedById: userMap['l2_wang']?.id,
          performedByName: '王伟 (L2)',
          metadata: { from: 'TRIAGE', to: 'IN_PROGRESS' },
        },
        {
          ticketId: ticket1.id,
          action: 'COMMENTED',
          description: '张明 (L1) 添加了评论',
          performedById: userMap['l1_zhang']?.id,
          performedByName: '张明 (L1)',
        },
        {
          ticketId: ticket1.id,
          action: 'COMMENTED',
          description: '王伟 (L2) 添加了评论',
          performedById: userMap['l2_wang']?.id,
          performedByName: '王伟 (L2)',
        },
        {
          ticketId: ticket1.id,
          action: 'COMMENTED',
          description: '王伟 (L2) 添加了内部评论',
          performedById: userMap['l2_wang']?.id,
          performedByName: '王伟 (L2)',
        },
      ],
    })
  }

  if (ticket3) {
    await prisma.ticketComment.createMany({
      data: [
        {
          ticketId: ticket3.id,
          content: '已提取邮件样本，附件 SHA256: e4f5g6h7...。VirusTotal 检出率 45/70，判定为 AgentTesla 变种。',
          authorId: userMap['l1_li']?.id,
          authorName: '李华 (L1)',
          isInternal: false,
        },
        {
          ticketId: ticket3.id,
          content: 'EDR 日志确认 2 名员工终端成功拦截了恶意文件执行。已对全公司邮件系统增加该附件 hash 的拦截规则。',
          authorId: userMap['l2_wang']?.id,
          authorName: '王伟 (L2)',
          isInternal: false,
        },
      ],
    })
  }

  console.log('Added sample comments and timeline entries')

  // ============ 8. 数据丰富化模块（让 demo 视频更真实） ============
  console.log('\nLoading enrichment modules...')

  // 8.1 扩展用户 / 用户组（先于资产分配规则，因为后者引用 group）
  await seedExtraUsers(prisma, tenant.id)
  await seedUserGroups(prisma, tenant.id)

  // 重新加载所有用户，构建 username → user 映射，传给后续模块
  const allUsersForEnrich = await prisma.user.findMany({ where: { tenantId: tenant.id } })
  const userMapEnrich = Object.fromEntries(allUsersForEnrich.map((u) => [u.username, u]))

  // 8.2 工单丰富化 — 真实 CVE 工单 + AI 摘要 + SLA 状态 + 评论扩展
  await seedRealCveTickets(prisma, tenant.id, userMapEnrich)
  await enrichExistingTickets(prisma, tenant.id)
  await expandCommentsAndTimeline(prisma, tenant.id, userMapEnrich)
  // 近 30 天的历史已结单：报表曲线与记分卡的事实源，必须在反推绩效之前
  await seedResolvedHistory(prisma, tenant.id, { count: 50, ...HISTORY_ZH, creatorId: admin.id, creatorName: admin.name })
  // 处理人绩效 / CSAT 从已种的已解决工单反推（不种随机值），报表记分卡才有数
  await seedHandlingMetrics(prisma, tenant.id)

  // 8.3 Operations 数据 — 审计 / AI / 集成 / 分配 / 自动化
  await seedAuditLogs(prisma, tenant.id, userMapEnrich)
  await seedAIConfigs(prisma, tenant.id, admin.id)
  await seedIntegrations(prisma, tenant.id, admin.id)
  await seedAssignmentRules(prisma, tenant.id, userMapEnrich)
  await seedAutomationRules(prisma, tenant.id, admin.id)

  // 8.35 资产台账 —— 必须在告警与工单之后：资产与告警 IOC 同源，
  // 工单的 assetIds 由「它关联的告警打到哪些资产」反推出来
  await linkAlertsToTickets(prisma, tenant.id)
  await seedAssets(prisma, tenant.id, admin.id)
  await seedCatalog(prisma, tenant.id, admin.id)
  await linkTicketsToAssets(prisma, tenant.id)

  // 8.4 通知 / SLA 违约 / 报告
  await seedNotifications(prisma, tenant.id, allUsersForEnrich)
  await seedSlaBreaches(prisma, tenant.id, userMapEnrich)
  await seedReports(prisma, tenant.id, admin.id)

  // 8.5 知识库 / 剧本 / 问题与变更 / 审批。
  // 排在最后：问题要挂真实工单 id，变更授权审批要挂真实变更 id。
  await seedKnowledge(prisma, tenant.id, admin.id)
  await seedPlaybooks(prisma, tenant.id, admin.id)
  await seedItsm(prisma, tenant.id, admin.id)
  await seedApprovals(prisma, tenant.id, admin.id)

  await prisma.tenant.update({
    where: { id: tenant.id },
    data: { settings: { ...tenantSettings, demoSeededAt: new Date().toISOString() } },
  })

  console.log('\nSeed completed!')
  console.log(`Admin login: ${ADMIN_EMAIL} (password: SEED_ADMIN_PASSWORD or dev default)`)
  console.log('Analyst login: zhang@signaldesk.local / Analyst@2024 (dev samples only)')
}

main()
  .catch((e) => {
    console.error('Seed failed:', e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
