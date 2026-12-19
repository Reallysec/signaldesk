// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable no-console -- 种子脚本是 CLI 工具，进度输出走 stdout 是正确做法 */
/**
 * Operations 模块所需的运营数据：
 *  - AuditLog（200+）
 *  - AIConfig + AIAudit（豆包默认 + DeepSeek 备用 + 50 条调用历史）
 *  - WebhookConfig（GitHub Actions / Jenkins / Slack）
 *  - NotificationChannel（Teams / Feishu / DingTalk / WeCom）
 *  - AssignmentRule + AssignmentHistory
 *  - AutomationRule
 */
import type { PrismaClient, User } from '@prisma/client'
import { daysAgo, hoursAgo, pick, rand } from './helpers'

// ============================================================
// AuditLog
// ============================================================

const AUDIT_TEMPLATES = [
  // type, action, severity, description-template
  ['LOGIN', 'user.login', 'INFO', '用户登录系统'],
  ['LOGIN', 'user.login.failed', 'WARNING', '用户登录失败（密码错误）'],
  ['LOGIN', 'user.logout', 'INFO', '用户主动注销'],
  ['LOGIN', '2fa.verified', 'INFO', '2FA 验证通过'],
  ['LOGIN', '2fa.failed', 'WARNING', '2FA 验证失败'],
  ['TICKET_CREATE', 'ticket.create', 'INFO', '创建工单'],
  ['TICKET_STATUS', 'ticket.status.change', 'INFO', '工单状态变更'],
  ['TICKET_STATUS', 'ticket.assign', 'INFO', '工单分配'],
  ['TICKET_STATUS', 'ticket.comment', 'INFO', '添加工单评论'],
  ['TICKET_STATUS', 'ticket.escalate', 'WARNING', '工单升级'],
  ['TICKET_DELETE', 'ticket.delete', 'WARNING', '删除工单'],
  ['CONFIG_CREATE', 'config.create', 'INFO', '创建配置'],
  ['CONFIG_DELETE', 'config.delete', 'WARNING', '删除配置'],
  ['CONFIG_CREATE', 'sla.update', 'INFO', '更新 SLA 规则'],
  ['CONFIG_CREATE', 'webhook.create', 'INFO', '创建 Webhook'],
  ['CONFIG_CREATE', 'ai.test', 'INFO', '测试 AI 连接'],
  ['CONFIG_CREATE', 'permission.change', 'WARNING', '用户权限变更'],
] as const

const IPS = ['10.0.10.7', '10.0.10.18', '10.0.10.22', '10.0.11.5', '10.0.11.12', '10.0.12.3', '10.0.12.8', '10.0.0.100']
const UA_LIST = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605',
  'Mozilla/5.0 (X11; Linux x86_64) Firefox/121.0',
]

export async function seedAuditLogs(
  prisma: PrismaClient,
  tenantId: string,
  userMap: Record<string, User>
) {
  const users = Object.values(userMap).filter((u) => u.role !== 'CUSTOMER_USER')
  if (users.length === 0) return 0

  const logs: any[] = []
  for (let i = 0; i < 240; i++) {
    const tpl = pick(AUDIT_TEMPLATES)
    const user = pick(users)
    const dayOffset = Math.random() < 0.5 ? rand(0, 3) : rand(4, 30)
    const createdAt = daysAgo(dayOffset)
    const success = tpl[1].includes('failed') ? false : Math.random() > 0.05

    let resourceType: string | null = null
    let resourceId: string | null = null
    let resourceName: string | null = null
    if (tpl[0].startsWith('TICKET')) {
      resourceType = 'Ticket'
      resourceId = `tkt-${rand(1, 35)}`
      resourceName = `TKT-202604-${String(rand(1, 35)).padStart(6, '0')}`
    } else if (tpl[0] === 'CONFIG_CREATE' || tpl[0] === 'CONFIG_DELETE') {
      resourceType = pick(['SlaRule', 'AssignmentRule', 'WebhookConfig', 'AIConfig', 'NotificationChannel'])
      resourceId = `cfg-${rand(1, 20)}`
    }

    logs.push({
      tenantId,
      userId: user.id,
      userName: user.name,
      type: tpl[0],
      // action 与代码里 writeAuditLog 同口径是中文短句，tpl[1] 的点分码只用来推路径
      action: tpl[3],
      description: tpl[3],
      severity: tpl[2] as any,
      resourceType,
      resourceId,
      resourceName,
      ipAddress: pick(IPS),
      userAgent: pick(UA_LIST),
      method: pick(['POST', 'PUT', 'DELETE', 'GET']),
      path: tpl[0].startsWith('TICKET')
        ? `/api/tickets/${resourceId}`
        : tpl[1] === 'user.login' || tpl[1] === 'user.login.failed'
          ? '/api/auth/signin'
          : '/api/' + tpl[1].split('.')[0],
      statusCode: success ? 200 : pick([400, 401, 403, 500]),
      duration: rand(20, 800),
      success,
      errorMessage: success ? null : pick(['Invalid credentials', 'Permission denied', 'Resource not found', 'Internal server error']),
      createdAt,
    })
  }

  // 批量插入提速
  await prisma.auditLog.createMany({ data: logs })
  console.log(`Created ${logs.length} audit logs`)
  return logs.length
}

// ============================================================
// AI Configs + AIAudit
// ============================================================

export async function seedAIConfigs(prisma: PrismaClient, tenantId: string, adminId: string) {
  const configs = [
    {
      name: '豆包 1.5 Pro（生产默认）',
      description: '主用模型，负责工单 AI 摘要 / 自动分类 / 威胁情报关联',
      provider: 'DOUBAO',
      status: 'ACTIVE' as const,
      isDefault: true,
      auth: { apiKey: 'sk-example', organizationId: '' },
      modelParams: { model: 'ep-20250101000000-demo1', maxTokens: 4096, temperature: 0.3, topP: 0.9, stopSequences: [] },
      endpoint: { baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', timeout: 30000 },
      features: { summaryEnabled: true, classificationEnabled: true, threatIntelEnabled: true },
      rateLimit: { enabled: true, maxRequestsPerMinute: 60, maxTokensPerDay: 2_000_000 },
      totalRequestsMade: 8742,
      totalTokensUsed: 14_236_891,
      lastUsedAt: hoursAgo(rand(1, 6)),
      lastTestedAt: daysAgo(2),
      lastTestResult: { success: true, responseTimeMs: 412, model: 'ep-20250101000000-demo1', sample: '连接正常' },
    },
    {
      name: 'DeepSeek-V3（备用 / 长上下文）',
      description: '日志深度分析、代码审计任务的备用通道，128K 上下文',
      provider: 'DEEPSEEK',
      status: 'ACTIVE' as const,
      isDefault: false,
      auth: { apiKey: 'sk-***-deepseek-redacted', organizationId: '' },
      modelParams: { model: 'deepseek-chat', maxTokens: 8192, temperature: 0.2, topP: 0.85, stopSequences: [] },
      endpoint: { baseUrl: 'https://api.deepseek.com/v1', timeout: 60000 },
      features: { summaryEnabled: true, classificationEnabled: false, threatIntelEnabled: true },
      rateLimit: { enabled: true, maxRequestsPerMinute: 30, maxTokensPerDay: 1_000_000 },
      totalRequestsMade: 1247,
      totalTokensUsed: 4_891_023,
      lastUsedAt: hoursAgo(18),
      lastTestedAt: daysAgo(5),
      lastTestResult: { success: true, responseTimeMs: 892, model: 'deepseek-chat' },
    },
    {
      name: '通义千问 Plus（实验中）',
      description: '中文工单语义理解评估中，未启用',
      provider: 'QWEN',
      status: 'INACTIVE' as const,
      isDefault: false,
      auth: { apiKey: 'sk-***-qwen-redacted', organizationId: '' },
      modelParams: { model: 'qwen-plus', maxTokens: 6144, temperature: 0.3, topP: 0.9, stopSequences: [] },
      endpoint: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', timeout: 30000 },
      features: { summaryEnabled: true, classificationEnabled: true, threatIntelEnabled: false },
      rateLimit: { enabled: true, maxRequestsPerMinute: 20, maxTokensPerDay: 200_000 },
      totalRequestsMade: 47,
      totalTokensUsed: 12_456,
      lastUsedAt: daysAgo(15),
    },
  ]

  for (const cfg of configs) {
    await prisma.aIConfig.create({
      data: { tenantId, ...cfg, createdBy: adminId } as any,
    })
  }
  console.log(`Created ${configs.length} AI configs (Doubao default + DeepSeek + Qwen)`)

  // AIAudit — 模拟 50 条 AI 调用历史
  const opTypes = ['summary', 'mcp_query', 'classification', 'threat_intel', 'handling_steps']
  const audits: any[] = []
  for (let i = 0; i < 60; i++) {
    const op = pick(opTypes)
    const provider = Math.random() < 0.85 ? 'DOUBAO' : 'DEEPSEEK'
    const model = provider === 'DOUBAO' ? 'ep-20250101000000-demo1' : 'deepseek-chat'
    const success = Math.random() > 0.04
    audits.push({
      tenantId,
      operationType: op,
      provider,
      model,
      prompt: op === 'summary'
        ? '请基于以下工单标题和描述生成 SOC 工单摘要…'
        : op === 'mcp_query'
          ? '将"近 24h 内 admin 账号失败登录次数 > 50 的源 IP"转换为 Splunk SPL'
          : op === 'classification'
            ? '为以下工单选择最合适的分类（钓鱼/恶意软件/暴力破解/数据泄露/漏洞）'
            : op === 'threat_intel'
              ? '查询以下 IP/domain/hash 在 VirusTotal/AbuseIPDB 的情报…'
              : '基于工单内容生成处置步骤清单',
      systemPrompt: '你是 SignalDesk 的 SOC 助手，输出必须使用中文，结构化、可执行。',
      response: success ? '已生成结构化结果（截断）' : '',
      tokensUsed: rand(800, 6000),
      cost: rand(1, 30) / 1000,
      durationMs: rand(400, 4500),
      success,
      error: success ? null : pick(['Rate limit exceeded', 'Connection timeout', 'Invalid API key']),
      createdAt: daysAgo(rand(0, 14)),
    })
  }
  await prisma.aIAudit.createMany({ data: audits })
  console.log(`Created ${audits.length} AI audit entries`)
}

// ============================================================
// Webhook / NotificationChannel
// ============================================================

export async function seedIntegrations(prisma: PrismaClient, tenantId: string, adminId: string) {
  // WebhookConfig — 入站接收
  const webhooks = [
    {
      name: 'GitLab CI/CD 安全扫描结果',
      description: '接收 GitLab CI 流水线中 SAST / SCA 扫描发现的高危漏洞，自动建工单',
      eventTypes: ['scan.high', 'scan.critical', 'sca.vuln'],
      status: 'ACTIVE' as const,
      requestCount: 487,
      successCount: 481,
      failureCount: 6,
      lastSuccessAt: hoursAgo(3),
    },
    {
      name: 'Wazuh 告警转发',
      description: '从 Wazuh manager 推送 level >= 10 的告警到 SignalDesk',
      eventTypes: ['alert.high', 'alert.critical'],
      status: 'ACTIVE' as const,
      requestCount: 8930,
      successCount: 8907,
      failureCount: 23,
      lastSuccessAt: hoursAgo(0.05),
    },
    {
      name: 'CrowdStrike Falcon Webhook',
      description: 'EDR 检测到的真阳性事件',
      eventTypes: ['detection.high', 'detection.critical'],
      status: 'ACTIVE' as const,
      requestCount: 124,
      successCount: 124,
      failureCount: 0,
      lastSuccessAt: hoursAgo(8),
    },
  ]

  for (const w of webhooks) {
    await prisma.webhookConfig.create({
      data: {
        tenantId,
        ...w,
        secret: 'whsec_' + Math.random().toString(36).slice(2, 18),
        signatureAlgorithm: 'HMAC_SHA256',
        signatureHeader: 'X-Signature',
        verifySignature: true,
        payloadMapping: {
          title: 'data.alert.title',
          description: 'data.alert.description',
          priority: 'data.alert.severity',
          source: 'API',
        },
        defaultValues: { source: 'API', currentLevel: 'L1' },
        lastRequestAt: hoursAgo(rand(1, 24)),
        createdBy: adminId,
      },
    })
  }
  console.log(`Created 1 email config + ${webhooks.length} webhook configs`)

  // NotificationChannel — IM 推送渠道
  const channels = [
    {
      name: 'Microsoft Teams - SOC 一线频道',
      type: 'TEAMS' as const,
      webhookUrl: 'https://company.webhook.office.com/webhookb2/***',
      events: ['ticket.created', 'ticket.escalated', 'sla.breach', 'alert.critical'],
      lastTestedAt: daysAgo(7),
      lastTestResult: true,
    },
    {
      name: '飞书 - SOC 应急响应群',
      type: 'FEISHU' as const,
      webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/***',
      events: ['ticket.created', 'sla.breach', 'alert.critical'],
      lastTestedAt: daysAgo(3),
      lastTestResult: true,
    },
    {
      name: '钉钉 - SOC 经理群',
      type: 'DINGTALK' as const,
      webhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=***',
      events: ['ticket.escalated', 'sla.breach'],
      lastTestedAt: daysAgo(14),
      lastTestResult: true,
    },
    {
      name: '企微 - 全员安全公告',
      type: 'WECOM' as const,
      webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=***',
      events: ['security.notice'],
      lastTestedAt: daysAgo(30),
      lastTestResult: false,
      lastTestError: 'Invalid webhook key',
    },
  ]

  for (const ch of channels) {
    await prisma.notificationChannel.create({
      data: {
        tenantId,
        ...ch,
        description: `${ch.type} 集成 — 推送 ${ch.events.length} 类事件`,
        enabled: ch.lastTestResult ?? true,
        config: { template: 'default' },
        createdById: adminId,
        createdByName: '系统管理员',
      } as any,
    })
  }
  console.log(`Created ${channels.length} notification channels`)
}

// ============================================================
// Assignment Rules + History
// ============================================================

export async function seedAssignmentRules(
  prisma: PrismaClient,
  tenantId: string,
  userMap: Record<string, User>
) {
  const rules = [
    {
      name: 'P1 紧急工单直送 L3',
      description: 'CRITICAL / P1 工单跳过 L1 / L2，直接由 L3 专家组接单',
      priority: 100,
      strategy: 'SKILL_MATCH' as const,
      targetGroup: 'l3-expert',
      conditions: [{ field: 'priority', operator: 'eq', value: 'P1' }],
      skillRequirements: [{ skill: 'ir-leadership', level: 'expert', weight: 1.0 }],
      isDefault: false,
      isActive: true,
    },
    {
      name: '钓鱼类工单分流给反钓鱼专才',
      description: 'category = 钓鱼攻击 时按技能匹配分配',
      priority: 80,
      strategy: 'SKILL_MATCH' as const,
      targetGroup: 'l1-triage',
      conditions: [{ field: 'category', operator: 'eq', value: '钓鱼攻击' }],
      skillRequirements: [{ skill: 'phishing', level: 'intermediate', weight: 0.8 }],
      isActive: true,
    },
    {
      name: 'CVE 漏洞类工单 → L2 调查组',
      description: 'category = 漏洞管理 时分配到 L2',
      priority: 70,
      strategy: 'LEAST_LOADED' as const,
      targetGroup: 'l2-investigation',
      conditions: [{ field: 'category', operator: 'eq', value: '漏洞管理' }],
      skillRequirements: [],
      isActive: true,
    },
    {
      name: '客户上报工单关联客户负责人',
      description: 'source = CUSTOMER 时按客户归属直送',
      priority: 60,
      strategy: 'CUSTOMER_OWNER' as const,
      targetGroup: 'l1-triage',
      conditions: [{ field: 'source', operator: 'eq', value: 'CUSTOMER' }],
      skillRequirements: [],
      isActive: true,
    },
    {
      name: '默认轮询分配',
      description: '兜底规则：所有未匹配的工单走 L1 一线轮询',
      priority: 0,
      strategy: 'ROUND_ROBIN' as const,
      targetGroup: 'l1-triage',
      conditions: [],
      skillRequirements: [],
      isActive: true,
      isDefault: true,
    },
  ]

  for (const r of rules) {
    await prisma.assignmentRule.create({
      data: {
        tenantId,
        ...r,
        fallbackGroups: r.targetGroup === 'l3-expert' ? ['l2-investigation'] : ['l1-triage'],
        respectMaxWip: true,
        respectWorkSchedule: true,
        onlyAvailableUsers: false,
      } as any,
    })
  }
  console.log(`Created ${rules.length} assignment rules`)

  // AssignmentHistory — 模拟历史
  const candidates = ['l1_zhang', 'l1_li', 'l2_wang', 'l3_chen', 'l1_zhao', 'l2_zheng', 'l3_xu'].filter((u) => userMap[u])
  if (candidates.length === 0) return

  const tickets = await prisma.ticket.findMany({
    where: { tenantId, assigneeId: { not: null } },
    select: { id: true, ticketNumber: true, assigneeId: true, createdAt: true },
    take: 50,
  })

  const history: any[] = []
  for (const t of tickets) {
    const candidate = userMap[pick(candidates)]
    if (!candidate) continue
    history.push({
      tenantId,
      ticketId: t.id,
      ticketNumber: t.ticketNumber,
      ruleName: pick([
        'P1 紧急工单直送 L3',
        '钓鱼类工单分流给反钓鱼专才',
        'CVE 漏洞类工单 → L2 调查组',
        '默认轮询分配',
      ]),
      strategy: pick(['LEAST_LOADED', 'SKILL_MATCH', 'ROUND_ROBIN']) as any,
      assignedToId: t.assigneeId!,
      assignedToName: '系统分配',
      assignmentGroup: pick(['l1-triage', 'l2-investigation', 'l3-expert']),
      matchedConditions: ['priority=P1', 'category=漏洞管理'].slice(0, rand(0, 2)),
      candidateScores: {
        [candidate.username]: rand(70, 95),
        [pick(candidates)]: rand(40, 70),
      },
      selectionReason: pick([
        '按 LEAST_LOADED 选择 WIP 最低的候选人',
        '技能匹配度最高（phishing + edr-triage）',
        '轮询命中下一位',
      ]),
      isAutomatic: true,
      assignedAt: new Date(t.createdAt.getTime() + rand(2, 30) * 60_000),
      createdAt: new Date(t.createdAt.getTime() + rand(2, 30) * 60_000),
    })
  }
  await prisma.assignmentHistory.createMany({ data: history })
  console.log(`Created ${history.length} assignment history entries`)
}

// ============================================================
// AutomationRule
// ============================================================

export async function seedAutomationRules(prisma: PrismaClient, tenantId: string, adminId: string) {
  const rules = [
    {
      name: 'P1 工单自动通知 SOC 经理',
      description: '工单创建时若 priority=P1 自动 IM 通知',
      status: 'ACTIVE' as const,
      trigger: 'TICKET_CREATED' as const,
      triggerConfig: null,
      conditions: { all: [{ field: 'priority', operator: 'eq', value: 'P1' }] },
      actions: [
        { type: 'send_notification', channel: 'IN_APP', target: 'managers', content: 'P1 工单 {{ticketNumber}}：{{title}}' },
        { type: 'send_notification', channel: 'IN_APP', target: 'l3-expert', content: 'P1 工单 {{ticketNumber}} 需要 L3 关注' },
      ],
      priority: 100,
      executionCount: 47,
      successCount: 47,
      failureCount: 0,
      lastExecutedAt: hoursAgo(8),
    },
    {
      name: 'SLA 即将违约 -15 分钟告警',
      description: '在 SLA 截止前 15 分钟发送提醒',
      status: 'ACTIVE' as const,
      trigger: 'SLA_WARNING' as const,
      conditions: { all: [{ field: 'minutesToBreach', operator: 'eq', value: 15 }] },
      actions: [
        { type: 'send_notification', channel: 'IN_APP', target: 'assignee' },
        { type: 'add_comment', content: 'SLA 即将违约，请尽快推进。' },
      ],
      priority: 90,
      executionCount: 312,
      successCount: 308,
      failureCount: 4,
      lastExecutedAt: hoursAgo(0.5),
    },
    {
      name: '高危漏洞工单自动同步资产清单',
      description: 'category = 漏洞管理 时自动反查资产、补充关联资产 ID',
      status: 'ACTIVE' as const,
      trigger: 'TICKET_CREATED' as const,
      conditions: { all: [{ field: 'category', operator: 'eq', value: '漏洞管理' }] },
      actions: [
        { type: 'add_comment', content: '已自动关联资产清单（详见关联资产标签页）' },
        { type: 'add_tag', tags: ['auto-asset-linked'] },
      ],
      priority: 70,
      executionCount: 18,
      successCount: 18,
      failureCount: 0,
      lastExecutedAt: hoursAgo(48),
    },
    {
      // 原本这条是 siem_close_alerts。产品没有反向关闭 SIEM 告警的接口，
      // 那个动作类型已在校验层被拒绝（见
      // server/services/automation.ts 的 actionSchema）。这里换成能真正落地的动作，
      // 等 SIEM 写回能力补齐后再改回去。
      name: '工单解决后标记待同步 SIEM',
      description: '工单 IN_PROGRESS → RESOLVED 且有关联告警时打标，供后续 SIEM 回写',
      status: 'ACTIVE' as const,
      trigger: 'TICKET_STATUS_CHANGED' as const,
      triggerConfig: { fromStatus: 'IN_PROGRESS', toStatus: 'RESOLVED' },
      conditions: { all: [{ field: 'relatedAlertIds', operator: 'not_empty' }] },
      actions: [
        { type: 'add_tag', tags: ['siem-close-pending'] },
        { type: 'add_comment', content: '工单已解决，关联告警待回写 SIEM。' },
      ],
      priority: 50,
      executionCount: 89,
      successCount: 84,
      failureCount: 5,
      lastExecutedAt: hoursAgo(12),
    },
  ]

  for (const r of rules) {
    await prisma.automationRule.create({
      data: {
        tenantId,
        ...r,
        createdById: adminId,
        createdByName: '系统管理员',
        stopOnMatch: false,
      } as any,
    })
  }
  console.log(`Created ${rules.length} automation rules`)
}
