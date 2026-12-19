// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable no-console -- 种子脚本是 CLI 工具，进度输出走 stdout 是正确做法 */
/**
 * 英文数据集的补充部分：问题与变更、审批、AI 配置与调用审计、Webhook 与通知渠道、
 * 报表记录与定时订阅、历史已结单模板。
 *
 * why 单独一个文件：data.ts 已经上千行，这些是教程截图要用到、英文租户此前完全空着的页面；
 * 形状照中文数据集（seed-data/operations.ts、knowledge-itsm.ts、notifications.ts），文案另写，
 * 演示数据不做双语切换。
 * 重复执行安全：每类先删本租户旧行再建。
 */
import type { PrismaClient } from '@prisma/client'
import type { HistoryTemplate, HistoryText } from '../history'

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000)
const daysAgo = (d: number) => hoursAgo(d * 24)
const rand = (min: number, max: number) => Math.floor(Math.random() * (max - min + 1)) + min
const pick = <T,>(arr: readonly T[]) => arr[Math.floor(Math.random() * arr.length)]

export const HISTORY_EN: { templates: HistoryTemplate[]; text: HistoryText } = {
  templates: [
    { title: 'Impossible-travel VPN sign-in, confirmed as employee travel', category: 'Identity', subcategory: 'Anomalous sign-in', priority: 'P3', source: 'SIEM' },
    { title: 'Coin miner detected on office workstation, isolated and cleaned', category: 'Malware', subcategory: 'Cryptominer', priority: 'P2', source: 'SIEM' },
    { title: 'Invoice-themed phishing wave against finance mailboxes', category: 'Phishing', subcategory: 'Credential harvesting', priority: 'P2', source: 'SIEM' },
    { title: 'SQL injection scan against public web tier', category: 'Initial Access', subcategory: 'Web exploitation', priority: 'P3', source: 'SIEM' },
    { title: 'Domain account lockouts from repeated bad passwords', category: 'Credential Access', subcategory: 'Password spraying', priority: 'P2', source: 'SIEM' },
    { title: 'Server beaconing to known C2 address, egress blocked', category: 'Malicious Communication', subcategory: 'C2 beacon', priority: 'P1', source: 'SIEM' },
    { title: 'Storage bucket made public by mistake, access revoked', category: 'Impact', subcategory: 'Cloud misconfiguration', priority: 'P1', source: 'API' },
    { title: 'OpenSSH critical vulnerability triage and patch check', category: 'Vulnerability Management', subcategory: 'CVE', priority: 'P3', source: 'MANUAL' },
    { title: 'Bastion access request for new starter', category: 'Service Request', subcategory: 'Access request', priority: 'P4', source: 'CUSTOMER' },
    { title: 'Firewall rule change review', category: 'Service Request', subcategory: 'Change review', priority: 'P4', source: 'MANUAL' },
    { title: 'EDR agent offline on remote laptops', category: 'Execution', subcategory: 'EDR health', priority: 'P4', source: 'API' },
    { title: 'Weak password remediation sign-off', category: 'Identity', subcategory: 'Weak password', priority: 'P3', source: 'MANUAL' },
  ],
  text: {
    created: (by) => `Ticket created by ${by}`,
    assigned: (to) => `Auto-assigned to ${to}`,
    resolved: 'Status changed: In progress to Resolved',
    closed: 'Status changed: Resolved to Closed',
  },
}

export const CSAT_COMMENTS_EN = [null, null, 'Quick turnaround', 'Clear explanation, thanks', 'Took a while to hear back'] as const

interface Ctx {
  tenantId: string
  admin: { id: string; name: string }
  ticketIds: string[]
}

export async function seedEnExtras(prisma: PrismaClient, ctx: Ctx) {
  await seedItsm(prisma, ctx)
  await seedApprovals(prisma, ctx)
  await seedAi(prisma, ctx)
  await seedIntegrations(prisma, ctx)
  await seedReports(prisma, ctx)
}

function monthKey(d = new Date()) {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`
}

/** 编号计数器推到已用值之后，运行时新建的问题 / 变更不撞号 */
async function bumpCounter(prisma: PrismaClient, tenantId: string, key: string, seq: number) {
  await prisma.$executeRaw`
    INSERT INTO "TicketCounter" ("tenantId", "dateStr", "seq", "createdAt", "updatedAt")
    VALUES (${tenantId}, ${key}, ${seq}, NOW(), NOW())
    ON CONFLICT ("tenantId", "dateStr")
    DO UPDATE SET "seq" = GREATEST("TicketCounter"."seq", ${seq}), "updatedAt" = NOW()
  `
}

async function seedItsm(prisma: PrismaClient, { tenantId, admin, ticketIds }: Ctx) {
  await prisma.changeRequest.deleteMany({ where: { tenantId } })
  await prisma.problem.deleteMany({ where: { tenantId } })
  const m = monthKey()
  const num = (p: string, i: number) => `${p}-${m}-${String(i).padStart(6, '0')}`

  const problems = [
    {
      title: 'Mail gateway flags internal forwards as outbound',
      description: 'Internal forwards trip the DLP policy as outbound mail; 30+ false-positive tickets in the last month.',
      status: 'KNOWN_ERROR' as const, priority: 'P2' as const,
      rootCause: 'The gateway internal-domain list is missing the subdomains added after the acquisition.',
      workaround: 'Allow-list the new subdomains on the gateway; the permanent fix ships in the vendor patch.',
      ticketIds: ticketIds.slice(0, 3),
    },
    {
      title: 'VPN concentrator drops sessions at morning peak',
      description: 'Mass disconnects between 09:00 and 10:00, worst for wireless users in the office.',
      status: 'INVESTIGATING' as const, priority: 'P2' as const,
      rootCause: null, workaround: null,
      ticketIds: ticketIds.slice(3, 5),
    },
    {
      title: 'EDR and backup agent scan each other, CPU pinned',
      description: 'During the backup window EDR real-time scanning and the backup agent scan each other\'s files.',
      status: 'RESOLVED' as const, priority: 'P3' as const,
      rootCause: 'Neither side excluded the other\'s working directory.',
      workaround: 'Mutual exclusions added; CPU back to normal.',
      ticketIds: [] as string[],
    },
  ]
  const problemIds: string[] = []
  for (const [i, p] of problems.entries()) {
    const row = await prisma.problem.create({
      data: {
        tenantId, problemNumber: num('PRB', i + 1), ...p,
        createdById: admin.id, createdByName: admin.name,
        resolvedAt: p.status === 'RESOLVED' ? daysAgo(4) : null,
      },
    })
    problemIds.push(row.id)
  }

  const changes = [
    {
      title: 'Upgrade mail gateway to 12.4 (internal-domain fix)',
      description: 'Vendor 12.4 fixes internal-domain matching in multi-domain setups.',
      type: 'NORMAL' as const, status: 'PENDING_APPROVAL' as const, risk: 'MEDIUM' as const,
      implementationPlan: 'Rolling upgrade of both gateways in the maintenance window, snapshot first, verify mail flow per node.',
      rollbackPlan: 'Keep the pre-upgrade snapshot; roll back to 12.3 within 30 minutes and fail over if needed.',
      problemId: problemIds[0],
    },
    {
      title: 'Firewall cleanup: retire 47 rules with zero hits',
      description: 'Rules with no hits in six months, retired to shrink the exposed surface.',
      type: 'STANDARD' as const, status: 'SCHEDULED' as const, risk: 'LOW' as const,
      implementationPlan: 'Disable and observe for 7 days, then delete.',
      rollbackPlan: 'Re-enable during the observation window; restore from config backup after deletion.',
      problemId: null,
    },
    {
      title: 'Emergency Confluence upgrade (CVE-2024-21683)',
      description: 'RCE exploited in the wild, handled as an emergency change.',
      type: 'EMERGENCY' as const, status: 'COMPLETED' as const, risk: 'HIGH' as const,
      implementationPlan: 'Stop service, back up data directory, upgrade, re-verify version and exploitability.',
      rollbackPlan: 'Data directory and database backed up together; full rollback on failure.',
      problemId: null,
    },
  ]
  for (const [i, c] of changes.entries()) {
    await prisma.changeRequest.create({
      data: { tenantId, changeNumber: num('CHG', i + 1), ...c, createdById: admin.id, createdByName: admin.name },
    })
  }
  await bumpCounter(prisma, tenantId, `PRB-${m}`, problems.length)
  await bumpCounter(prisma, tenantId, `CHG-${m}`, changes.length)
  console.log('Problems: %d, changes: %d', problems.length, changes.length)
}

async function seedApprovals(prisma: PrismaClient, { tenantId, admin, ticketIds }: Ctx) {
  await prisma.approval.deleteMany({ where: { tenantId } })
  const ticket = ticketIds[0]
    ? await prisma.ticket.findUnique({ where: { id: ticketIds[0] }, select: { id: true, ticketNumber: true } })
    : null
  const change = await prisma.changeRequest.findFirst({
    where: { tenantId, status: 'PENDING_APPROVAL' },
    select: { id: true },
  })

  const rows = [
    {
      type: 'CHANGE_AUTHORIZATION' as const, status: 'PENDING' as const,
      title: 'Change authorization: upgrade mail gateway to 12.4',
      reason: 'Fixes the internal-domain misclassification behind 30+ false-positive tickets a month.',
      resourceType: 'CHANGE', resourceId: change?.id ?? 'unknown', decided: false,
      steps: [
        { stepIndex: 1, approverRole: 'SOC_MANAGER', status: 'PENDING' as const, comment: null },
        { stepIndex: 2, approverRole: 'OPS_ADMIN', status: 'PENDING' as const, comment: null },
      ],
    },
    {
      type: 'TICKET_CLOSE' as const, status: 'APPROVED' as const,
      title: `Close approval: ${ticket?.ticketNumber ?? 'ticket'}`,
      reason: 'Confirmed false positive; handling notes and evidence attached.',
      resourceType: 'TICKET', resourceId: ticket?.id ?? 'unknown', decided: true,
      steps: [{ stepIndex: 1, approverRole: 'SOC_MANAGER', status: 'APPROVED' as const, comment: 'Evidence is sufficient, approved.' }],
    },
    {
      type: 'PERMISSION_REQUEST' as const, status: 'REJECTED' as const,
      title: 'Access request: L1 analyst asks for asset inventory write access',
      reason: 'Would like to update asset owners directly.',
      resourceType: 'USER', resourceId: admin.id, decided: true,
      steps: [{ stepIndex: 1, approverRole: 'OPS_ADMIN', status: 'REJECTED' as const, comment: 'Inventory write access stays with L3 and above; owner changes go through a change request.' }],
    },
  ]
  for (const r of rows) {
    await prisma.approval.create({
      data: {
        tenantId, type: r.type, status: r.status, title: r.title, reason: r.reason,
        resourceType: r.resourceType, resourceId: r.resourceId,
        requestedById: admin.id, requestedByName: admin.name, currentStep: 1,
        decidedAt: r.decided ? daysAgo(1) : null,
        steps: {
          create: r.steps.map((s) => ({
            stepIndex: s.stepIndex, approverRole: s.approverRole, status: s.status, comment: s.comment,
            decidedByName: s.status === 'PENDING' ? null : 'Marisol Reyes',
            decidedAt: s.status === 'PENDING' ? null : daysAgo(1),
          })),
        },
      },
    })
  }
  console.log('Approvals: %d', rows.length)
}

async function seedAi(prisma: PrismaClient, { tenantId, admin }: Ctx) {
  await prisma.aIConfig.deleteMany({ where: { tenantId } })
  await prisma.aIAudit.deleteMany({ where: { tenantId } })
  const configs = [
    {
      name: 'OpenAI GPT-4.1 (production default)',
      description: 'Primary model for ticket summaries, classification and closing reports',
      provider: 'OPENAI', status: 'ACTIVE' as const, isDefault: true,
      auth: { apiKey: 'sk-***-redacted-in-seed', organizationId: '' },
      modelParams: { model: 'gpt-4.1', maxTokens: 4096, temperature: 0.3, topP: 0.9, stopSequences: [] },
      endpoint: { baseUrl: 'https://api.openai.com/v1', timeout: 30000 },
      features: { summaryEnabled: true, classificationEnabled: true, threatIntelEnabled: true },
      rateLimit: { enabled: true, maxRequestsPerMinute: 60, maxTokensPerDay: 2_000_000 },
      totalRequestsMade: 5318, totalTokensUsed: 9_842_117,
      lastUsedAt: hoursAgo(2), lastTestedAt: daysAgo(2),
      lastTestResult: { success: true, responseTimeMs: 486, model: 'gpt-4.1', sample: 'Connection OK' },
    },
    {
      name: 'Anthropic Claude (fallback, long context)',
      description: 'Fallback channel for long log reviews',
      provider: 'ANTHROPIC', status: 'ACTIVE' as const, isDefault: false,
      auth: { apiKey: 'sk-ant-***-redacted', organizationId: '' },
      modelParams: { model: 'claude-sonnet-5-5', maxTokens: 8192, temperature: 0.2, topP: 0.85, stopSequences: [] },
      endpoint: { baseUrl: 'https://api.anthropic.com/v1', timeout: 60000 },
      features: { summaryEnabled: true, classificationEnabled: false, threatIntelEnabled: true },
      rateLimit: { enabled: true, maxRequestsPerMinute: 30, maxTokensPerDay: 1_000_000 },
      totalRequestsMade: 812, totalTokensUsed: 3_104_559,
      lastUsedAt: hoursAgo(20), lastTestedAt: daysAgo(6),
      lastTestResult: { success: true, responseTimeMs: 903, model: 'claude-sonnet-5-5' },
    },
    {
      name: 'Self-hosted Llama (evaluation)',
      description: 'On-prem model under evaluation, not enabled',
      provider: 'CUSTOM', status: 'INACTIVE' as const, isDefault: false,
      auth: { apiKey: '', organizationId: '' },
      modelParams: { model: 'llama-3.3-70b-instruct', maxTokens: 4096, temperature: 0.3, topP: 0.9, stopSequences: [] },
      endpoint: { baseUrl: 'http://llm.northwind.internal:8000/v1', timeout: 60000 },
      features: { summaryEnabled: true, classificationEnabled: true, threatIntelEnabled: false },
      rateLimit: { enabled: false, maxRequestsPerMinute: 20, maxTokensPerDay: 200_000 },
      totalRequestsMade: 31, totalTokensUsed: 9_870,
      lastUsedAt: daysAgo(12),
    },
  ]
  for (const cfg of configs) {
    await prisma.aIConfig.create({ data: { tenantId, ...cfg, createdBy: admin.id } as never })
  }

  const prompts: Record<string, string> = {
    summary: 'Summarize this SOC ticket from its title, description and linked alerts...',
    classification: 'Pick the best category for this ticket (phishing / malware / credential access / data exposure / vulnerability)',
    threat_intel: 'Look up these IPs, domains and hashes in threat intelligence...',
    handling_steps: 'Draft a handling checklist for this ticket',
    closing_report: 'Draft a closing report from the ticket timeline and comments',
  }
  const audits = Array.from({ length: 40 }, () => {
    const op = pick(Object.keys(prompts))
    const openai = Math.random() < 0.85
    const success = Math.random() > 0.05
    return {
      tenantId, operationType: op,
      provider: openai ? 'OPENAI' : 'ANTHROPIC', model: openai ? 'gpt-4.1' : 'claude-sonnet-5-5',
      prompt: prompts[op],
      systemPrompt: 'You are the SignalDesk SOC assistant. Answer in English, structured and actionable.',
      response: success ? 'Structured result generated (truncated)' : '',
      tokensUsed: rand(800, 6000), cost: rand(1, 30) / 1000, durationMs: rand(400, 4500), success,
      error: success ? null : pick(['Rate limit exceeded', 'Connection timeout']),
      createdAt: daysAgo(rand(0, 14)),
    }
  })
  await prisma.aIAudit.createMany({ data: audits as never })
  console.log('AI configs: %d, AI audit entries: %d', configs.length, audits.length)
}

async function seedIntegrations(prisma: PrismaClient, { tenantId, admin }: Ctx) {
  await prisma.webhookConfig.deleteMany({ where: { tenantId } })
  await prisma.notificationChannel.deleteMany({ where: { tenantId } })
  const webhooks = [
    { name: 'GitLab CI security scan results', description: 'SAST / SCA findings from the CI pipeline open tickets automatically', eventTypes: ['scan.high', 'scan.critical', 'sca.vuln'], requestCount: 312, successCount: 309, failureCount: 3, lastSuccessAt: hoursAgo(4) },
    { name: 'Wazuh alert forwarding', description: 'Wazuh manager pushes level 10+ alerts to SignalDesk', eventTypes: ['alert.high', 'alert.critical'], requestCount: 6120, successCount: 6104, failureCount: 16, lastSuccessAt: hoursAgo(0.1) },
    { name: 'CrowdStrike Falcon webhook', description: 'True-positive EDR detections', eventTypes: ['detection.high', 'detection.critical'], requestCount: 88, successCount: 88, failureCount: 0, lastSuccessAt: hoursAgo(9) },
  ]
  for (const w of webhooks) {
    await prisma.webhookConfig.create({
      data: {
        tenantId, ...w, status: 'ACTIVE',
        secret: 'whsec_' + Math.random().toString(36).slice(2, 18),
        signatureAlgorithm: 'HMAC_SHA256', signatureHeader: 'X-Signature', verifySignature: true,
        payloadMapping: { title: 'data.alert.title', description: 'data.alert.description', priority: 'data.alert.severity', source: 'API' },
        defaultValues: { source: 'API', currentLevel: 'L1' },
        lastRequestAt: hoursAgo(rand(1, 24)), createdBy: admin.id,
      } as never,
    })
  }

  const channels = [
    { name: 'Microsoft Teams - SOC triage channel', type: 'TEAMS', webhookUrl: 'https://northwind.webhook.office.com/webhookb2/***', events: ['ticket.created', 'ticket.escalated', 'sla.breach', 'alert.critical'], lastTestedAt: daysAgo(5), lastTestResult: true },
    { name: 'Slack - #incident-response', type: 'SLACK', webhookUrl: 'https://hooks.slack.com/services/***', events: ['ticket.created', 'sla.breach', 'alert.critical'], lastTestedAt: daysAgo(2), lastTestResult: true },
    { name: 'Generic webhook - ITSM bridge', type: 'WEBHOOK', webhookUrl: 'https://itsm.northwind.internal/hooks/signaldesk', events: ['ticket.resolved'], lastTestedAt: daysAgo(21), lastTestResult: false, lastTestError: 'Connection refused' },
  ]
  for (const ch of channels) {
    await prisma.notificationChannel.create({
      data: {
        tenantId, ...ch,
        description: `${ch.type} channel, ${ch.events.length} event types`,
        enabled: ch.lastTestResult, config: { template: 'default' },
        createdById: admin.id, createdByName: admin.name,
      } as never,
    })
  }
  console.log('Webhooks: %d, notification channels: %d', webhooks.length, channels.length)
}

async function seedReports(prisma: PrismaClient, { tenantId, admin }: Ctx) {
  await prisma.report.deleteMany({ where: { tenantId } })
  await prisma.reportSchedule.deleteMany({ where: { tenantId } })
  const now = new Date()
  const recipients = ['reyes@northwind.demo', 'admin@northwind.demo']
  const reports = [
    {
      name: 'Week 38 SOC weekly report', type: 'WEEKLY', status: 'COMPLETED', format: 'CSV',
      startDate: daysAgo(14), endDate: daysAgo(7),
      metrics: { totalTickets: 41, resolved: 36, breached: 3, avgResolveMinutes: 204, slaCompliance: 92.7 },
      generatedAt: daysAgo(7), filePath: '/reports/2026-W38-weekly.csv', fileSize: 48_213,
      recipients, sentByEmail: true, sentAt: daysAgo(7),
    },
    {
      name: 'Week 39 SOC weekly report', type: 'WEEKLY', status: 'COMPLETED', format: 'CSV',
      startDate: daysAgo(7), endDate: now,
      metrics: { totalTickets: 38, resolved: 33, breached: 2, avgResolveMinutes: 188, slaCompliance: 94.7 },
      generatedAt: hoursAgo(3), filePath: '/reports/2026-W39-weekly.csv', fileSize: 45_870,
      recipients, sentByEmail: true, sentAt: hoursAgo(2),
    },
    {
      name: 'August SOC monthly report', type: 'MONTHLY', status: 'COMPLETED', format: 'JSON',
      startDate: new Date(now.getFullYear(), now.getMonth() - 1, 1), endDate: new Date(now.getFullYear(), now.getMonth(), 0),
      metrics: { totalTickets: 163, resolved: 149, breached: 9, avgResolveMinutes: 231, slaCompliance: 94.5 },
      generatedAt: daysAgo(29), filePath: '/reports/2026-08-monthly.json', fileSize: 131_442,
      recipients, sentByEmail: true, sentAt: daysAgo(29),
    },
  ]
  for (const r of reports) {
    await prisma.report.create({ data: { tenantId, ...r, generatedById: admin.id, generatedByName: admin.name } as never })
  }

  const schedules = [
    { name: 'Weekly SOC report', type: 'WEEKLY' as const, format: 'CSV' as const, cronExpression: '0 9 * * 1', lastRunAt: hoursAgo(3) },
    { name: 'Monthly SLA report', type: 'MONTHLY' as const, format: 'JSON' as const, cronExpression: '0 8 1 * *', lastRunAt: daysAgo(29) },
  ]
  for (const s of schedules) {
    await prisma.reportSchedule.create({
      data: { tenantId, ...s, timezone: 'Europe/Berlin', recipients, isActive: true, createdById: admin.id, createdByName: admin.name },
    })
  }
  console.log('Reports: %d, report schedules: %d', reports.length, schedules.length)
}

