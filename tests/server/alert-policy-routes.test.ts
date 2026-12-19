// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * /api/alert-policies 路由：校验、租户隔离、静默此类、提前结束、审计、作废压制缓存。
 */
const h = vi.hoisted(() => ({
  windows: [] as any[],
  silences: [] as any[],
  alert: null as any,
  assetCount: 0,
  settings: {} as any,
  audits: [] as any[],
  calls: [] as Array<{ model: string; op: string; args: any }>,
  role: 'SOC_MANAGER',
  highCount: 0,
  recentAlerts: [] as any[],
  emits: [] as any[],
}))

vi.mock('../../server/lib/prisma', () => {
  const rec = (model: string, op: string, impl: (args: any) => any) =>
    vi.fn(async (args: any) => {
      h.calls.push({ model, op, args })
      return impl(args)
    })
  const prisma: any = {
      maintenanceWindow: {
        findMany: rec('mw', 'findMany', () => h.windows),
        findFirst: rec('mw', 'findFirst', (a) => h.windows.find((w) => w.id === a.where.id && w.tenantId === a.where.tenantId) ?? null),
        create: rec('mw', 'create', (a) => ({ id: 'mw-new', ...a.data })),
        update: rec('mw', 'update', (a) => ({ id: a.where.id, ...a.data })),
        deleteMany: rec('mw', 'deleteMany', () => ({ count: 1 })),
        updateMany: rec('mw', 'updateMany', () => ({ count: 1 })),
      },
      alertSilence: {
        findMany: rec('si', 'findMany', () => h.silences),
        findFirst: rec('si', 'findFirst', (a) => h.silences.find((s) => s.id === a.where.id && s.tenantId === a.where.tenantId) ?? null),
        create: rec('si', 'create', (a) => ({ id: 'si-new', ...a.data })),
        updateMany: rec('si', 'updateMany', () => ({ count: 1 })),
      },
      alert: {
        findFirst: rec('alert', 'findFirst', (a) => (h.alert && a.where.tenantId === h.alert.tenantId ? h.alert : null)),
        groupBy: rec('alert', 'groupBy', () => [{ suppressRuleId: 'mw-1', _count: { _all: 7 } }]),
        findMany: rec('alert', 'findMany', () => h.recentAlerts),
        count: rec('alert', 'count', () => h.highCount),
      },
      asset: { count: rec('asset', 'count', () => h.assetCount) },
      tenant: {
        findUnique: rec('tenant', 'findUnique', () => ({ settings: h.settings })),
        update: rec('tenant', 'update', (a) => {
          h.settings = a.data.settings
          return {}
        }),
      },
      user: { findMany: rec('user', 'findMany', () => [{ id: 'u-mgr' }]) },
      notification: { createMany: rec('notification', 'createMany', (a) => ({ count: a.data.length })) },
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
  }
  return { prisma }
})
vi.mock('../../server/lib/event-bus', () => ({ eventBus: { emit: vi.fn((t: string, e: any) => h.emits.push({ t, e })), on: vi.fn() } }))
vi.mock('../../server/services/audit', () => ({ writeAuditLog: vi.fn((e: any) => h.audits.push(e)) }))
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', 't1')
    c.set('user', { userId: 'u1', name: '值班 A', role: h.role, tenantId: 't1' })
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const { Hono } = await import('hono')
const { alertPolicyRoutes } = await import('../../server/routes/alert-policies')
const { errorHandler } = await import('../../server/middleware/error-handler')

const app = new Hono()
app.onError(errorHandler)
app.route('/', alertPolicyRoutes)

const req = (path: string, method: string, body?: unknown) =>
  app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })

const HOUR = 3_600_000

/** 一条 Zabbix 运维告警（非安全） */
const alertRow = (over: Record<string, unknown> = {}) => ({
  id: 'al-1', tenantId: 't1', fingerprint: 'fp-cpu', ruleName: 'CPU usage high', sourcePlatform: 'OTHER', severity: 'HIGH',
  hostnames: ['pay-api-01'], sourceIps: [], destIps: [], tags: ['source:zabbix'], mitreTactics: [], mitreTechniques: [],
  ...over,
})

beforeEach(() => {
  Object.assign(h, { windows: [], silences: [], alert: null, assetCount: 0, settings: {}, audits: [], calls: [], role: 'SOC_MANAGER', highCount: 0, recentAlerts: [], emits: [] })
})

describe('维护窗口', () => {
  const valid = () => ({
    name: '周日支付网关变更',
    matcher: { hosts: ['pay-api-*'] },
    startsAt: '2026-10-01T00:00:00Z',
    recurrence: { days: [0], startTime: '02:00', endTime: '04:00' },
    timezone: 'America/Sao_Paulo',
  })

  it('建周期窗口：写入 tenantId 与创建人，写审计', async () => {
    const res = await req('/maintenance-windows', 'POST', valid())
    expect(res.status).toBe(201)
    const create = h.calls.find((c) => c.model === 'mw' && c.op === 'create')!
    expect(create.args.data).toMatchObject({ tenantId: 't1', createdByName: '值班 A', timezone: 'America/Sao_Paulo', endsAt: null })
    expect(h.audits[0]).toMatchObject({ type: 'CONFIG_CREATE', resourceType: 'MaintenanceWindow' })
  })

  it('匹配条件全空 / 只有 * / 时区非法 / 一次性缺结束时间 / 结束早于开始：400', async () => {
    expect((await req('/maintenance-windows', 'POST', { ...valid(), matcher: {} })).status).toBe(400)
    expect((await req('/maintenance-windows', 'POST', { ...valid(), matcher: { hosts: ['*'] } })).status).toBe(400)
    expect((await req('/maintenance-windows', 'POST', { ...valid(), timezone: 'Mars/Base' })).status).toBe(400)
    expect((await req('/maintenance-windows', 'POST', { ...valid(), recurrence: null })).status).toBe(400)
    expect(
      (await req('/maintenance-windows', 'POST', { ...valid(), recurrence: null, endsAt: '2026-09-30T00:00:00Z' })).status
    ).toBe(400)
    expect(h.calls.some((c) => c.op === 'create')).toBe(false)
  })

  it('引用别的租户的资产：400（资产按 tenantId 计数）', async () => {
    h.assetCount = 0
    const res = await req('/maintenance-windows', 'POST', { ...valid(), matcher: { assetIds: ['as-other'] } })
    expect(res.status).toBe(400)
    const count = h.calls.find((c) => c.model === 'asset')!
    expect(count.args.where.tenantId).toBe('t1')
  })

  it('列表带此刻是否生效与压制计数；别的租户的窗口改不了', async () => {
    h.windows = [
      { id: 'mw-1', tenantId: 't1', name: 'w', enabled: true, matcher: { hosts: ['pay-api-01'] }, startsAt: new Date(Date.now() - HOUR), endsAt: new Date(Date.now() + HOUR), recurrence: null, timezone: 'UTC' },
    ]
    const list: any = await (await req('/maintenance-windows', 'GET')).json()
    expect(list.data[0]).toMatchObject({ activeNow: true, suppressedCount: 7 })

    h.windows = [{ ...h.windows[0], tenantId: 't2' }]
    expect((await req('/maintenance-windows/mw-1', 'PATCH', { enabled: false })).status).toBe(404)
    expect((await req('/maintenance-windows/mw-1', 'DELETE')).status).toBe(404)
  })

  it('PATCH 按合并后的整体校验：只改结束时间也不能早于开始', async () => {
    h.windows = [
      { id: 'mw-1', tenantId: 't1', name: 'w', description: null, enabled: true, matcher: { hosts: ['pay-api-01'] }, startsAt: new Date('2026-10-25T02:00:00Z'), endsAt: new Date('2026-10-25T04:00:00Z'), recurrence: null, timezone: 'UTC' },
    ]
    expect((await req('/maintenance-windows/mw-1', 'PATCH', { endsAt: '2026-10-25T01:00:00Z' })).status).toBe(400)
    expect((await req('/maintenance-windows/mw-1', 'PATCH', { enabled: false })).status).toBe(200)
  })

  it('D6 局部 PATCH 不改未传字段：停用的窗口改名不会重新启用，时区与「包括安全告警」不被重置', async () => {
    h.windows = [
      { id: 'mw-1', tenantId: 't1', name: 'w', description: null, enabled: false, includeSecurity: true, matcher: { hosts: ['pay-api-01'] }, startsAt: new Date('2026-10-25T02:00:00Z'), endsAt: new Date('2026-10-25T04:00:00Z'), recurrence: null, timezone: 'America/Sao_Paulo' },
    ]
    expect((await req('/maintenance-windows/mw-1', 'PATCH', { name: '改个名' })).status).toBe(200)
    const update = h.calls.find((c) => c.model === 'mw' && c.op === 'update')!
    expect(update.args.data).toMatchObject({ name: '改个名', enabled: false, includeSecurity: true, timezone: 'America/Sao_Paulo' })
  })
})

describe('静默', () => {
  it('从告警静默此类：按指纹，截止 = 现在 + N 小时，记来源告警', async () => {
    h.alert = alertRow()
    const before = Date.now()
    const res = await req('/silences/from-alert', 'POST', { alertId: 'al-1', hours: 4, reason: '扩容中' })
    expect(res.status).toBe(201)
    const create = h.calls.find((c) => c.model === 'si' && c.op === 'create')!
    expect(create.args.data).toMatchObject({ tenantId: 't1', matcher: { fingerprints: ['fp-cpu'] }, reason: '扩容中', sourceAlertId: 'al-1', createdByName: '值班 A' })
    const span = create.args.data.endsAt.getTime() - before
    expect(span).toBeGreaterThanOrEqual(4 * HOUR - 1000)
    expect(span).toBeLessThanOrEqual(4 * HOUR + 1000)
    expect(h.audits[0]).toMatchObject({ type: 'CONFIG_CREATE', resourceType: 'AlertSilence' })
  })

  it('按规则静默；没有规则名的告警只能按指纹', async () => {
    h.alert = alertRow()
    await req('/silences/from-alert', 'POST', { alertId: 'al-1', hours: 1, reason: 'r', scope: 'rule' })
    expect(h.calls.find((c) => c.op === 'create')!.args.data.matcher).toMatchObject({ ruleNames: ['CPU usage high'] })

    h.alert = { ...h.alert, ruleName: null }
    expect((await req('/silences/from-alert', 'POST', { alertId: 'al-1', hours: 1, reason: 'r', scope: 'rule' })).status).toBe(400)
  })

  it('别的租户的告警：404；超过 30 天：400；缺原因：400', async () => {
    h.alert = alertRow({ tenantId: 't2' })
    expect((await req('/silences/from-alert', 'POST', { alertId: 'al-1', hours: 1, reason: 'r' })).status).toBe(404)
    expect((await req('/silences', 'POST', { matcher: { hosts: ['pay-api-01'] }, reason: 'r', durationHours: 24 * 31 })).status).toBe(400)
    expect((await req('/silences', 'POST', { matcher: { hosts: ['pay-api-01'] }, reason: '', durationHours: 1 })).status).toBe(400)
  })

  it('提前结束：endsAt 置为现在、记结束人；已结束的再结束 400', async () => {
    h.silences = [{ id: 'si-1', tenantId: 't1', reason: 'r', endsAt: new Date(Date.now() + HOUR) }]
    expect((await req('/silences/si-1/expire', 'POST')).status).toBe(200)
    const upd = h.calls.find((c) => c.model === 'si' && c.op === 'updateMany')!
    expect(upd.args.where).toMatchObject({ id: 'si-1', tenantId: 't1' })
    expect(upd.args.data).toMatchObject({ expiredById: 'u1', expiredByName: '值班 A' })

    h.silences = [{ id: 'si-1', tenantId: 't1', reason: 'r', endsAt: new Date(Date.now() - HOUR) }]
    expect((await req('/silences/si-1/expire', 'POST')).status).toBe(400)
  })
})

describe('建单策略', () => {
  it('默认 LOW；保存只动 settings.alertPolicy，别的键保留', async () => {
    h.settings = { brandColor: '#112233' }
    const got: any = await (await req('/policy', 'GET')).json()
    expect(got.data.minSeverity).toBe('LOW')

    const res = await req('/policy', 'PUT', { minSeverity: 'MEDIUM', sourceMinSeverity: { zabbix: 'INFO' } })
    expect(res.status).toBe(200)
    expect(h.settings.brandColor).toBe('#112233')
    expect(h.settings.alertPolicy).toMatchObject({ minSeverity: 'MEDIUM', sourceMinSeverity: { ZABBIX: 'INFO' } })
    expect(h.audits[0]).toMatchObject({ type: 'CONFIG_UPDATE', resourceType: 'AlertPolicy' })
  })

  it('非法值：400，不写库', async () => {
    expect((await req('/policy', 'PUT', { minSeverity: 'URGENT' })).status).toBe(400)
    expect((await req('/policy', 'PUT', { countThreshold: { enabled: true, count: 1 } })).status).toBe(400)
    expect(h.calls.some((c) => c.model === 'tenant' && c.op === 'update')).toBe(false)
  })
})

describe('H5 安全告警保护、模式宽度、命中预估、缓存广播', () => {
  const win = (over: Record<string, unknown> = {}) => ({
    name: '变更',
    matcher: { hosts: ['pay-api-*'] },
    startsAt: '2026-10-01T00:00:00Z',
    endsAt: '2026-12-01T00:00:00Z',
    ...over,
  })

  it('(c) 去掉 * 和分隔符后不足 3 个字符的模式：400', async () => {
    for (const hosts of [['1*'], ['*.*'], ['a-*'], ['10.*']]) {
      expect((await req('/maintenance-windows', 'POST', win({ matcher: { hosts } }))).status).toBe(400)
    }
    expect((await req('/silences', 'POST', { matcher: { ruleNames: ['C*'] }, reason: 'r', durationHours: 1 })).status).toBe(400)
  })

  it('(a) 勾「包括安全告警」：主管可以，写一条 SECURITY 审计；L2 建静默勾它 403', async () => {
    const res = await req('/maintenance-windows', 'POST', win({ includeSecurity: true }))
    expect(res.status).toBe(201)
    expect(h.calls.find((c) => c.model === 'mw' && c.op === 'create')!.args.data.includeSecurity).toBe(true)
    expect(h.audits.some((a) => a.type === 'SECURITY' && a.resourceType === 'MaintenanceWindow')).toBe(true)

    h.role = 'L2_ANALYST'
    h.audits = []
    expect((await req('/silences', 'POST', { matcher: { hosts: ['pay-api-01'] }, includeSecurity: true, reason: 'r', durationHours: 1 })).status).toBe(403)
    expect(h.calls.some((c) => c.model === 'si' && c.op === 'create')).toBe(false)
    // 不勾就可以建
    expect((await req('/silences', 'POST', { matcher: { hosts: ['pay-api-01'] }, reason: 'r', durationHours: 1 })).status).toBe(201)
  })

  it('(a) 从安全告警「静默此类」不勾「包括安全告警」：400 说清原因', async () => {
    h.alert = alertRow({ sourcePlatform: 'SPLUNK', tags: ['splunk:notable'] })
    expect((await req('/silences/from-alert', 'POST', { alertId: 'al-1', hours: 1, reason: 'r' })).status).toBe(400)
    const ok = await req('/silences/from-alert', 'POST', { alertId: 'al-1', hours: 1, reason: 'r', includeSecurity: true })
    expect(ok.status).toBe(201)
    h.role = 'L2_ANALYST'
    expect((await req('/silences/from-alert', 'POST', { alertId: 'al-1', hours: 1, reason: 'r', includeSecurity: true })).status).toBe(403)
  })

  it('(c) 命中预估：只看本租户最近 7 天，默认不计安全告警，比例过高标 broad；创建时也带上', async () => {
    const zbx = (host: string, severity = 'MEDIUM') => ({ ...alertRow({ hostnames: [host], severity }) })
    h.recentAlerts = [
      zbx('pay-api-01', 'HIGH'), zbx('pay-api-02'), zbx('doris-01'), zbx('doris-02'), zbx('doris-03'),
      { ...alertRow({ hostnames: ['pay-api-03'], sourcePlatform: 'WAZUH', tags: [] }) },
    ]
    const res: any = await (await req('/preview', 'POST', { matcher: { hosts: ['pay-api-*'] } })).json()
    expect(res.data).toMatchObject({ matched: 2, matchedHigh: 1, total: 6, broad: true, sampled: false })
    const findMany = h.calls.find((c) => c.model === 'alert' && c.op === 'findMany')!
    expect(findMany.args.where.tenantId).toBe('t1')
    expect(findMany.args.where.alertTime.gte.getTime()).toBeGreaterThan(Date.now() - 7 * 86_400_000 - 5000)

    const withSec: any = await (await req('/preview', 'POST', { matcher: { hosts: ['pay-api-*'] }, includeSecurity: true })).json()
    expect(withSec.data.matched).toBe(3)

    const created: any = await (await req('/maintenance-windows', 'POST', win())).json()
    expect(created.data.estimate).toMatchObject({ matched: 2, total: 6 })
  })

  it('(b) hosts 默认不比对源 IP：预估里源 IP 命中不算，勾了 hostsIncludeSourceIps 才算', async () => {
    h.recentAlerts = [alertRow({ hostnames: [], sourceIps: ['10.30.1.5'] })]
    const off: any = await (await req('/preview', 'POST', { matcher: { hosts: ['10.30.1.5'] } })).json()
    expect(off.data.matched).toBe(0)
    const on: any = await (await req('/preview', 'POST', { matcher: { hosts: ['10.30.1.5'], hostsIncludeSourceIps: true } })).json()
    expect(on.data.matched).toBe(1)
  })

  it('L1 停用 / 删除 / 提前结束都广播压制缓存失效', async () => {
    h.windows = [
      { id: 'mw-1', tenantId: 't1', name: 'w', description: null, enabled: true, includeSecurity: false, matcher: { hosts: ['pay-api-01'] }, startsAt: new Date(Date.now() - HOUR), endsAt: new Date(Date.now() + HOUR), recurrence: null, timezone: 'UTC' },
    ]
    h.silences = [{ id: 'si-1', tenantId: 't1', reason: 'r', endsAt: new Date(Date.now() + HOUR) }]
    await req('/maintenance-windows/mw-1', 'PATCH', { enabled: false })
    await req('/maintenance-windows/mw-1', 'DELETE')
    await req('/silences/si-1/expire', 'POST')
    const changed = h.emits.filter((x) => x.t === 't1' && x.e.type === 'ALERT_SUPPRESSION_CHANGED')
    expect(changed).toHaveLength(3)
  })
})

describe('策略新字段', () => {
  it('exemptFrom / opsSources / acceptSecurityRecovery 默认值与保存', async () => {
    const got: any = await (await req('/policy', 'GET')).json()
    expect(got.data).toMatchObject({
      countThreshold: { exemptFrom: 'HIGH' },
      autoResolve: { opsSources: [] },
      acceptSecurityRecovery: false,
    })
    const res = await req('/policy', 'PUT', { autoResolve: { enabled: true, opsCategories: ['infra'], opsSources: ['zabbix'] } })
    expect(res.status).toBe(200)
    expect(h.settings.alertPolicy.autoResolve).toMatchObject({ opsSources: ['zabbix'] })
  })
})

describe('N2 删除维护窗口前发压制摘要', () => {
  it('删除时同一事务里先把期间被压的 HIGH+ 摘要发掉，再删规则', async () => {
    h.windows = [
      { id: 'mw-1', tenantId: 't1', name: '变更', description: null, enabled: true, includeSecurity: false, matcher: { hosts: ['pay-api-01'] }, startsAt: new Date(Date.now() - 3 * HOUR), endsAt: new Date(Date.now() + HOUR), recurrence: null, timezone: 'UTC', summaryCursor: null, createdById: 'u-creator', createdAt: new Date(Date.now() - 5 * HOUR) },
    ]
    h.highCount = 3
    expect((await req('/maintenance-windows/mw-1', 'DELETE')).status).toBe(200)
    const ops = h.calls.map((c) => `${c.model}.${c.op}`)
    expect(ops.indexOf('mw.updateMany')).toBeLessThan(ops.indexOf('mw.deleteMany'))
    const notes = h.calls.find((c) => c.model === 'notification')!
    expect(notes.args.data.map((n: any) => n.userId).sort()).toEqual(['u-creator', 'u-mgr'])
  })
})
