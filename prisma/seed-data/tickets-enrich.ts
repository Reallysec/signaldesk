// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable no-console -- 种子脚本是 CLI 工具，进度输出走 stdout 是正确做法 */
/**
 * 工单数据丰富化：
 *  1. 新增 5 张基于 2024-2025 真实 CVE 的工单（覆盖 Confluence / Citrix / FortiSIEM / Exchange / xz-utils）
 *  2. 给已有大部分工单填充 aiSummary（模拟 Doubao 输出）
 *  3. 给所有进行中 / 待处理工单填充 slaStatus JSON
 *  4. 扩展评论 + 时间线到 12 张工单（原本只有 2 张有完整数据）
 */
import type { PrismaClient, User } from '@prisma/client'
import {
  daysAgo,
  hoursAgo,
  pick,
  rand,
  REAL_CVES,
  fakeSha256,
} from './helpers'

const AI_SUMMARY_TEMPLATES = [
  (t: string) =>
    `**威胁判定**：${t} 已被 SIEM 关联到 ${rand(2, 8)} 条相关告警，初步判定为${pick(['真阳性高危事件', '需进一步确认', '潜在 APT 活动'])}。\n\n**影响范围**：涉及 ${rand(1, 5)} 台资产，集中在${pick(['生产环境', '办公网', 'DMZ', '研发环境'])}。\n\n**建议步骤**：\n1. 立即隔离涉事主机，避免横向扩散\n2. 提取 EDR 日志和内存镜像供后续取证\n3. 在所有同类资产上扫描 IoC（hash/IP/域名）\n4. 评估是否触发应急响应预案`,
  (t: string) =>
    `**事件摘要**：${t}\n\n**关联指标 (IoC)**：\n- 可疑 IP：${rand(1, 3)} 个\n- 文件哈希：${rand(1, 2)} 个 SHA-256\n- 异常进程：${pick(['svchost32.exe', 'powershell.exe -enc xxx', 'rundll32.exe'])}\n\n**MITRE 映射**：${pick(['T1071.004 (DNS C2)', 'T1003.001 (LSASS Memory)', 'T1059.001 (PowerShell)', 'T1486 (Data Encrypted)', 'T1190 (Public-Facing Exploit)'])}\n\n**风险等级**：${pick(['高 — 需立即响应', '中高 — 24h 内处置', '中 — 排查后定级'])}`,
  (t: string) =>
    `根据告警关联 + 资产重要性 + IoC 匹配度，本工单 AI 风险打分 **${rand(72, 96)}/100**。\n\n推荐处置方向：\n- ${pick(['网络层封禁外联 IP', '终端隔离并取样分析', '账号强制登出 + 重置密码', '回滚配置变更 + 审计修改记录'])}\n- ${pick(['通知业务方做停机准备', '协调 IT 运维介入', '联动威胁情报团队比对 IoC', '生成日报上报合规'])}`,
]

function aiSummary(title: string): { summary: string; generatedAt: Date } {
  return {
    summary: pick(AI_SUMMARY_TEMPLATES)(title),
    generatedAt: hoursAgo(rand(1, 48)),
  }
}

function buildSlaStatus(priority: string, status: string, createdAt: Date) {
  // 模拟 SLA 状态机：firstResponseDue / firstHandleDue / resolveDue / breached
  const slaMap: Record<string, { fr: number; fh: number; res: number }> = {
    P1: { fr: 15, fh: 30, res: 240 },
    P2: { fr: 30, fh: 60, res: 480 },
    P3: { fr: 60, fh: 240, res: 1440 },
    P4: { fr: 240, fh: 480, res: 2880 },
  }
  const sla = slaMap[priority] || slaMap.P3
  const created = createdAt.getTime()
  const firstResponseDue = new Date(created + sla.fr * 60_000)
  const firstHandleDue = new Date(created + sla.fh * 60_000)
  const resolveDue = new Date(created + sla.res * 60_000)

  const now = Date.now()
  const isInProgress = status === 'IN_PROGRESS' || status === 'PENDING' || status === 'NEW' || status === 'TRIAGE'
  const breached = isInProgress && now > resolveDue.getTime()
  const breachedNodes: string[] = []
  if (now > firstResponseDue.getTime()) breachedNodes.push('first_response')
  if (now > firstHandleDue.getTime()) breachedNodes.push('first_handle')
  if (breached) breachedNodes.push('resolve')

  // 已响应 / 已处理时间（如果状态推进过）
  const firstResponseAt = isInProgress ? new Date(created + rand(5, sla.fr - 5) * 60_000) : null
  const firstHandleAt =
    status === 'IN_PROGRESS' || status === 'RESOLVED' || status === 'CLOSED'
      ? new Date(created + rand(sla.fr, sla.fh) * 60_000)
      : null

  return {
    firstResponseDue: firstResponseDue.toISOString(),
    firstResponseAt: firstResponseAt?.toISOString() ?? null,
    firstHandleDue: firstHandleDue.toISOString(),
    firstHandleAt: firstHandleAt?.toISOString() ?? null,
    resolveDue: resolveDue.toISOString(),
    // 键名必须与 server/services/sla.ts 的 SlaStatus 一致（resolvedAt，不是 resolveAt）。
    // 写错的话运行时读不到解决时间，已解决的工单会被当成解决节点未完成，一直显示超时。
    resolvedAt: status === 'RESOLVED' || status === 'CLOSED' ? new Date(created + rand(sla.fh, sla.res) * 60_000).toISOString() : null,
    breached,
    breachedNodes,
    pausedAt: null,
    totalPausedMs: 0,
  }
}

// ============================================================
// 新增 — 真实 CVE 工单
// ============================================================

export async function seedRealCveTickets(
  prisma: PrismaClient,
  tenantId: string,
  userMap: Record<string, User>
) {
  const admin = userMap['admin']
  if (!admin) return 0

  const cveTickets = [
    {
      ticketNumber: 'TKT-202604-000031',
      cveIndex: 0, // CVE-2024-21683 Confluence
      title: '【漏洞应急】Atlassian Confluence RCE — CVE-2024-21683',
      priority: 'P1' as const,
      status: 'IN_PROGRESS' as const,
      assignee: 'l3_chen',
      tags: ['CVE-2024-21683', 'Confluence', 'RCE', '应急响应'],
      daysAgo: 2,
    },
    {
      ticketNumber: 'TKT-202604-000032',
      cveIndex: 1, // CVE-2025-7775 Citrix NetScaler
      title: '【在野利用】Citrix NetScaler 内存溢出 — CVE-2025-7775',
      priority: 'P1' as const,
      status: 'TRIAGE' as const,
      assignee: 'l3_xu',
      tags: ['CVE-2025-7775', 'NetScaler', '在野利用', 'CISA-KEV'],
      daysAgo: 0,
    },
    {
      ticketNumber: 'TKT-202604-000033',
      cveIndex: 2, // CVE-2025-25256 FortiSIEM
      title: '【高危漏洞】Fortinet FortiSIEM 预认证命令注入 — CVE-2025-25256',
      priority: 'P2' as const,
      status: 'IN_PROGRESS' as const,
      assignee: 'l2_huang',
      tags: ['CVE-2025-25256', 'FortiSIEM', 'Pre-Auth-RCE'],
      daysAgo: 4,
    },
    {
      ticketNumber: 'TKT-202604-000034',
      cveIndex: 3, // CVE-2025-53786 Exchange
      title: '【合规漏洞】Exchange 混合部署横向移动 — CVE-2025-53786',
      priority: 'P2' as const,
      status: 'PENDING' as const,
      assignee: 'l2_zheng',
      tags: ['CVE-2025-53786', 'Exchange', 'Hybrid', 'M365'],
      daysAgo: 7,
    },
    {
      ticketNumber: 'TKT-202604-000035',
      cveIndex: 5, // CVE-2024-3094 xz-utils
      title: '【供应链】XZ Utils liblzma 后门排查 — CVE-2024-3094',
      priority: 'P1' as const,
      status: 'RESOLVED' as const,
      assignee: 'l3_ma',
      tags: ['CVE-2024-3094', 'xz-utils', '供应链', '后门'],
      daysAgo: 18,
    },
  ]

  let count = 0
  for (const t of cveTickets) {
    const cve = REAL_CVES[t.cveIndex]
    const assignee = userMap[t.assignee]
    const createdAt = daysAgo(t.daysAgo)

    const description = `**漏洞编号**：${cve.id}\n**受影响产品**：${cve.product}\n**CVSS**：${cve.cvss}\n**受影响版本**：${cve.affectedVersions.join(', ')}\n\n**漏洞描述**：\n${cve.description}\n\n**当前进展**：\n- 已通过资产清单识别出受影响实例 ${rand(1, 8)} 台\n- 已启动${pick(['网络层临时封禁', 'WAF 虚拟补丁', '紧急维护窗口安排', '业务方协调'])}\n- 厂商补丁链接已分发给运维团队\n\n**处置目标**：T+${rand(2, 7)} 天内全部完成升级 / 缓解。`

    await prisma.ticket.upsert({
      // 编号现在是租户内唯一，查询必须带上 tenantId
      where: { tenantId_ticketNumber: { tenantId, ticketNumber: t.ticketNumber } },
      update: {},
      create: {
        tenantId,
        ticketNumber: t.ticketNumber,
        title: t.title,
        description,
        priority: t.priority,
        source: 'API',
        status: t.status,
        category: '漏洞管理',
        subcategory: 'CVE',
        tags: t.tags,
        assigneeId: assignee?.id || null,
        createdById: admin.id,
        currentLevel: t.priority === 'P1' ? 'L3' : 'L2',
        customFields: {
          cveId: cve.id,
          cvssScore: cve.cvss,
          affectedVersions: cve.affectedVersions,
          vendorAdvisoryUrl: `https://nvd.nist.gov/vuln/detail/${cve.id}`,
          patchAvailable: true,
        },
        aiSummary: aiSummary(cve.title).summary,
        aiSummaryGeneratedAt: aiSummary(cve.title).generatedAt,
        slaStatus: buildSlaStatus(t.priority, t.status, createdAt),
        createdAt,
        timeline: {
          create: {
            action: 'CREATED',
            description: `工单由 系统管理员 创建（CVE 情报推送自动接入）`,
            performedById: admin.id,
            performedByName: admin.name,
            isAutomatic: true,
            createdAt,
          },
        },
      },
    })
    count++
  }

  console.log(`Created ${count} real-CVE tickets (Confluence/NetScaler/FortiSIEM/Exchange/xz)`)
  return count
}

// ============================================================
// 给已有工单补充 aiSummary + slaStatus
// ============================================================

export async function enrichExistingTickets(prisma: PrismaClient, tenantId: string) {
  const tickets = await prisma.ticket.findMany({
    where: { tenantId, aiSummary: null },
    select: { id: true, title: true, priority: true, status: true, createdAt: true },
  })

  let enriched = 0
  for (const t of tickets) {
    // 70% 概率加 AI 摘要（保持一些没有 AI 摘要的"等待 AI 分析"状态）
    const wantAi = Math.random() < 0.7
    const ai = wantAi ? aiSummary(t.title) : null

    await prisma.ticket.update({
      where: { id: t.id },
      data: {
        aiSummary: ai?.summary,
        aiSummaryGeneratedAt: ai?.generatedAt,
        slaStatus: buildSlaStatus(t.priority, t.status, t.createdAt) as any,
      },
    })
    enriched++
  }
  console.log(`Enriched ${enriched} tickets with AI summary + SLA status`)
}

// ============================================================
// 扩展评论 / 时间线到更多工单
// ============================================================

export async function expandCommentsAndTimeline(
  prisma: PrismaClient,
  tenantId: string,
  userMap: Record<string, User>
) {
  // 选择若干已有工单加丰富的评论 / 时间线
  const targetNumbers = [
    'TKT-202604-000002', // OA XSS
    'TKT-202604-000004', // VPN 暴力破解
    'TKT-202604-000005', // S3 数据泄露
    'TKT-202604-000007', // 挖矿木马
    'TKT-202604-000009', // DDoS
    'TKT-202604-000031', // CVE Confluence
    'TKT-202604-000032', // CVE NetScaler
    'TKT-202604-000033', // CVE FortiSIEM
    'TKT-202604-000035', // CVE xz-utils
  ]

  let commentsAdded = 0
  let timelineAdded = 0

  for (const num of targetNumbers) {
    const ticket = await prisma.ticket.findUnique({
      where: { tenantId_ticketNumber: { tenantId, ticketNumber: num } },
    })
    if (!ticket) continue

    const conv = buildConversation(num, userMap)
    if (conv.comments.length === 0) continue

    await prisma.ticketComment.createMany({
      data: conv.comments.map((c) => ({ ...c, ticketId: ticket.id })),
    })
    await prisma.ticketTimeline.createMany({
      data: conv.timeline.map((tl) => ({ ...tl, ticketId: ticket.id })),
    })

    commentsAdded += conv.comments.length
    timelineAdded += conv.timeline.length
  }

  console.log(`Added ${commentsAdded} comments + ${timelineAdded} timeline entries across ${targetNumbers.length} tickets`)
}

// ============================================================
// 针对每个工单编号定制对话内容
// ============================================================

function buildConversation(ticketNumber: string, userMap: Record<string, User>) {
  const u = (key: string) => userMap[key]
  const comments: Array<{
    content: string
    authorId: string | null
    authorName: string
    isInternal: boolean
    createdAt: Date
  }> = []
  const timeline: Array<{
    action: string
    description: string
    performedById: string | null
    performedByName: string
    metadata?: any
    isAutomatic?: boolean
    createdAt: Date
  }> = []

  const baseTime = hoursAgo(48)

  switch (ticketNumber) {
    case 'TKT-202604-000002': // OA XSS
      comments.push(
        { content: '已复现 POC，确认是 reflected XSS。`redirect_url` 参数未做 HTML 实体编码，直接拼回页面。', authorId: u('l1_zhang')?.id ?? null, authorName: '张明 (L1)', isInternal: false, createdAt: new Date(baseTime.getTime() + 30 * 60_000) },
        { content: '【内部】已通知开发团队 OA-Team Lead，预计今日热补丁上线。同时在 WAF 添加临时拦截规则：`payload contains "<script"`。', authorId: u('l2_wang')?.id ?? null, authorName: '王伟 (L2)', isInternal: true, createdAt: new Date(baseTime.getTime() + 2 * 3600_000) },
        { content: 'WAF 规则已生效，10 分钟内已拦截 12 次外部探测尝试，源 IP 主要来自 192.0.2.0/24（漏扫 IP 段）。', authorId: u('l1_zhang')?.id ?? null, authorName: '张明 (L1)', isInternal: false, createdAt: new Date(baseTime.getTime() + 4 * 3600_000) },
      )
      timeline.push(
        { action: 'STATUS_CHANGED', description: '状态变更: NEW → TRIAGE', performedById: u('l1_zhang')?.id ?? null, performedByName: '张明 (L1)', metadata: { from: 'NEW', to: 'TRIAGE' }, createdAt: new Date(baseTime.getTime() + 15 * 60_000) },
        { action: 'COMMENTED', description: '张明 (L1) 添加了评论', performedById: u('l1_zhang')?.id ?? null, performedByName: '张明 (L1)', createdAt: new Date(baseTime.getTime() + 30 * 60_000) },
        { action: 'AI_ANALYZED', description: 'AI 自动生成了威胁分析摘要', performedById: null, performedByName: 'SignalDesk AI', isAutomatic: true, createdAt: new Date(baseTime.getTime() + 45 * 60_000) },
      )
      break

    case 'TKT-202604-000004': // VPN brute force
      comments.push(
        { content: '查 SIEM 30 分钟内日志：源 IP 203.0.113.77 共 2387 次失败尝试，目标账号包含 admin / root / vpnuser / oracle / postgres 等典型字典。', authorId: u('l1_li')?.id ?? null, authorName: '李华 (L1)', isInternal: false, createdAt: new Date(baseTime.getTime() + 20 * 60_000) },
        { content: '查询所有目标账号近 24h 登录记录：未发现成功登录。防火墙已自动 block 该 IP 24h，建议追加情报反查。', authorId: u('l2_wang')?.id ?? null, authorName: '王伟 (L2)', isInternal: false, createdAt: new Date(baseTime.getTime() + 90 * 60_000) },
        { content: `【内部】威胁情报反查：203.0.113.77 在 AbuseIPDB 上 100% 恶意度，关联 ${rand(50, 200)}+ 起攻击事件。已加入永久黑名单。`, authorId: u('l3_chen')?.id ?? null, authorName: '陈安 (L3)', isInternal: true, createdAt: new Date(baseTime.getTime() + 3 * 3600_000) },
      )
      timeline.push(
        { action: 'STATUS_CHANGED', description: '状态变更: NEW → TRIAGE', performedById: u('l1_li')?.id ?? null, performedByName: '李华 (L1)', metadata: { from: 'NEW', to: 'TRIAGE' }, createdAt: new Date(baseTime.getTime() + 10 * 60_000) },
        { action: 'STATUS_CHANGED', description: '状态变更: TRIAGE → IN_PROGRESS', performedById: u('l1_li')?.id ?? null, performedByName: '李华 (L1)', metadata: { from: 'TRIAGE', to: 'IN_PROGRESS' }, createdAt: new Date(baseTime.getTime() + 25 * 60_000) },
        { action: 'STATUS_CHANGED', description: '状态变更: IN_PROGRESS → RESOLVED', performedById: u('l2_wang')?.id ?? null, performedByName: '王伟 (L2)', metadata: { from: 'IN_PROGRESS', to: 'RESOLVED' }, createdAt: new Date(baseTime.getTime() + 5 * 3600_000) },
      )
      break

    case 'TKT-202604-000005': // S3 data leak
      comments.push(
        { content: `已临时关闭 bucket 公开访问。CloudTrail 日志显示该配置变更发生于 2026-04-${rand(20, 28)}，操作者为离职员工账号 \`dev-intern-23\`（已停用但 IAM Role 残留）。`, authorId: u('l3_chen')?.id ?? null, authorName: '陈安 (L3)', isInternal: false, createdAt: new Date(baseTime.getTime() + 1 * 3600_000) },
        { content: `【内部】合规团队介入。根据 GDPR / 个保法，需 72h 内通报 ${rand(1500, 5000)} 名涉及用户。建议先内部评估泄露范围再决定通报口径。`, authorId: u('manager_liu')?.id ?? null, authorName: '刘经理', isInternal: true, createdAt: new Date(baseTime.getTime() + 2 * 3600_000) },
        { content: `日志分析：bucket 在公开期间共记录 ${rand(120, 400)} 次外部 GET 请求，主要来源 IP 集中在 ${rand(2, 5)} 个数据中心 IP 段，已导出明细供后续溯源。`, authorId: u('l3_chen')?.id ?? null, authorName: '陈安 (L3)', isInternal: false, createdAt: new Date(baseTime.getTime() + 5 * 3600_000) },
      )
      timeline.push(
        { action: 'ESCALATED', description: '工单升级至 L3（涉及合规风险）', performedById: u('manager_liu')?.id ?? null, performedByName: '刘经理', metadata: { from: 'L2', to: 'L3', reason: 'compliance_risk' }, createdAt: new Date(baseTime.getTime() + 30 * 60_000) },
        { action: 'AI_ANALYZED', description: 'AI 自动生成了威胁分析摘要', performedById: null, performedByName: 'SignalDesk AI', isAutomatic: true, createdAt: new Date(baseTime.getTime() + 45 * 60_000) },
      )
      break

    case 'TKT-202604-000007': // mining trojan
      comments.push(
        { content: 'EDR 已隔离 workstation-dev-018。内存抓取分析：xmrig.exe 哈希 SHA-256：`' + fakeSha256() + '`，VirusTotal 67/72 检出。', authorId: u('l1_zhang')?.id ?? null, authorName: '张明 (L1)', isInternal: false, createdAt: new Date(baseTime.getTime() + 30 * 60_000) },
        { content: '横向追踪：通过 SMB 连接关系图未发现传播迹象。该终端最近 30 天对内访问主机仅 3 台（gitlab-01 / jenkins-01 / 公共代码仓库），均为合法行为。', authorId: u('l1_zhang')?.id ?? null, authorName: '张明 (L1)', isInternal: false, createdAt: new Date(baseTime.getTime() + 90 * 60_000) },
        { content: '【内部】感染源已确认：员工从 GitHub fork 一个号称"破解版 IDA Pro"仓库。已联系 HR 提醒员工合规使用规范，工单可关闭。', authorId: u('l2_wang')?.id ?? null, authorName: '王伟 (L2)', isInternal: true, createdAt: new Date(baseTime.getTime() + 4 * 3600_000) },
      )
      timeline.push(
        { action: 'STATUS_CHANGED', description: '状态变更: NEW → IN_PROGRESS', performedById: u('l1_zhang')?.id ?? null, performedByName: '张明 (L1)', metadata: { from: 'NEW', to: 'IN_PROGRESS' }, createdAt: new Date(baseTime.getTime() + 15 * 60_000) },
        { action: 'AI_ANALYZED', description: 'AI 自动生成了威胁分析摘要', performedById: null, performedByName: 'SignalDesk AI', isAutomatic: true, createdAt: new Date(baseTime.getTime() + 20 * 60_000) },
      )
      break

    case 'TKT-202604-000009': // DDoS
      comments.push(
        { content: `14:08 流量峰值达 51.7 Gbps，CDN 自动启用 L7 清洗策略。源 IP 分布在全球 ${rand(15, 30)} 个国家，僵尸网络特征明显。`, authorId: u('l3_chen')?.id ?? null, authorName: '陈安 (L3)', isInternal: false, createdAt: new Date(baseTime.getTime() + 30 * 60_000) },
        { content: '【内部】已联系 CDN 厂商客户经理临时升级 5T 防护套餐。本次事件或源于上周公司宣布的产品发布会引发恶意竞争。', authorId: u('manager_liu')?.id ?? null, authorName: '刘经理', isInternal: true, createdAt: new Date(baseTime.getTime() + 2 * 3600_000) },
        { content: `15:32 攻击流量回落至 5 Gbps 以下，业务恢复正常。整体业务可用性损失约 ${rand(8, 25)} 分钟。`, authorId: u('l3_chen')?.id ?? null, authorName: '陈安 (L3)', isInternal: false, createdAt: new Date(baseTime.getTime() + 4 * 3600_000) },
      )
      timeline.push(
        { action: 'STATUS_CHANGED', description: '状态变更: NEW → IN_PROGRESS', performedById: u('l3_chen')?.id ?? null, performedByName: '陈安 (L3)', metadata: { from: 'NEW', to: 'IN_PROGRESS' }, createdAt: new Date(baseTime.getTime() + 5 * 60_000) },
        { action: 'STATUS_CHANGED', description: '状态变更: IN_PROGRESS → RESOLVED', performedById: u('l3_chen')?.id ?? null, performedByName: '陈安 (L3)', metadata: { from: 'IN_PROGRESS', to: 'RESOLVED' }, createdAt: new Date(baseTime.getTime() + 5 * 3600_000) },
        { action: 'STATUS_CHANGED', description: '状态变更: RESOLVED → CLOSED', performedById: u('manager_liu')?.id ?? null, performedByName: '刘经理', metadata: { from: 'RESOLVED', to: 'CLOSED' }, createdAt: new Date(baseTime.getTime() + 24 * 3600_000) },
      )
      break

    case 'TKT-202604-000031': // Confluence CVE
      comments.push(
        { content: '资产清单查询：受影响 Confluence 实例 3 台（confluence-prod、confluence-dr、confluence-stg）。版本 8.5.5，命中漏洞范围。', authorId: u('l3_chen')?.id ?? null, authorName: '陈安 (L3)', isInternal: false, createdAt: hoursAgo(46) },
        { content: '已在边界 WAF 添加临时拦截规则：阻止 `/rest/api/code-macro` 端点的 PUT 请求中含 JAR 上传 magic bytes。', authorId: u('l3_xu')?.id ?? null, authorName: '徐云 (L3)', isInternal: false, createdAt: hoursAgo(40) },
        { content: '【内部】维护窗口确定：周六凌晨 02:00-04:00。届时三台实例依次升级到 8.5.10。已通知 wiki 业务方。', authorId: u('manager_liu')?.id ?? null, authorName: '刘经理', isInternal: true, createdAt: hoursAgo(20) },
      )
      timeline.push(
        { action: 'AI_ANALYZED', description: 'AI 基于 CVE 情报自动生成处置建议', performedById: null, performedByName: 'SignalDesk AI', isAutomatic: true, createdAt: hoursAgo(47) },
        { action: 'ESCALATED', description: '工单升级至 L3（CVSS 8.3 高危）', performedById: u('manager_liu')?.id ?? null, performedByName: '刘经理', metadata: { from: 'L2', to: 'L3' }, createdAt: hoursAgo(45) },
        { action: 'STATUS_CHANGED', description: '状态变更: TRIAGE → IN_PROGRESS', performedById: u('l3_chen')?.id ?? null, performedByName: '陈安 (L3)', metadata: { from: 'TRIAGE', to: 'IN_PROGRESS' }, createdAt: hoursAgo(44) },
      )
      break

    case 'TKT-202604-000032': // NetScaler CVE in-the-wild
      comments.push(
        { content: `【紧急】CISA KEV 已收录，要求联邦机构 ${rand(7, 14)} 天内修复。我司 NetScaler ADC 13.1-58.30 命中漏洞范围。`, authorId: u('l3_xu')?.id ?? null, authorName: '徐云 (L3)', isInternal: false, createdAt: hoursAgo(8) },
        { content: '【内部】已联系网络组评估临时下线 NetScaler 的可行性。当前所有外部业务流量经此设备，下线风险极高。倾向走"业务侧切换 + 升级"路径。', authorId: u('manager_zhu')?.id ?? null, authorName: '朱总监', isInternal: true, createdAt: hoursAgo(4) },
      )
      timeline.push(
        { action: 'AI_ANALYZED', description: 'AI 自动接入 CISA KEV 情报源生成响应建议', performedById: null, performedByName: 'SignalDesk AI', isAutomatic: true, createdAt: hoursAgo(10) },
      )
      break

    case 'TKT-202604-000033': // FortiSIEM
      comments.push(
        { content: 'FortiSIEM 6.7.4 命中漏洞范围。讽刺的是漏洞在 SIEM 本身。已限制 SIEM 管理界面仅 jumpbox-01 可访问，并启用 IP 白名单。', authorId: u('l2_huang')?.id ?? null, authorName: '黄磊 (L2)', isInternal: false, createdAt: hoursAgo(60) },
        { content: '厂商已发布补丁 7.3.2，正在测试环境验证升级影响。预计本周五前完成生产环境升级。', authorId: u('l2_huang')?.id ?? null, authorName: '黄磊 (L2)', isInternal: false, createdAt: hoursAgo(20) },
      )
      timeline.push(
        { action: 'COMMENTED', description: '黄磊 (L2) 添加了评论', performedById: u('l2_huang')?.id ?? null, performedByName: '黄磊 (L2)', createdAt: hoursAgo(60) },
      )
      break

    case 'TKT-202604-000035': // xz-utils
      comments.push(
        { content: '资产扫描：服务器中存在 xz-utils 5.6.0 / 5.6.1 的实例 0 台。我司基线 OS 镜像使用 xz-utils 5.4.6，未受影响。', authorId: u('l3_ma')?.id ?? null, authorName: '马征 (L3)', isInternal: false, createdAt: daysAgo(17) },
        { content: '虽然主机层面无感染，但已在所有 CI/CD 镜像构建流水线中加入 xz 版本校验拦截，防止误用受影响版本的容器镜像。', authorId: u('l3_ma')?.id ?? null, authorName: '马征 (L3)', isInternal: false, createdAt: daysAgo(16) },
        { content: '【内部】事件复盘：本次响应耗时 6h 完成全量资产扫描，比上次 Log4j 事件提速 70%。资产清单实时性是关键。', authorId: u('manager_zhu')?.id ?? null, authorName: '朱总监', isInternal: true, createdAt: daysAgo(15) },
      )
      timeline.push(
        { action: 'AI_ANALYZED', description: 'AI 基于威胁情报自动关联资产清单', performedById: null, performedByName: 'SignalDesk AI', isAutomatic: true, createdAt: daysAgo(18) },
        { action: 'STATUS_CHANGED', description: '状态变更: NEW → IN_PROGRESS', performedById: u('l3_ma')?.id ?? null, performedByName: '马征 (L3)', metadata: { from: 'NEW', to: 'IN_PROGRESS' }, createdAt: daysAgo(18) },
        { action: 'STATUS_CHANGED', description: '状态变更: IN_PROGRESS → RESOLVED', performedById: u('l3_ma')?.id ?? null, performedByName: '马征 (L3)', metadata: { from: 'IN_PROGRESS', to: 'RESOLVED' }, createdAt: daysAgo(15) },
      )
      break
  }

  return { comments, timeline }
}
