// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable no-console -- 种子脚本是 CLI 工具，进度输出走 stdout 是正确做法 */
/**
 * 资产台账种子（5-1）。
 *
 * **直接由 INTERNAL_HOSTS 派生**，不另编一份主机清单：告警种子（seed-data/alerts.ts）
 * 的 sourceIps / hostnames 就是从这份清单里取的，两边同源才能让「按资产查关联告警」
 * 和自动化的 link_assets 动作一开箱就有真实结果。各编各的清单就只能得到一个
 * 永远匹配不上的空界面 —— 那样连功能有没有做对都验不出来。
 */
import type { PrismaClient } from '@prisma/client'
import { INTERNAL_HOSTS } from './helpers'

type AssetType =
  | 'SERVER' | 'WORKSTATION' | 'NETWORK_DEVICE' | 'FIREWALL' | 'DATABASE'
  | 'APPLICATION' | 'CLOUD_RESOURCE' | 'CONTAINER' | 'IOT_DEVICE' | 'OTHER'
type Criticality = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW'

/** 按 INTERNAL_HOSTS 的 role 推断资产类型与重要度 —— 一处映射，改清单不用改两遍 */
function classify(role: string): { type: AssetType; criticality: Criticality; dept: string } {
  const r = role.toLowerCase()
  if (r.includes('firewall') || r.includes('vpn')) {
    return { type: 'FIREWALL', criticality: 'CRITICAL', dept: '网络安全部' }
  }
  if (r.includes('dns') || r.includes('bastion')) {
    return { type: 'NETWORK_DEVICE', criticality: 'HIGH', dept: '基础架构部' }
  }
  if (r.includes('database') || r.includes('cache')) {
    // 副本库比主库低一档：出事时先看主库
    return { type: 'DATABASE', criticality: r.includes('replica') ? 'HIGH' : 'CRITICAL', dept: '数据平台部' }
  }
  if (r.includes('workstation')) {
    return { type: 'WORKSTATION', criticality: 'LOW', dept: '信息技术部' }
  }
  if (r.includes('k8s')) {
    return { type: 'CONTAINER', criticality: r.includes('master') ? 'CRITICAL' : 'MEDIUM', dept: '基础架构部' }
  }
  if (r.includes('gitlab') || r.includes('ci/cd')) {
    return { type: 'APPLICATION', criticality: 'HIGH', dept: '研发效能部' }
  }
  if (r.includes('api gateway') || r.includes('web')) {
    return { type: 'SERVER', criticality: 'CRITICAL', dept: '业务研发部' }
  }
  return { type: 'SERVER', criticality: 'MEDIUM', dept: '基础架构部' }
}

const OWNERS = ['张明', '李华', '王伟', '陈安', '刘芳', '赵磊']

export async function seedAssets(prisma: PrismaClient, tenantId: string, createdById: string) {
  const existing = await prisma.asset.count({ where: { tenantId } })
  if (existing > 0) {
    console.log(`Assets already seeded (${existing}), skipped`)
    return existing
  }

  let i = 0
  for (const host of INTERNAL_HOSTS) {
    const { type, criticality, dept } = classify(host.role)
    const isWindows = host.os.startsWith('Windows')
    await prisma.asset.create({
      data: {
        tenantId,
        name: host.hostname,
        type,
        status: 'ACTIVE',
        criticality,
        description: `${host.role}（种子数据，与告警 IOC 同源）`,
        // 与 alerts.ts 用的是同一个 ip / hostname —— 关联能不能对上全靠这里
        ipAddresses: [host.ip],
        hostname: host.hostname,
        fqdn: `${host.hostname}.corp.signaldesk.local`,
        // os 串形如 'Ubuntu 22.04' / 'Windows 11 Pro' —— 拆成「系统 + 版本」两段，
        // 两边都存整串的话界面拼起来就是 'Ubuntu Ubuntu 22.04'
        operatingSystem: host.os.split(' ')[0],
        osVersion: host.os.split(' ').slice(1).join(' ') || host.os,
        vendor: isWindows ? 'Microsoft' : host.os.startsWith('FortiOS') ? 'Fortinet' : 'Canonical',
        location: isWindows ? '北京办公区' : '亦庄 IDC',
        datacenter: isWindows ? 'OFFICE-BJ' : 'IDC-YZ-01',
        rack: isWindows ? null : `R${String((i % 8) + 1).padStart(2, '0')}`,
        owner: OWNERS[i % OWNERS.length],
        department: dept,
        serialNumber: `SN-${host.hostname.toUpperCase().replace(/-/g, '')}`,
        tags: [type.toLowerCase(), criticality.toLowerCase()],
        createdById,
        createdByName: '系统管理员',
      },
    })
    i += 1
  }

  console.log(`Created ${INTERNAL_HOSTS.length} assets (IOC-aligned with alert seed)`)
  return INTERNAL_HOSTS.length
}

/**
 * 把已有工单按「它关联的告警打到了哪些资产」挂上 assetIds。
 *
 * 复用运行时那套 IOC 匹配的口径（IP 等值 + 主机名等值），而不是在种子里另写一套 ——
 * 种子和运行时算出不同的关联，界面上就会出现「列表说 3 个、点进去 2 个」。
 */
export async function linkTicketsToAssets(prisma: PrismaClient, tenantId: string) {
  const assets = await prisma.asset.findMany({
    where: { tenantId },
    select: { id: true, ipAddresses: true, hostname: true },
  })
  const byIp = new Map<string, string>()
  const byHost = new Map<string, string>()
  for (const a of assets) {
    for (const ip of a.ipAddresses) byIp.set(ip, a.id)
    if (a.hostname) byHost.set(a.hostname.toLowerCase(), a.id)
  }

  const tickets = await prisma.ticket.findMany({
    where: { tenantId, isDeleted: false, relatedAlertIds: { isEmpty: false } },
    select: { id: true, relatedAlertIds: true },
  })

  let linked = 0
  for (const t of tickets) {
    const alerts = await prisma.alert.findMany({
      where: { id: { in: t.relatedAlertIds }, tenantId },
      select: { sourceIps: true, destIps: true, hostnames: true },
    })
    const ids = new Set<string>()
    for (const al of alerts) {
      for (const ip of [...al.sourceIps, ...al.destIps]) {
        const hit = byIp.get(ip.trim())
        if (hit) ids.add(hit)
      }
      for (const h of al.hostnames) {
        const hit = byHost.get(h.trim().toLowerCase())
        if (hit) ids.add(hit)
      }
    }
    if (ids.size === 0) continue
    await prisma.ticket.update({ where: { id: t.id }, data: { assetIds: [...ids] } })
    linked += 1
  }

  console.log(`Linked ${linked} tickets to assets via alert IOCs`)
  return linked
}
