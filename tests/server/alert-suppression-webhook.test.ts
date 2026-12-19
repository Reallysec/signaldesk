// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * webhook 链路上的维护窗口 / 静默 / 建单阈值 / 恢复事件（不连库，prisma 用内存 mock；
 * 真库并发见 alert-suppression-db.test.ts）：
 *  - 命中维护窗口：告警入库并标记压制，不建单、不通知、不跑告警接收自动化
 *  - 安全告警默认不被窗口 / 静默压，勾了「包括安全告警」才压（H5a）
 *  - INFO 低于默认阈值：只入库，告警接收自动化照跑
 *  - 读压制规则失败 / 计数失败：放行建单（红线：fail-open）
 *  - 计数阈值：N 分钟内 M 次才建单，单次 HIGH+ 不等（H1），计数走 SQL 原子追加（H2）
 *  - 合并时告警已被恢复：按新告警走（M2）
 *  - 恢复事件：只解决同来源、同凭据、非安全告警；不回显指纹；没有身份字段 400（H3 / L5）
 *  - 全部恢复且是运维类工单才自动解决（H4），解决前复查（M2）
 *  - 恢复后又触发：并回原工单，PENDING 拉回处理中、通知负责人（M3）
 */
const h = vi.hoisted(() => ({
  windows: [] as any[],
  silences: [] as any[],
  settings: {} as any,
  ctxError: null as any,
  keyId: 'key-1' as string | null,
  /** 同指纹的活跃告警（去重 / 恢复事件找它） */
  active: null as any,
  /** 同指纹、挂过工单的上一条告警 */
  prev: null as any,
  ticketById: {} as Record<string, any>,
  /** alert.findMany（工单名下告警）依次返回的结果；只有一项时一直返回它 */
  alertsOfTicket: [] as any[][],
  /** 合并计数时告警已不活跃（被恢复事件抢先解决） */
  mergeInactive: false,
  /** 原子计数在库里存的最近出现时间（毫秒） */
  occStore: [] as number[],
  queryRawError: null as any,
  created: [] as any[],
  updateManys: [] as any[],
  queryRaws: [] as any[],
  findFirsts: [] as any[],
  tickets: [] as any[],
  ticketUpdates: [] as any[],
  timelines: [] as any[],
  notifications: [] as any[],
  statusChanges: [] as any[],
  statusOpts: [] as any[],
}))

vi.mock('../../server/lib/prisma', () => {
  const prisma: any = {
    alert: {
      findFirst: vi.fn(async (args: any) => {
        const w = args.where ?? {}
        h.findFirsts.push(w)
        if (w.OR) return null
        if (w.fingerprint && w.status) return h.active
        if (w.fingerprint) return h.prev
        return null
      }),
      findMany: vi.fn(async () => (h.alertsOfTicket.length > 1 ? h.alertsOfTicket.shift() : h.alertsOfTicket[0] ?? [])),
      create: vi.fn(async (args: any) => {
        h.created.push(args.data)
        return { id: 'al-new', occurrenceCount: 1, ...args.data }
      }),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(async (args: any) => {
        h.updateManys.push(args)
        if (args.where?.status && h.mergeInactive && args.data?.occurrenceCount) return { count: 0 }
        return { count: 1 }
      }),
    },
    ticket: {
      findFirst: vi.fn(async (args: any) => (args.where?.status ? null : h.ticketById[args.where?.id] ?? null)),
      create: vi.fn(async (args: any) => {
        h.tickets.push(args.data)
        return { id: 'tk-new', ...args.data }
      }),
      update: vi.fn(async (args: any) => {
        h.ticketUpdates.push(args)
        return {}
      }),
    },
    ticketRelation: { createMany: vi.fn(async (args: any) => ({ count: args.data.length })) },
    ticketTimeline: {
      create: vi.fn(async (args: any) => {
        h.timelines.push(args.data)
        return {}
      }),
    },
    notification: {
      create: vi.fn(async (args: any) => {
        h.notifications.push(args.data)
        return {}
      }),
    },
    maintenanceWindow: {
      findMany: vi.fn(async () => {
        if (h.ctxError) throw h.ctxError
        return h.windows
      }),
    },
    alertSilence: { findMany: vi.fn(async () => h.silences) },
    tenant: { findUnique: vi.fn(async () => ({ settings: h.settings })) },
    asset: { findMany: vi.fn(async () => []) },
    webhookConfig: { update: vi.fn(async () => ({})) },
    $executeRaw: vi.fn(async () => 1),
    // 计数阈值的原子追加：模拟库里「追加这一次、只留最近 keep 条、返回 epoch 毫秒」
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      h.queryRaws.push({ sql: strings.join('?'), values })
      if (h.queryRawError) throw h.queryRawError
      const keep = values.find((v) => typeof v === 'number') as number
      h.occStore = [...h.occStore, Date.now()].slice(-keep)
      return [{ occ: h.occStore }]
    }),
    $transaction: vi.fn(async (fn: any) => fn(prisma)),
  }
  return { prisma }
})
vi.mock('../../server/lib/queue', () => ({ slaAttachQueue: { add: vi.fn(async () => ({})) } }))
vi.mock('../../server/lib/ticket-number', () => ({ generateTicketNumber: vi.fn(async () => 'TKT-NEW') }))
vi.mock('../../server/lib/event-bus', () => ({ eventBus: { emit: vi.fn(), on: vi.fn() } }))
vi.mock('../../server/services/notification', () => ({ triggerNotification: vi.fn() }))
vi.mock('../../server/services/automation-events', () => ({ enqueueAutomation: vi.fn(), buildTicketFacts: vi.fn(() => ({})) }))
vi.mock('../../server/services/audit', () => ({ writeAuditLog: vi.fn() }))
vi.mock('../../server/services/ticket-lifecycle', () => ({
  afterTicketCreated: vi.fn(async () => {}),
  afterAlertLinked: vi.fn(),
  changeTicketStatus: vi.fn(async (_t: string, _a: unknown, ticket: any, status: string, opts?: any) => {
    h.statusChanges.push({ from: ticket.status, to: status })
    h.statusOpts.push(opts)
    return { ok: true }
  }),
}))
vi.mock('../../server/middleware/api-key', () => ({
  apiKeyAuth: () => async (c: any, next: any) => {
    c.set('tenantId', 't1')
    if (h.keyId) c.set('apiKeyId', h.keyId)
    await next()
  },
  requireScope: () => async (_c: any, next: any) => next(),
}))
vi.mock('../../server/middleware/rate-limit', () => ({
  rateLimiter: () => async (_c: any, next: any) => next(),
  getClientIp: () => '127.0.0.1',
}))
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (_c: any, next: any) => next(),
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const { Hono } = await import('hono')
const { alertRoutes } = await import('../../server/routes/alerts')
const { errorHandler } = await import('../../server/middleware/error-handler')
const { clearSuppressionCacheLocal } = await import('../../server/services/alert-suppression')
const { triggerNotification } = await import('../../server/services/notification')
const { enqueueAutomation } = await import('../../server/services/automation-events')
const { afterTicketCreated, afterAlertLinked } = await import('../../server/services/ticket-lifecycle')
const { ALERT_RECOVERY_RESOLVER } = await import('../../server/services/alert-status')

const app = new Hono()
app.onError(errorHandler)
app.route('/', alertRoutes)

let seq = 0
const fire = (over: Record<string, unknown> = {}) => ({
  alertId: `ZBX-${++seq}`,
  title: 'CPU usage high on pay-api-sg-01',
  ruleName: 'CPU usage high',
  host: 'pay-api-sg-01',
  severity: 'medium',
  fingerprint: 'fp-cpu-sg01',
  ...over,
})
const post = (body: unknown, provider = 'zabbix') =>
  app.request(`/webhook/${provider}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
/** Splunk ES notable（安全告警）的一次上报，主机命中 pay-api-* */
const splunk = (over: Record<string, unknown> = {}) => ({
  sid: `sid-${++seq}`,
  search_name: 'Brute force on payment API',
  result: { orig_host: 'pay-api-sg-01', rule_id: 'rule-bf', urgency: 'high', ...over },
})
/** 普通 Splunk saved search（运维 / 业务告警，如支付成功率下跌），不是安全告警 */
const splunkOps = (over: Record<string, unknown> = {}) => ({
  sid: `sid-${++seq}`,
  search_name: 'Payment success rate drop',
  result: { host: 'pay-api-sg-01', severity: '4', sd_class: 'ops', ...over },
})

const HOUR = 3_600_000
const activeWindow = (over: Record<string, unknown> = {}) => ({
  id: 'mw-1',
  name: '周日支付网关变更',
  matcher: { hosts: ['pay-api-*'] },
  includeSecurity: false,
  enabled: true,
  startsAt: new Date(Date.now() - HOUR),
  endsAt: new Date(Date.now() + HOUR),
  recurrence: null,
  timezone: 'UTC',
  ...over,
})

/** 一条被压制、没挂工单的活跃告警 */
const suppressedAlert = (over: Record<string, unknown> = {}) => ({
  id: 'al-1',
  alertId: 'ZBX-OLD',
  tenantId: 't1',
  fingerprint: 'fp-cpu-sg01',
  externalAlertId: 'ZBX-OLD',
  rawPayload: {},
  alertTime: new Date(),
  status: 'NEW',
  occurrenceCount: 4,
  ticketId: null,
  ticketNumber: null,
  siemRefs: [],
  suppressReason: 'MAINTENANCE',
  suppressRuleId: 'mw-1',
  suppressRuleName: '周日支付网关变更',
  suppressedAt: new Date(Date.now() - HOUR),
  recentOccurrences: [],
  ...over,
})

const countUpdate = () => h.updateManys.find((u) => u.data?.occurrenceCount)
const suppressUpdate = () => h.updateManys.filter((u) => 'suppressReason' in (u.data ?? {})).at(-1)

beforeEach(() => {
  clearSuppressionCacheLocal('t1')
  vi.mocked(triggerNotification).mockClear()
  vi.mocked(enqueueAutomation).mockClear()
  vi.mocked(afterTicketCreated).mockClear()
  vi.mocked(afterAlertLinked).mockClear()
  Object.assign(h, {
    windows: [],
    silences: [],
    settings: {},
    ctxError: null,
    keyId: 'key-1',
    active: null,
    prev: null,
    ticketById: {},
    alertsOfTicket: [],
    mergeInactive: false,
    occStore: [],
    queryRawError: null,
    created: [],
    updateManys: [],
    queryRaws: [],
    findFirsts: [],
    tickets: [],
    ticketUpdates: [],
    timelines: [],
    notifications: [],
    statusChanges: [],
    statusOpts: [],
  })
})

describe('维护窗口', () => {
  it('命中：告警入库标记压制，不建单、不通知、不进 AI、不跑告警接收自动化；记下接入凭据', async () => {
    h.windows = [activeWindow()]
    const res = await post(fire())
    expect(res.status).toBe(201)
    const body: any = await res.json()
    expect(body.data).toMatchObject({ ticketId: null, suppressed: true, suppressReason: 'MAINTENANCE', suppressRuleName: '周日支付网关变更' })
    expect(h.created[0]).toMatchObject({ suppressReason: 'MAINTENANCE', suppressRuleId: 'mw-1', ingestKeyId: 'key-1' })
    expect(h.tickets).toHaveLength(0)
    expect(triggerNotification).not.toHaveBeenCalled()
    expect(afterTicketCreated).not.toHaveBeenCalled()
    expect(enqueueAutomation).not.toHaveBeenCalled()
  })

  it('不匹配的主机照常建单', async () => {
    h.windows = [activeWindow()]
    const res = await post(fire({ host: 'doris-01', fingerprint: 'fp-doris' }))
    expect(res.status).toBe(201)
    expect(h.tickets).toHaveLength(1)
    expect(h.created[0].suppressReason).toBeUndefined()
    expect(afterTicketCreated).toHaveBeenCalledTimes(1)
  })

  it('H5a 安全来源（Splunk）的告警默认不被窗口压，勾了「包括安全告警」才压', async () => {
    h.windows = [activeWindow()]
    await post(splunk(), 'splunk')
    expect(h.tickets).toHaveLength(1)

    clearSuppressionCacheLocal('t1')
    h.windows = [activeWindow({ includeSecurity: true })]
    const body: any = await (await post(splunk(), 'splunk')).json()
    expect(body.data).toMatchObject({ suppressed: true, suppressReason: 'MAINTENANCE' })
    expect(h.tickets).toHaveLength(1)
  })

  it('普通 Splunk saved search 的运维告警（支付成功率、5xx）不算安全告警：窗口照常压；notable 行打上标记', async () => {
    h.windows = [activeWindow()]
    const body: any = await (await post(splunkOps(), 'splunk')).json()
    expect(body.data).toMatchObject({ suppressed: true, suppressReason: 'MAINTENANCE' })
    expect(h.created[0].tags).not.toContain('splunk:notable')
    expect(h.tickets).toHaveLength(0)

    await post(splunk(), 'splunk')
    expect(h.created[1].tags).toContain('splunk:notable')
    expect(h.tickets).toHaveLength(1)
  })

  it('R1 ES 关联搜索经告警动作推来（非 notable、无 security_domain）：L2 静默吞不掉', async () => {
    h.silences = [
      { id: 'si-1', reason: '压测', matcher: { hosts: ['pay-api-*'] }, includeSecurity: false, startsAt: new Date(Date.now() - HOUR), endsAt: new Date(Date.now() + HOUR) },
    ]
    // ES 命名的关联搜索，结果行就是原始字段；就算有人在 SPL 里写了 sd_class="ops" 也照样按安全
    await post({ sid: `sid-${++seq}`, search_name: 'Threat - Tor Egress Detected - Rule', result: { host: 'pay-api-sg-01', sd_class: 'ops' } }, 'splunk')
    // 普通 saved search 没声明 ops：默认安全
    await post({ sid: `sid-${++seq}`, search_name: 'Suspicious outbound', result: { host: 'pay-api-sg-01' } }, 'splunk')
    expect(h.tickets).toHaveLength(2)
    expect(h.created[0].tags).toContain('splunk:es')
    expect(h.created[1].tags).not.toContain('sd_class:ops')
  })

  it('R2 按运维入库的告警，后续上报带了 ES 特征：安全标签并入 tags（只增不减），窗口不再压它', async () => {
    h.windows = [activeWindow()]
    h.active = suppressedAlert({ sourcePlatform: 'SPLUNK', tags: ['sd_class:ops'], mitreTactics: [], mitreTechniques: [] })
    const res = await post({ sid: `sid-${++seq}`, search_name: 'Payment success rate drop', app: 'SA-NetworkProtection', result: { host: 'pay-api-sg-01', sd_class: 'ops' } }, 'splunk')
    expect(res.status).toBe(201)
    expect(countUpdate().data.tags).toEqual({ push: ['splunk:es'] })
    expect(h.tickets).toHaveLength(1)
  })

  it('R2 按安全入库的 Splunk 告警，后续上报声明 ops：不并入 sd_class:ops，窗口照样不压', async () => {
    h.windows = [activeWindow()]
    h.active = suppressedAlert({ sourcePlatform: 'SPLUNK', tags: [], mitreTactics: [], mitreTechniques: [], suppressReason: null, suppressRuleId: null })
    await post(splunkOps(), 'splunk')
    expect(countUpdate().data.tags).toBeUndefined()
    expect(h.tickets).toHaveLength(1)
  })

  it('H5a 带 MITRE 的告警（任何来源）也默认不被窗口压', async () => {
    h.windows = [activeWindow()]
    await post(fire({ mitreTactics: ['TA0006'] }))
    expect(h.tickets).toHaveLength(1)
  })

  it('读压制规则出错：放行建单（fail-open），不吞告警', async () => {
    h.windows = [activeWindow()]
    h.ctxError = new Error('connection reset')
    const res = await post(fire())
    expect(res.status).toBe(201)
    expect(h.tickets).toHaveLength(1)
    expect(triggerNotification).toHaveBeenCalledTimes(1)
  })

  it('压制中的告警在窗口内再次上报：只加计数（只加在仍活跃的告警上），不建单', async () => {
    h.windows = [activeWindow()]
    h.active = suppressedAlert()
    const res = await post(fire())
    expect(res.status).toBe(200)
    const body: any = await res.json()
    expect(body.data).toMatchObject({ id: 'al-1', deduplicated: true, suppressed: true, suppressReason: 'MAINTENANCE' })
    expect(countUpdate().where).toMatchObject({ id: 'al-1', tenantId: 't1', status: { in: ['NEW', 'ACKNOWLEDGED', 'IN_PROGRESS'] } })
    // 压制字段只写在仍没挂工单的告警上；持续被同一个窗口压制，压制开始时间不变
    expect(suppressUpdate().where).toMatchObject({ id: 'al-1', ticketId: null })
    expect(suppressUpdate().data.suppressedAt).toBe(h.active.suppressedAt)
    expect(h.tickets).toHaveLength(0)
  })

  it('窗口结束后同类告警再来：补建单，清掉压制标记（窗口结束时不主动补建）', async () => {
    h.windows = [] // 窗口已结束
    h.active = suppressedAlert()
    const res = await post(fire())
    expect(res.status).toBe(201)
    expect(suppressUpdate().data).toMatchObject({ suppressReason: null, suppressRuleId: null, suppressRuleName: null })
    expect(h.tickets).toHaveLength(1)
    expect(triggerNotification).toHaveBeenCalledTimes(1)
  })

  it('M2 合并时告警刚被恢复（不再活跃）：按新告警走，不往已恢复的告警上记次数', async () => {
    h.active = suppressedAlert({ suppressReason: null, suppressRuleId: null })
    h.mergeInactive = true
    const res = await post(fire())
    expect(res.status).toBe(201)
    expect(h.created).toHaveLength(1)
    expect(h.tickets).toHaveLength(1)
  })
})

describe('静默', () => {
  const silence = (over: Record<string, unknown> = {}) => ({
    id: 'si-1', reason: '网关压测', matcher: { fingerprints: ['fp-cpu-sg01'] }, includeSecurity: false,
    startsAt: new Date(Date.now() - HOUR), endsAt: new Date(Date.now() + HOUR), ...over,
  })

  it('命中静默：压制，原因记静默规则', async () => {
    h.silences = [silence()]
    const body: any = await (await post(fire())).json()
    expect(body.data).toMatchObject({ suppressed: true, suppressReason: 'SILENCE', suppressRuleName: '网关压测' })
    expect(h.tickets).toHaveLength(0)
  })

  it('H5a 安全告警默认不被静默压', async () => {
    h.silences = [silence({ matcher: { hosts: ['pay-api-*'] } })]
    await post(splunk(), 'splunk')
    expect(h.tickets).toHaveLength(1)
  })
})

describe('D7 入站报文含 NUL', () => {
  it('剥掉 NUL 后照常入库建单，不 400、不丢告警；字段值、对象键、provider 都不再带 NUL', async () => {
    const NUL = String.fromCharCode(0)
    const res = await post(
      fire({ title: `CPU usage${NUL} high`, host: `pay-api${NUL}-sg-01`, fingerprint: 'fp-nul', extra: { [`k${NUL}ey`]: [`v${NUL}`] } }),
      encodeURIComponent(`zab${NUL}bix`)
    )
    expect(res.status).toBe(201)
    expect(h.created).toHaveLength(1)
    const alert = h.created[0]
    expect(JSON.stringify(alert)).not.toContain('\\u0000')
    expect(alert.title).toBe('CPU usage high')
    expect(alert.hostnames).toEqual(['pay-api-sg-01'])
    expect(h.tickets).toHaveLength(1)
  })

  it('超大 / 超深的报文带 NUL（20 万元素数组、1 万层嵌套）：照样 201 入库，不因剥 NUL 爆栈丢告警', async () => {
    const NUL = String.fromCharCode(0)
    // 报文手工拼字符串：测试侧 JSON.stringify 递归 1 万层在 Node 20 默认栈上会先爆，
    // 那样测的就不是服务端了。JSON 里 NUL 写成 \u0000 转义，跟真实上游发来的一致。
    const DEPTH = 10_000
    const deep = '{"d":'.repeat(DEPTH) + '"leaf\\u0000"' + '}'.repeat(DEPTH)
    const wide = JSON.stringify(Array.from({ length: 200_000 }, (_, i) => (i % 1000 === 0 ? `v${NUL}` : 'v')))
    const head = JSON.stringify(fire({ title: `big${NUL} one`, fingerprint: 'fp-big' })).slice(0, -1)
    const res = await app.request('/webhook/zabbix', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: `${head},"extra":{"wide":${wide},"deep":${deep}}}`,
    })
    expect(res.status).toBe(201)
    expect(h.created).toHaveLength(1)
    expect(h.created[0].title).toBe('big one')
    // 截断过的告警打上系统标记
    expect(h.created[0].tags).toContain('payload:truncated')
  })

  it('payload:* 是系统保留前缀：报文自带的标签被剥掉，没截断就不打', async () => {
    const res = await post(fire({ fingerprint: 'fp-tag', tags: ['payload:truncated', 'payload:anything', 'team:pay'] }))
    expect(res.status).toBe(201)
    expect(h.created[0].tags).toContain('team:pay')
    expect(h.created[0].tags.some((t: string) => t.startsWith('payload:'))).toBe(false)
  })
})

describe('建单阈值', () => {
  it('默认 INFO 只入库不建单；告警接收自动化照跑', async () => {
    const body: any = await (await post(fire({ severity: 'info' }))).json()
    expect(body.data).toMatchObject({ suppressed: true, suppressReason: 'SEVERITY_THRESHOLD', suppressRuleName: 'LOW' })
    expect(h.tickets).toHaveLength(0)
    expect(enqueueAutomation).toHaveBeenCalledTimes(1)
  })

  it('按来源覆盖：zabbix 设成 INFO 后 INFO 也建单', async () => {
    h.settings = { alertPolicy: { sourceMinSeverity: { zabbix: 'INFO' } } }
    await post(fire({ severity: 'info' }))
    expect(h.tickets).toHaveLength(1)
  })

  it('策略 JSON 坏了：全部放行建单', async () => {
    h.settings = { alertPolicy: { minSeverity: 42 } }
    await post(fire({ severity: 'info' }))
    expect(h.tickets).toHaveLength(1)
  })

  const COUNT = { alertPolicy: { countThreshold: { enabled: true, count: 3, windowMinutes: 10 } } }

  it('计数阈值 3 次 / 10 分钟：第 1、2 次压制，第 3 次建单；计数走 SQL 原子追加', async () => {
    h.settings = COUNT
    const first: any = await (await post(fire())).json()
    expect(first.data).toMatchObject({ suppressed: true, suppressReason: 'COUNT_THRESHOLD' })
    expect(h.created[0].recentOccurrences).toHaveLength(1)
    h.occStore = [Date.now() - 60_000]

    h.active = suppressedAlert({ suppressReason: 'COUNT_THRESHOLD', suppressRuleId: null })
    const second: any = await (await post(fire())).json()
    expect(second.data).toMatchObject({ suppressed: true, suppressReason: 'COUNT_THRESHOLD' })
    expect(h.queryRaws).toHaveLength(1)
    expect(h.queryRaws[0].sql).toContain('array_append')
    expect(h.queryRaws[0].sql).toContain('RETURNING')
    expect(h.queryRaws[0].values).toContain(3)
    expect(h.tickets).toHaveLength(0)

    const third = await post(fire())
    expect(third.status).toBe(201)
    expect(h.tickets).toHaveLength(1)
    expect(suppressUpdate().data.suppressReason).toBeNull()
  })

  it('H1 计数阈值开着，单次 CRITICAL / HIGH 照样立刻建单', async () => {
    h.settings = COUNT
    await post(fire({ severity: 'critical', fingerprint: 'fp-a' }))
    await post(fire({ severity: 'high', fingerprint: 'fp-b' }))
    expect(h.tickets).toHaveLength(2)
  })

  it('H 计数阈值压着的 MEDIUM 告警，再来一次升到 HIGH：库里严重度只升不降，按升级后的判定立刻建单', async () => {
    h.settings = COUNT
    h.active = suppressedAlert({ severity: 'MEDIUM', suppressReason: 'COUNT_THRESHOLD', suppressRuleId: null })
    const { prisma } = await import('../../server/lib/prisma')
    vi.mocked(prisma.$executeRaw).mockClear()
    const res = await post(fire({ severity: 'high' }))
    expect(res.status).toBe(201)
    const upgrade = vi.mocked(prisma.$executeRaw).mock.calls.find((c: any[]) => (c[0] as string[]).join('?').includes('"severity" ='))
    expect(upgrade).toBeTruthy()
    const sql = (upgrade![0] as string[]).join('?')
    // 条件写：只在库里更低时升级（PG 枚举按声明顺序，CRITICAL 最小）
    expect(sql).toContain('"severity" >')
    expect(upgrade!.slice(1)).toContain('HIGH')
    expect(h.tickets).toHaveLength(1)
  })

  it('H 同级或降级的上报不写严重度', async () => {
    h.active = suppressedAlert({ severity: 'HIGH', suppressReason: null, suppressRuleId: null })
    const { prisma } = await import('../../server/lib/prisma')
    vi.mocked(prisma.$executeRaw).mockClear()
    await post(fire({ severity: 'low' }))
    const upgrade = vi.mocked(prisma.$executeRaw).mock.calls.find((c: any[]) => (c[0] as string[]).join('?').includes('"severity" ='))
    expect(upgrade).toBeUndefined()
  })

  it('H1 安全来源的 LOW 告警也不受计数阈值约束', async () => {
    h.settings = COUNT
    await post(splunk({ urgency: 'low' }), 'splunk')
    expect(h.tickets).toHaveLength(1)
  })

  it('原子计数失败：放行建单', async () => {
    h.settings = COUNT
    h.queryRawError = new Error('deadlock detected')
    h.active = suppressedAlert({ suppressReason: 'COUNT_THRESHOLD', suppressRuleId: null })
    await post(fire())
    expect(h.tickets).toHaveLength(1)
  })
})

describe('恢复事件', () => {
  const ticket = (over: Record<string, unknown> = {}) => ({
    id: 'tk-1', ticketNumber: 'TKT-1', title: 'CPU', status: 'NEW', priority: 'P2', category: 'infrastructure',
    assigneeId: null, createdById: null, customerId: null, customerName: null, createdAt: new Date(), slaStatus: null,
    ...over,
  })
  const activeAlert = (over: Record<string, unknown> = {}) => ({
    id: 'al-1', alertId: 'ZBX-1', title: 'CPU', ticketId: null, ticketNumber: null, ingestKeyId: 'key-1',
    sourcePlatform: 'OTHER', tags: ['source:zabbix'], mitreTactics: [], mitreTechniques: [], ...over,
  })
  const recovered = (over: Record<string, unknown> = {}) => ({
    status: 'RESOLVED', resolvedBy: ALERT_RECOVERY_RESOLVER, sourcePlatform: 'OTHER', tags: ['source:zabbix'],
    mitreTactics: [], mitreTechniques: [], ...over,
  })
  const AUTO = { alertPolicy: { autoResolve: { enabled: true, opsCategories: ['infrastructure'], opsSources: ['zabbix'] } } }

  it('status=resolved：同指纹、同来源的活跃告警置为已恢复，不建告警不建单，不回显指纹', async () => {
    h.active = activeAlert()
    const res = await post(fire({ status: 'resolved' }))
    expect(res.status).toBe(200)
    const body: any = await res.json()
    expect(body.data).toMatchObject({ recovery: true, recovered: true, alertId: 'al-1' })
    expect(body.data.fingerprint).toBeUndefined()
    // H3：查询带来源平台与 source 标签
    expect(h.findFirsts.find((w) => w.fingerprint && w.status)).toMatchObject({
      tenantId: 't1', sourcePlatform: 'OTHER', tags: { has: 'source:zabbix' },
    })
    expect(h.updateManys[0].data).toMatchObject({ status: 'RESOLVED', resolvedBy: ALERT_RECOVERY_RESOLVER })
    expect(h.created).toHaveLength(0)
    expect(h.tickets).toHaveLength(0)
  })

  it('H3 换一个接入凭据发的恢复事件不生效', async () => {
    h.active = activeAlert({ ingestKeyId: 'key-other' })
    const body: any = await (await post(fire({ status: 'resolved' }))).json()
    expect(body.data).toEqual({ recovery: true, recovered: false })
    expect(h.updateManys).toHaveLength(0)
  })

  it('H3 安全告警默认不接受恢复事件；租户显式开启后才接受', async () => {
    h.active = activeAlert({ sourcePlatform: 'SPLUNK', tags: ['splunk:notable'] })
    const payload = splunk({ sd_event_type: 'recovery' })
    const body: any = await (await post(payload, 'splunk')).json()
    expect(body.data).toEqual({ recovery: true, recovered: false })
    expect(h.updateManys).toHaveLength(0)

    h.settings = { alertPolicy: { acceptSecurityRecovery: true } }
    const ok: any = await (await post(payload, 'splunk')).json()
    expect(ok.data).toMatchObject({ recovered: true })
  })

  it('普通 Splunk saved search 的运维告警接受同来源恢复事件（sd_event_type）', async () => {
    h.active = activeAlert({ sourcePlatform: 'SPLUNK', tags: ['sd_class:ops'] })
    const body: any = await (await post(splunkOps({ sd_event_type: 'recovery' }), 'splunk')).json()
    expect(body.data).toMatchObject({ recovered: true })
    expect(h.findFirsts.find((w) => w.fingerprint && w.status)).toMatchObject({ sourcePlatform: 'SPLUNK' })
  })

  it('L5 恢复事件既没有指纹也没有规则名：400', async () => {
    const res = await post({ alertId: 'x', title: 'something', status: 'resolved' })
    expect(res.status).toBe(400)
  })

  it('对不上活跃告警：recovered=false，什么都不建', async () => {
    const body: any = await (await post(fire({ event_type: 'recovery' }))).json()
    expect(body.data).toMatchObject({ recovery: true, recovered: false })
    expect(h.created).toHaveLength(0)
    expect(h.updateManys).toHaveLength(0)
  })

  it('开启自动解决、运维类分类、运维来源、告警全部恢复：NEW → IN_PROGRESS → RESOLVED', async () => {
    h.settings = AUTO
    h.active = activeAlert({ ticketId: 'tk-1', ticketNumber: 'TKT-1' })
    h.ticketById = { 'tk-1': ticket() }
    h.alertsOfTicket = [[recovered()]]
    const body: any = await (await post(fire({ status: 'resolved' }))).json()
    expect(body.data).toMatchObject({ recovered: true, ticketResolved: true })
    expect(h.statusChanges).toEqual([
      { from: 'NEW', to: 'IN_PROGRESS' },
      { from: 'IN_PROGRESS', to: 'RESOLVED' },
    ])
    // 结案码是 AUTO_RECOVERED（不给会被系统兜底成 AUTO_CLOSED）；中间步不带结案码
    expect(h.statusOpts[1]).toMatchObject({ closure: { code: 'AUTO_RECOVERED' } })
    expect(h.statusOpts[0].closure).toBeUndefined()
    expect(h.timelines.some((t) => t.action === 'ALERT_RECOVERED')).toBe(true)
  })

  it('M2 解决前复查发现新的活跃告警（同指纹刚并回）：停在 IN_PROGRESS，不解决', async () => {
    h.settings = AUTO
    h.active = activeAlert({ ticketId: 'tk-1', ticketNumber: 'TKT-1' })
    h.ticketById = { 'tk-1': ticket() }
    // 第一次读（判定）全部恢复；走到 RESOLVED 前复查时多了一条活跃告警
    h.alertsOfTicket = [[recovered()], [recovered(), recovered({ status: 'NEW', resolvedBy: null })]]
    const body: any = await (await post(fire({ status: 'resolved' }))).json()
    expect(body.data.ticketResolved).toBe(false)
    expect(h.statusChanges).toEqual([{ from: 'NEW', to: 'IN_PROGRESS' }])
  })

  it('H4 分类不是运维类 / 带 MITRE / 来源不在运维白名单 / 开关关着：都不自动解决', async () => {
    h.active = activeAlert({ ticketId: 'tk-1', ticketNumber: 'TKT-1' })
    const once = async () => ((await (await post(fire({ status: 'resolved' }))).json()) as any).data.ticketResolved

    h.settings = AUTO
    h.ticketById = { 'tk-1': ticket({ category: 'threat' }) }
    h.alertsOfTicket = [[recovered()]]
    expect(await once()).toBe(false)

    h.ticketById = { 'tk-1': ticket() }
    h.alertsOfTicket = [[recovered({ mitreTactics: ['TA0011'] })]]
    expect(await once()).toBe(false)

    h.alertsOfTicket = [[recovered(), recovered({ tags: ['source:cloudwatch'] })]]
    expect(await once()).toBe(false)

    h.settings = { alertPolicy: { autoResolve: { enabled: true, opsCategories: ['infrastructure'] } } }
    h.alertsOfTicket = [[recovered()]]
    expect(await once()).toBe(false)

    h.settings = {}
    expect(await once()).toBe(false)
    expect(h.statusChanges).toHaveLength(0)
  })

  it('M3 恢复后又触发、原工单没结：并回原工单，PENDING 拉回处理中，通知负责人', async () => {
    h.prev = { ticketId: 'tk-1', resolvedBy: ALERT_RECOVERY_RESOLVER }
    h.ticketById = { 'tk-1': ticket({ status: 'PENDING', assigneeId: 'u-ops' }) }
    const res = await post(fire())
    expect(res.status).toBe(201)
    const body: any = await res.json()
    expect(body.data).toMatchObject({ recurred: true, ticketId: 'tk-1', ticketNumber: 'TKT-1' })
    expect(h.tickets).toHaveLength(0)
    expect(h.ticketUpdates[0].data.timeline.create.action).toBe('ALERT_RECURRED')
    expect(h.statusChanges).toEqual([{ from: 'PENDING', to: 'IN_PROGRESS' }])
    expect(h.notifications).toHaveLength(1)
    expect(h.notifications[0]).toMatchObject({ tenantId: 't1', userId: 'u-ops', entityId: 'tk-1' })
    expect(afterAlertLinked).toHaveBeenCalledWith('t1', 'tk-1', 'al-new')
  })

  it('上一条是分析员手动结的：仍按复发建新单', async () => {
    h.prev = { ticketId: 'tk-1', resolvedBy: 'user-1' }
    h.ticketById = { 'tk-1': ticket({ status: 'IN_PROGRESS' }) }
    await post(fire())
    expect(h.tickets).toHaveLength(1)
  })
})
