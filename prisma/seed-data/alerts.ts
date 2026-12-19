// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable no-console -- 种子脚本是 CLI 工具，进度输出走 stdout 是正确做法 */
/**
 * 真实风格告警数据 — 60 条，含完整 IoC、MITRE 映射、SIEM rawPayload。
 * rawPayload 结构对齐：
 *   - WAZUH: rule + agent + data + decoder
 *   - SPLUNK: _raw + sourcetype + index + host + source
 *   - ELK: @timestamp + event.* + host.* + source.* + winlog.*
 */
import type { PrismaClient } from '@prisma/client'
import {
  daysAgo,
  pick,
  pickN,
  rand,
  fakeSha256,
  SIGMA_RULES,
  INTERNAL_HOSTS,
  INTERNAL_USERNAMES,
  MALICIOUS_IPS,
} from './helpers'

type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO'
type Platform = 'SPLUNK' | 'ELK' | 'WAZUH' | 'OTHER'
type AlertStatus = 'NEW' | 'ACKNOWLEDGED' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED' | 'FALSE_POSITIVE'

const PLATFORMS: Platform[] = ['SPLUNK', 'ELK', 'WAZUH']

// 状态分布权重（让 NEW / IN_PROGRESS 为多数，让仪表盘看起来"正在战斗"）
function weightedStatus(): AlertStatus {
  const r = Math.random()
  if (r < 0.30) return 'NEW'
  if (r < 0.55) return 'ACKNOWLEDGED'
  if (r < 0.80) return 'IN_PROGRESS'
  if (r < 0.92) return 'RESOLVED'
  if (r < 0.98) return 'CLOSED'
  return 'FALSE_POSITIVE'
}

function buildWazuhPayload(rule: any, host: any, severity: Severity) {
  const levelMap: Record<Severity, number> = { CRITICAL: 14, HIGH: 12, MEDIUM: 8, LOW: 5, INFO: 3 }
  return {
    rule: {
      id: 100000 + rand(1, 99999),
      level: levelMap[severity],
      description: rule.name,
      mitre: { tactic: rule.mitre, technique: rule.mitre },
      groups: ['windows', 'authentication_failures', 'security_event'],
    },
    agent: { id: String(rand(1, 250)).padStart(3, '0'), name: host.hostname, ip: host.ip },
    manager: { name: 'wazuh-mgr-01' },
    decoder: { name: 'windows-eventchannel' },
    data: {
      win: {
        eventdata: {
          processName: pick(['svchost.exe', 'powershell.exe', 'cmd.exe', 'rundll32.exe', 'mshta.exe']),
          parentProcessName: pick(['explorer.exe', 'cmd.exe', 'wmiprvse.exe']),
          commandLine: '"C:\\Windows\\System32\\cmd.exe" /c whoami /priv',
          processId: String(rand(1000, 9999)),
          user: pick(INTERNAL_USERNAMES),
        },
        system: {
          eventID: String(pick([4624, 4625, 4688, 4697, 4698])),
          channel: 'Security',
          computer: host.hostname,
          severityValue: severity,
          providerName: 'Microsoft-Windows-Security-Auditing',
        },
      },
    },
    timestamp: new Date().toISOString(),
  }
}

function buildSplunkPayload(rule: any, host: any, severity: Severity) {
  const fields: Record<string, string> = {
    src_ip: host.ip,
    dest_ip: pick(MALICIOUS_IPS).ip,
    user: pick(INTERNAL_USERNAMES),
    process: pick(['powershell.exe', 'cmd.exe', 'wmic.exe']),
    file_hash: fakeSha256(),
  }
  return {
    _time: new Date().toISOString(),
    _raw: `${new Date().toISOString()} host=${host.hostname} ${Object.entries(fields).map(([k, v]) => `${k}="${v}"`).join(' ')}`,
    sourcetype: pick(['WinEventLog:Security', 'XmlWinEventLog:Microsoft-Windows-Sysmon/Operational', 'linux:audit']),
    index: pick(['security', 'wineventlog', 'sysmon']),
    host: host.hostname,
    source: pick(['WinEventLog:Security', '/var/log/auth.log', '/var/log/syslog']),
    severity,
    rule_name: rule.name,
    rule_id: rule.id,
    fields,
  }
}

function buildElkPayload(rule: any, host: any, severity: Severity, mal: typeof MALICIOUS_IPS[number]) {
  return {
    '@timestamp': new Date().toISOString(),
    event: {
      kind: 'alert',
      category: ['network', 'process'],
      type: ['connection', 'start'],
      action: rule.name.toLowerCase().replace(/\s+/g, '_'),
      severity: ({ CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, INFO: 0 } as Record<Severity, number>)[severity],
      module: 'security',
    },
    host: { name: host.hostname, ip: [host.ip], os: { full: host.os }, hostname: host.hostname },
    user: { name: pick(INTERNAL_USERNAMES), domain: 'CORP' },
    source: { ip: host.ip, port: rand(40000, 65000) },
    destination: {
      ip: mal.ip,
      port: pick([443, 80, 8080, 53]),
      geo: { country_iso_code: mal.country },
    },
    network: { transport: pick(['tcp', 'udp']), protocol: pick(['https', 'dns', 'http']) },
    process: {
      name: pick(['powershell.exe', 'sshd', 'nginx']),
      pid: rand(1000, 9999),
      command_line: 'powershell.exe -nop -w hidden -enc <base64>',
    },
    rule: { name: rule.name, id: rule.id, ruleset: 'sigma-community' },
    threat: {
      framework: 'MITRE ATT&CK',
      technique: { id: rule.mitre[0], name: rule.mitre[0] },
    },
    tags: ['security', 'siem', mal.tags[0]],
  }
}

export async function seedAlerts(prisma: PrismaClient, tenantId: string) {
  // 清空已有告警避免唯一键冲突（仅 dev 模式）
  await prisma.alert.deleteMany({ where: { tenantId } })

  const alerts: any[] = []

  for (let i = 0; i < 60; i++) {
    const rule = pick(SIGMA_RULES)
    const host = pick(INTERNAL_HOSTS)
    const platform = pick(PLATFORMS)
    const severity = rule.severity as Severity
    const status = weightedStatus()

    // 时间分布：60% 在最近 7 天，30% 在 8-21 天，10% 在 22-30 天
    let dayOffset: number
    const r = Math.random()
    if (r < 0.6) dayOffset = rand(0, 7)
    else if (r < 0.9) dayOffset = rand(8, 21)
    else dayOffset = rand(22, 30)

    const alertTime = daysAgo(dayOffset)
    const alertId = `ALT-${String(i + 1).padStart(5, '0')}`
    const externalId = `${platform}-${rand(1000000, 9999999)}`
    const fingerprint = `fp-${rule.id}-${host.hostname}-${Math.random().toString(36).slice(2, 10)}`

    // IoC 数据
    const sourceIps = [host.ip]
    const malIp = pick(MALICIOUS_IPS)
    const mitreList = rule.mitre as readonly string[]
    const destIps =
      mitreList.includes('T1071.004') || mitreList.includes('T1071.001') || mitreList.includes('T1095')
        ? [malIp.ip]
        : []
    const usernames = pickN(INTERNAL_USERNAMES, rand(1, 2))
    const hostnames = [host.hostname]

    let rawPayload: any
    if (platform === 'WAZUH') rawPayload = buildWazuhPayload(rule, host, severity)
    else if (platform === 'SPLUNK') rawPayload = buildSplunkPayload(rule, host, severity)
    else rawPayload = buildElkPayload(rule, host, severity, malIp)

    // 告警如果已 ACK / IN_PROGRESS / RESOLVED 则填上时间字段
    const isAcked = status !== 'NEW'
    const isResolved = status === 'RESOLVED' || status === 'CLOSED'

    alerts.push({
      tenantId,
      alertId,
      externalAlertId: externalId,
      sourcePlatform: platform as any,
      title: rule.name,
      description: `检测到 ${rule.name}，触发主机 ${host.hostname} (${host.ip})。${
        destIps.length > 0
          ? `观察到与外部 IP ${destIps[0]} (${malIp.country}) 的可疑通信。`
          : ''
      }请按照 Playbook 处置。`,
      severity: severity as any,
      status: status as any,
      fingerprint,
      occurrenceCount: rand(1, 5),
      firstOccurrence: alertTime,
      lastOccurrence: alertTime,
      rawPayload,
      sourceIps,
      destIps,
      usernames,
      hostnames,
      ruleName: rule.name,
      ruleId: rule.id,
      mitreTactics: rule.mitre.length > 0 ? ['Initial Access', 'Command and Control', 'Execution'].slice(0, rand(1, 2)) : [],
      mitreTechniques: [...rule.mitre],
      tags: [
        host.role.toLowerCase().replace(/\s+/g, '-'),
        ...(destIps.length > 0 ? [malIp.tags[0]] : []),
        rule.severity.toLowerCase(),
      ],
      category: rule.mitre.length > 0 ? '威胁检测' : '运维监控',
      subcategory: rule.name,
      acknowledgedAt: isAcked ? new Date(alertTime.getTime() + rand(2, 30) * 60_000) : null,
      acknowledgedBy: isAcked ? pick(['admin', 'l1_zhang', 'l1_li', 'l2_wang']) : null,
      resolvedAt: isResolved ? new Date(alertTime.getTime() + rand(60, 480) * 60_000) : null,
      resolvedBy: isResolved ? pick(['l2_wang', 'l3_chen']) : null,
      resolution: isResolved
        ? pick([
            '确认为真阳性，已联动隔离涉事主机，工单已创建跟进。',
            '排查后判断为业务变更引起，已更新 baseline 抑制后续误报。',
            '配合用户验证为运维操作，标记为合法行为。',
            '威胁已被 EDR 自动遏制，验证清理无残留后关闭。',
          ])
        : null,
      alertTime,
      receivedAt: alertTime,
      createdAt: alertTime,
    })
  }

  // 批量创建
  for (const a of alerts) {
    await prisma.alert.create({ data: a })
  }

  console.log(`Created ${alerts.length} enriched alerts (with rawPayload, IoC, MITRE)`)
  return alerts.length
}

/**
 * 把告警与工单真正关联起来，并清掉对不上的历史脏值。
 *
 * why 需要这一步：种子里工单的 relatedAlertIds 存的是两类**查不到的东西** ——
 * 一类是上一次 seed 的告警主键（重跑 seed 后告警重建，id 全变），一类是
 * 'ALT-20260401-001' 这种 **alertId 业务编号**（不是主键）。两者都让
 * `Alert.findMany({ where: { id: { in: relatedAlertIds } } })` 返回空集，
 * 于是任何「顺着工单找它的告警」的功能（5-1 的资产自动关联首当其冲）
 * 都只能拿到 0 条，看起来像功能没做对，其实是数据从来没接上。
 *
 * 关联同时写两个方向（Ticket.relatedAlertIds 与 Alert.ticketId/ticketNumber），
 * 因为产品里两个方向都有人读。
 */
export async function linkAlertsToTickets(prisma: PrismaClient, tenantId: string) {
  const tickets = await prisma.ticket.findMany({
    where: { tenantId, isDeleted: false },
    select: { id: true, ticketNumber: true },
    orderBy: { createdAt: 'desc' },
    take: 18,
  })
  const alerts = await prisma.alert.findMany({
    where: { tenantId, ticketId: null },
    select: { id: true },
    orderBy: { alertTime: 'desc' },
    take: tickets.length * 2,
  })
  if (tickets.length === 0 || alerts.length === 0) return 0

  let cursor = 0
  let linked = 0
  for (const t of tickets) {
    const slice = alerts.slice(cursor, cursor + 2).map((a) => a.id)
    cursor += 2
    if (slice.length === 0) break
    await prisma.ticket.update({
      where: { id: t.id },
      // 覆盖而不是追加：原值是查不到的脏 id，留着只会让下游多一轮空查询
      data: { relatedAlertIds: slice },
    })
    await prisma.alert.updateMany({
      where: { id: { in: slice }, tenantId },
      data: { ticketId: t.id, ticketNumber: t.ticketNumber },
    })
    linked += 1
  }

  // 剩下那些指向不存在告警的工单，把脏值清空
  const stale = await prisma.ticket.findMany({
    where: { tenantId, isDeleted: false, relatedAlertIds: { isEmpty: false } },
    select: { id: true, relatedAlertIds: true },
  })
  for (const t of stale) {
    const real = await prisma.alert.findMany({
      where: { id: { in: t.relatedAlertIds }, tenantId },
      select: { id: true },
    })
    if (real.length !== t.relatedAlertIds.length) {
      await prisma.ticket.update({
        where: { id: t.id },
        data: { relatedAlertIds: real.map((r) => r.id) },
      })
    }
  }

  console.log(`Linked ${linked} tickets to real alerts (and purged stale alert ids)`)
  return linked
}
