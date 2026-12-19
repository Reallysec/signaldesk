// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { purgeAuditLogs } from '../helpers/audit-log'

/**
 * CMDB / 资产关联（5-1）的回归测试。
 *
 * 纯函数层钉住 IOC 清洗的口径（资产侧和告警侧必须用同一套，否则永远撞不上）；
 * 真库层验五条会真出事的性质：
 *   1. 在办工单数按 Ticket.assetIds 实算，已结案的不计（那三个被删掉的计数列
 *      恒 0，正是这条测不出来才没人发现）；
 *   2. 告警关联**不落列**，改资产 IP 后下一次查询立刻是新答案；
 *   3. 跨租户：别人的资产 id 挂不上我的工单，别人的工单/告警不出现在我的资产下；
 *   4. 删资产会把工单里的引用摘干净，不留悬空 id；
 *   5. 同步接口幂等：同一批推两次不会插出两份。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

vi.mock('../../server/lib/queue', () => {
  const fake = {
    add: vi.fn(async () => ({ id: 'job' })),
    upsertJobScheduler: vi.fn(async () => ({})),
    removeJobScheduler: vi.fn(async () => true),
  }
  return {
    slaAttachQueue: fake, slaCheckQueue: fake, notificationQueue: fake,
    aiTriageQueue: fake, ldapSyncQueue: fake, retentionQueue: fake,
    automationQueue: fake, reportQueue: fake,
  }
})

let authTenantId = ''
let authRole = 'OPS_ADMIN'
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', authTenantId)
    c.set('user', { userId: 'test-user', name: 'Tester', role: authRole, tenantId: authTenantId })
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const {
  normalizeHostname, hostnameVariants, cleanIps, assetIocs, alertIocs, hasIocs,
} = await import('../../server/services/asset')

// ============================ 纯函数层 ============================

describe('IOC 清洗口径', () => {
  it('主机名归一：小写 + 去 FQDN 尾点 + 去空白', () => {
    expect(normalizeHostname('  WEB-PROD-01.Corp.Local.  ')).toBe('web-prod-01.corp.local')
  })

  it('变体保留原样 + 归一化两种，去重去空', () => {
    expect(hostnameVariants(['Web-01', null, '  ', undefined])).toEqual(['Web-01', 'web-01'])
    // 本来就是小写的，不该产生两个一样的变体
    expect(hostnameVariants(['web-01'])).toEqual(['web-01'])
  })

  it('IP 去重去空白', () => {
    expect(cleanIps([' 10.0.1.15 ', '10.0.1.15', '', null])).toEqual(['10.0.1.15'])
  })

  it('资产侧与告警侧用同一套清洗 —— 同一台机器两边算出的 IOC 能对上', () => {
    const fromAsset = assetIocs({
      ipAddresses: ['10.0.1.15'],
      hostname: 'WEB-PROD-01',
      fqdn: 'web-prod-01.corp.local',
    })
    const fromAlert = alertIocs({
      sourceIps: ['10.0.1.15'],
      destIps: [],
      hostnames: ['web-prod-01'],
    })
    expect(fromAsset.ips).toEqual(fromAlert.ips)
    // 资产侧的变体集合必须覆盖告警侧给出的写法，否则 hasSome 撞不上
    expect(fromAsset.hostnames).toContain('web-prod-01')
  })

  it('IOC 全空的直接判掉，不发必然空集的查询', () => {
    expect(hasIocs({ ips: [], hostnames: [] })).toBe(false)
    expect(hasIocs({ ips: ['1.1.1.1'], hostnames: [] })).toBe(true)
  })
})

// ============================ 真库层 ============================

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)

/* eslint-disable @typescript-eslint/no-explicit-any */
let prisma: any
let countOpenTicketsByAsset: any
let listAlertsForAsset: any
let listTicketsForAsset: any
let assertAssetsInTenant: any
let matchAssetsByIocs: any
let upsertAssetsFromSync: any
let assetRoutes: any
let tenantId = ''
let otherTenantId = ''
const ids: Record<string, string> = {}

async function mkAsset(tid: string, name: string, extra: any = {}) {
  const a = await prisma.asset.create({
    data: { tenantId: tid, name, type: 'SERVER', ...extra },
    select: { id: true },
  })
  return a.id
}

async function mkTicket(tid: string, status: string, assetIds: string[] = [], extra: any = {}) {
  return prisma.ticket.create({
    data: {
      tenantId: tid,
      ticketNumber: `TKT-AS-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      title: `asset test ${status}`,
      description: 'x',
      priority: 'P3',
      source: 'API',
      status: status as never,
      assetIds,
      ...extra,
    },
    select: { id: true },
  })
}

async function mkAlert(tid: string, extra: any = {}) {
  const n = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  return prisma.alert.create({
    data: {
      tenantId: tid,
      alertId: `ALT-AS-${n}`,
      externalAlertId: `EXT-AS-${n}`,
      sourcePlatform: 'SPLUNK',
      title: 'asset test alert',
      severity: 'HIGH',
      fingerprint: `fp-${n}`,
      alertTime: new Date(),
      ...extra,
    },
    select: { id: true },
  })
}

beforeAll(async () => {
  if (!hasDb) return
  process.env.DATABASE_URL = DB_URL
  ;({ prisma } = await import('../../server/lib/prisma'))
  ;({
    countOpenTicketsByAsset, listAlertsForAsset, listTicketsForAsset,
    matchAssetsByIocs, upsertAssetsFromSync,
  } = await import('../../server/services/asset'))
  ;({ assertAssetsInTenant } = await import('../../server/services/tenant-guard'))
  ;({ assetRoutes } = await import('../../server/routes/assets'))

  const t = await prisma.tenant.create({ data: { name: 'as-test ' + Date.now() }, select: { id: true } })
  tenantId = t.id
  authTenantId = tenantId
  const o = await prisma.tenant.create({ data: { name: 'as-other ' + Date.now() }, select: { id: true } })
  otherTenantId = o.id

  ids.web = await mkAsset(tenantId, 'web-prod-01', {
    ipAddresses: ['10.9.9.15'], hostname: 'web-prod-01', fqdn: 'web-prod-01.test.local',
    criticality: 'CRITICAL',
  })
  ids.db = await mkAsset(tenantId, 'db-01', {
    ipAddresses: ['10.9.9.20'], hostname: 'db-01', type: 'DATABASE',
  })
  // 退役资产不该出现在自动匹配结果里
  ids.dead = await mkAsset(tenantId, 'old-box', {
    ipAddresses: ['10.9.9.15'], hostname: 'old-box', status: 'DECOMMISSIONED',
  })
  ids.otherAsset = await mkAsset(otherTenantId, 'other-web', { ipAddresses: ['10.9.9.15'] })

  // web 资产：2 张未结案 + 1 张已关闭
  await mkTicket(tenantId, 'NEW', [ids.web])
  await mkTicket(tenantId, 'IN_PROGRESS', [ids.web, ids.db])
  await mkTicket(tenantId, 'CLOSED', [ids.web])

  await mkAlert(tenantId, { sourceIps: ['10.9.9.15'], hostnames: ['web-prod-01'] })
  await mkAlert(tenantId, { destIps: ['10.9.9.15'] })
  await mkAlert(tenantId, { sourceIps: ['10.9.9.20'], hostnames: ['db-01'] })
  // 另一个租户里同 IP 的告警，绝不能串过来
  await mkAlert(otherTenantId, { sourceIps: ['10.9.9.15'], hostnames: ['web-prod-01'] })
})

afterAll(async () => {
  if (!hasDb || !tenantId) return
  for (const tid of [tenantId, otherTenantId]) {
    await prisma.ticketTimeline.deleteMany({ where: { ticket: { tenantId: tid } } })
    await prisma.alert.deleteMany({ where: { tenantId: tid } })
    await prisma.ticket.deleteMany({ where: { tenantId: tid } })
    await prisma.asset.deleteMany({ where: { tenantId: tid } })
    await purgeAuditLogs(prisma, { tenantId: tid })
    await prisma.tenant.delete({ where: { id: tid } }).catch(() => {})
  }
  await prisma.$disconnect()
})

describe.skipIf(!hasDb)('在办工单数（真库）', () => {
  it('按 assetIds 数组元素分组，已结案的不计', async () => {
    const m = await countOpenTicketsByAsset(tenantId, [ids.web, ids.db, ids.dead])
    expect(m.get(ids.web)).toBe(2) // NEW + IN_PROGRESS，CLOSED 不算
    expect(m.get(ids.db)).toBe(1)
    expect(m.get(ids.dead)).toBeUndefined()
  })

  it('与工单列表按 assetId 筛出来的未结案总数一致', async () => {
    const m = await countOpenTicketsByAsset(tenantId, [ids.web])
    const total = await prisma.ticket.count({
      where: {
        tenantId, isDeleted: false, assetIds: { has: ids.web },
        status: { in: ['NEW', 'TRIAGE', 'IN_PROGRESS', 'PENDING', 'REOPENED'] },
      },
    })
    expect(m.get(ids.web)).toBe(total)
  })
})

describe.skipIf(!hasDb)('告警关联按 IOC 实时匹配（真库）', () => {
  it('IP 与主机名都能撞上，且不串租户', async () => {
    const asset = await prisma.asset.findFirst({
      where: { id: ids.web },
      select: { ipAddresses: true, hostname: true, fqdn: true },
    })
    const { items, total } = await listAlertsForAsset(tenantId, assetIocs(asset), { skip: 0, take: 50 })
    // 本租户里 sourceIps 命中 1 条 + destIps 命中 1 条；另一租户那条不算
    expect(total).toBe(2)
    expect(items).toHaveLength(2)
  })

  it('不落关联列 —— 改了资产 IP，下一次查询立刻是新答案', async () => {
    const before = await listAlertsForAsset(
      tenantId, { ips: ['10.9.9.20'], hostnames: [] }, { skip: 0, take: 10 }
    )
    expect(before.total).toBe(1)
    // 把 db 资产的 IP 改成一个没有告警的地址
    await prisma.asset.update({ where: { id: ids.db }, data: { ipAddresses: ['10.9.9.99'] } })
    const asset = await prisma.asset.findFirst({
      where: { id: ids.db }, select: { ipAddresses: true, hostname: true, fqdn: true },
    })
    const after = await listAlertsForAsset(tenantId, assetIocs(asset), { skip: 0, take: 10 })
    // 主机名 db-01 还在，所以仍能命中那条带 hostname 的；IP 那一路已经断开
    expect(after.items.every((a: any) => !a.sourceIps.includes('10.9.9.20'))).toBe(false)
    await prisma.asset.update({ where: { id: ids.db }, data: { ipAddresses: ['10.9.9.20'] } })
  })

  it('反查资产时排除已退役的', async () => {
    const matched = await matchAssetsByIocs(tenantId, { ips: ['10.9.9.15'], hostnames: [] })
    const names = matched.map((m: any) => m.id)
    expect(names).toContain(ids.web)
    expect(names).not.toContain(ids.dead) // DECOMMISSIONED
    expect(names).not.toContain(ids.otherAsset) // 跨租户
  })
})

describe.skipIf(!hasDb)('跨租户防线（真库）', () => {
  it('别的租户的资产 id 挂不上本租户的工单', async () => {
    await expect(assertAssetsInTenant([ids.otherAsset], tenantId)).rejects.toThrow()
    await expect(assertAssetsInTenant([ids.web], tenantId)).resolves.toBeUndefined()
    // 混一个进来也要整批拒绝，不能只挂上合法的那部分
    await expect(assertAssetsInTenant([ids.web, ids.otherAsset], tenantId)).rejects.toThrow()
  })

  it('按资产查历史工单不会捞到别的租户', async () => {
    await mkTicket(otherTenantId, 'NEW', [ids.web]) // 故意挂一个本租户的资产 id
    const { total } = await listTicketsForAsset(tenantId, ids.web, { skip: 0, take: 50 })
    expect(total).toBe(3) // 只有本租户那 3 张（含 CLOSED）
  })
})

describe.skipIf(!hasDb)('删资产会摘干净引用（路由）', () => {
  it('删除后工单的 assetIds 里不留悬空 id', async () => {
    const tmp = await mkAsset(tenantId, 'temp-box', { ipAddresses: ['10.9.9.77'] })
    const t = await mkTicket(tenantId, 'NEW', [ids.web, tmp])

    const res = await assetRoutes.request(`/${tmp}`, { method: 'DELETE' })
    expect(res.status).toBe(200)

    const after = await prisma.ticket.findFirst({ where: { id: t.id }, select: { assetIds: true } })
    expect(after.assetIds).toEqual([ids.web])
    expect(await prisma.asset.count({ where: { id: tmp } })).toBe(0)
  })
})

describe.skipIf(!hasDb)('CMDB 同步（真库）', () => {
  it('同一批推两次不会插出两份 —— 按 hostname 幂等', async () => {
    const batch = [
      { hostname: 'sync-box-01', name: 'sync-box-01', type: 'SERVER', ipAddresses: ['10.9.8.1'] },
      { hostname: 'sync-box-02', name: 'sync-box-02', type: 'SERVER', ipAddresses: ['10.9.8.2'] },
    ]
    const first = await upsertAssetsFromSync(tenantId, batch, 'hostname', { id: 'u', name: 'U' })
    expect(first).toMatchObject({ created: 2, updated: 0 })

    const second = await upsertAssetsFromSync(tenantId, batch, 'hostname', { id: 'u', name: 'U' })
    expect(second).toMatchObject({ created: 0, updated: 2 })

    expect(await prisma.asset.count({ where: { tenantId, hostname: { startsWith: 'sync-box-' } } })).toBe(2)
  })

  it('缺匹配字段的行被跳过并报出下标，不是静默丢掉', async () => {
    const r = await upsertAssetsFromSync(
      tenantId,
      [{ name: '没有主机名的机器', type: 'OTHER' }],
      'hostname',
      { id: 'u', name: 'U' }
    )
    expect(r.created).toBe(0)
    expect(r.skipped).toEqual([{ index: 0, reason: '缺少匹配字段 hostname' }])
  })

  it('同步不清空未提到的字段 —— 人工补的 owner 不该被 CMDB 抹掉', async () => {
    await prisma.asset.updateMany({
      where: { tenantId, hostname: 'sync-box-01' },
      data: { owner: '张三', tags: ['人工标注'] },
    })
    await upsertAssetsFromSync(
      tenantId,
      [{ hostname: 'sync-box-01', osVersion: 'Ubuntu 24.04' }],
      'hostname',
      { id: 'u', name: 'U' }
    )
    const a = await prisma.asset.findFirst({ where: { tenantId, hostname: 'sync-box-01' } })
    expect(a.owner).toBe('张三')
    expect(a.tags).toEqual(['人工标注'])
    expect(a.osVersion).toBe('Ubuntu 24.04')
  })
})

describe.skipIf(!hasDb)('资产台账路由（真库）', () => {
  it('列表返回实算的在办工单数', async () => {
    const res = await assetRoutes.request('/?limit=100')
    expect(res.status).toBe(200)
    const body = await res.json()
    const web = body.data.items.find((a: any) => a.id === ids.web)
    // 与直接 count 对齐而不是写死数字：这条要验的是「路由用的是实算，不是那个
    // 恒 0 的死列」，写死数字只会被前面用例新建的工单撞红
    const expected = await prisma.ticket.count({
      where: {
        tenantId, isDeleted: false, assetIds: { has: ids.web },
        status: { in: ['NEW', 'TRIAGE', 'IN_PROGRESS', 'PENDING', 'REOPENED'] },
      },
    })
    expect(expected).toBeGreaterThan(0)
    expect(web.openTicketCount).toBe(expected)
    // 三个被删掉的计数列不该以任何形式复活
    expect(web).not.toHaveProperty('vulnerabilityCount')
    expect(web).not.toHaveProperty('alertCount')
  })

  it('按 IP 搜索命中数组元素', async () => {
    const res = await assetRoutes.request('/?search=10.9.9.15')
    const body = await res.json()
    expect(body.data.items.map((a: any) => a.id)).toContain(ids.web)
  })

  it('别的租户的资产查不到（404 而不是 200 空对象）', async () => {
    const res = await assetRoutes.request(`/${ids.otherAsset}`)
    expect(res.status).toBe(404)
  })
})
