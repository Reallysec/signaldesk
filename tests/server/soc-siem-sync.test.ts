// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * 工单状态 → ES notable 回写，以及建单后的认领。
 *
 * why 守着：同一次关联搜索常生成多个 notable（每台主机一个），按 sid 粗暴回写会把别的主机的
 * notable 一起关掉 —— 那是在客户的 SIEM 里替人做了错误的结案。宁可找不到不回写，也不能写错。
 * 同理：ES 分析员自己结掉的 notable，SignalDesk 重开工单也不能把它翻出来；
 * 处置结论（disposition）只能来自人，不能来自模型。
 */
const h = vi.hoisted(() => ({
  tenant: { enableSiemSync: true } as { enableSiemSync: boolean } | null,
  ticket: { id: 'tk1', ticketNumber: 'TKT-1' } as { id: string; ticketNumber: string } | null,
  alerts: [] as any[],
  updates: [] as any[],
  connectors: [] as any[],
  http: null as null | ((req: any) => Promise<any>),
  queued: [] as Array<{ name: string; data: any; opts: any }>,
  alertCount: 0,
}))

vi.mock('../../server/lib/prisma', () => ({
  prisma: {
    tenant: { findUnique: vi.fn(async () => h.tenant) },
    ticket: { findFirst: vi.fn(async () => h.ticket) },
    alert: {
      findMany: vi.fn(async () => h.alerts),
      count: vi.fn(async () => h.alertCount),
      update: vi.fn(async (args: any) => {
        h.updates.push(args)
        return {}
      }),
    },
  },
}))
vi.mock('../../server/services/audit', () => ({ writeAuditLog: vi.fn() }))
vi.mock('../../server/services/soc/connectors/store', () => ({
  listEnabledConnectors: vi.fn(async () => h.connectors),
}))
vi.mock('../../server/services/soc/connectors/http', () => ({
  httpRequest: vi.fn((req: any) => h.http!(req)),
}))
vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async () => [{ address: '203.0.113.20', family: 4 }]),
}))
vi.mock('../../server/lib/redis', () => ({ getRedisConnection: () => ({}) }))
vi.mock('bullmq', () => ({
  Queue: class {
    async add(name: string, data: any, opts: any) {
      h.queued.push({ name, data, opts })
    }
  },
  Worker: class {
    on() {}
  },
}))

const { sidOf, esStatusFor, esDispositionFor, syncTicketToSiem, claimTicketNotables, NotableNotReadyError, ticketLink, enqueueSiemClaim, CLAIM_JOB_OPTIONS, refsOf } =
  await import('../../server/services/soc/connectors/siem-sync')
const { findNotableEventIds, findNotables, updateNotables } = await import('../../server/services/soc/connectors/splunk')

const SID = 'scheduler__admin__SplunkEnterpriseSecuritySuite__RMD50b8fa4e491f1884c_at_1792511820_218'
const conn = (es = true, extra: Record<string, unknown> = {}) => ({
  id: 'c1',
  tenantId: 't1',
  kind: 'SPLUNK' as const,
  name: 'esv',
  config: { baseUrl: 'https://splunk.example.com:8089', verifyTls: true, enterpriseSecurity: es, ...extra },
  secret: 'tok',
})

/** 两个同 sid 的 notable：只差 src —— 正是「每台主机一个 notable」的真实形状 */
const NOTABLES = [
  { event_id: 'aaa@@notable@@time1', src: '10.99.3.1', dest: '185.220.101.50', status: '1', status_end: 'false', owner: 'unassigned', disposition: 'disposition:6' },
  { event_id: 'bbb@@notable@@time1', src: '10.99.3.2', dest: '185.220.101.50', status: '1', status_end: 'false', owner: 'unassigned', disposition: 'disposition:6' },
]
const notable = (over: Record<string, unknown> = {}) => [{ ...NOTABLES[0], ...over }]

function splunk(opts: { notables?: any[]; update?: any } = {}) {
  const calls: Array<{ path: string; form: URLSearchParams | null; query: URLSearchParams }> = []
  h.http = async (req: any) => {
    const url = new URL(req.url)
    calls.push({ path: url.pathname, form: req.body ? new URLSearchParams(req.body) : null, query: url.searchParams })
    if (url.pathname.includes('/admin/macros/')) {
      return { status: 200, truncated: false, body: JSON.stringify({ entry: [{ content: { definition: 'index=notable' } }] }) }
    }
    if (url.pathname === '/services/search/jobs') {
      return { status: 200, truncated: false, body: JSON.stringify({ results: opts.notables ?? NOTABLES }) }
    }
    if (url.pathname === '/services/notable_update') {
      return {
        status: 200,
        truncated: false,
        body: JSON.stringify(opts.update ?? { success: true, success_count: 1, failure_count: 0 }),
      }
    }
    throw new Error('unexpected ' + url.pathname)
  }
  return calls
}
const updatesOf = (calls: ReturnType<typeof splunk>) => calls.filter((c) => c.path === '/services/notable_update')

const alertRow = (result: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  id: 'al1',
  externalAlertId: `${SID}-0123456789ab`,
  rawPayload: { sid: SID, result },
  alertTime: new Date('2026-10-20T15:57:01Z'),
  status: 'IN_PROGRESS',
  closedInSiem: false,
  ...over,
})

beforeEach(() => {
  h.tenant = { enableSiemSync: true }
  h.ticket = { id: 'tk1', ticketNumber: 'TKT-1' }
  h.alerts = []
  h.updates = []
  h.connectors = [conn()]
  h.http = null
  h.queued = []
  h.alertCount = 0
  delete process.env.WEBSITE_DOMAIN
})

describe('映射', () => {
  it('从 externalAlertId 取回 sid', () => {
    expect(sidOf(`${SID}-0123456789ab`)).toBe(SID)
    expect(sidOf('SPL-1792511599')).toBeNull()
  })

  it('默认状态映射；NEW / TRIAGE 不回写；连接器可覆盖', () => {
    expect(esStatusFor('RESOLVED')).toBe('4')
    expect(esStatusFor('CLOSED')).toBe('5')
    expect(esStatusFor('NEW')).toBeNull()
    expect(esStatusFor('RESOLVED', { RESOLVED: '7' })).toBe('7')
  })

  it('disposition 只来自配置的告警状态映射，没有默认值', () => {
    expect(esDispositionFor('FALSE_POSITIVE')).toBeNull()
    expect(esDispositionFor('FALSE_POSITIVE', { FALSE_POSITIVE: '3' })).toBe('3')
    expect(esDispositionFor('IN_PROGRESS', { FALSE_POSITIVE: '3' })).toBeNull()
  })
})

describe('findNotables', () => {
  it('同 sid 的多个 notable 按实体筛，只取对得上的那个，并带回当前状态', async () => {
    const calls = splunk()
    const found = await findNotables(conn(), {
      sid: SID,
      row: { src: '10.99.3.2', dest: '185.220.101.50' },
      alertTime: new Date('2026-10-20T15:57:01Z'),
    })
    expect(found).toEqual([{ eventId: 'bbb@@notable@@time1', status: '1', ended: false, owner: 'unassigned', disposition: 'disposition:6' }])
    const search = calls.find((c) => c.path === '/services/search/jobs')!.form!.get('search')!
    expect(search).toContain(`orig_sid="${SID}"`)
    expect(search).toContain('status status_end owner disposition')
    expect(search).not.toContain('`')
  })

  it('连接器配了索引白名单（不含 notable）：内部的 notable 查询不受约束', async () => {
    splunk()
    const ids = await findNotableEventIds(conn(true, { allowedIndexes: ['main'] }), {
      sid: SID,
      row: { src: '10.99.3.2', dest: '185.220.101.50' },
      alertTime: new Date('2026-10-20T15:57:01Z'),
    })
    expect(ids).toEqual(['bbb@@notable@@time1'])
  })

  it('一个都对不上：返回空，不回写', async () => {
    splunk()
    const ids = await findNotableEventIds(conn(), { sid: SID, row: { src: '10.99.9.9' }, alertTime: new Date() })
    expect(ids).toEqual([])
  })

  it('响应动作来的告警自带 event_id：按 id 查当前状态，窗口按 id 里的时间收窄', async () => {
    const id = 'eb4ea38b-4278-4b29-b8af-847c763a6c0a@@notable@@time1792523537'
    const calls = splunk({ notables: [{ event_id: id, status: '5', status_end: 'true', owner: 'alice', disposition: 'disposition:1' }] })
    const found = await findNotables(conn(), { sid: '', row: { event_id: id }, alertTime: new Date() })
    expect(found).toEqual([{ eventId: id, status: '5', ended: true, owner: 'alice', disposition: 'disposition:1' }])
    const form = calls.find((c) => c.path === '/services/search/jobs')!.form!
    expect(form.get('search')).toContain(`event_id="${id}"`)
    expect(Number(form.get('earliest_time'))).toBe(1792523537 - 300)
  })

  it('自带 event_id 但查不到状态：照样返回 id，状态未知', async () => {
    splunk({ notables: [] })
    const found = await findNotables(conn(), { sid: '', row: { event_id: 'zzz@@notable@@t' }, alertTime: new Date() })
    expect(found).toEqual([{ eventId: 'zzz@@notable@@t', status: '', ended: null, owner: '', disposition: '' }])
  })

  it('event_id 带引号：不进 SPL，直接按未知状态返回', async () => {
    const calls = splunk()
    const found = await findNotables(conn(), { sid: '', row: { event_id: 'x"|delete@@notable@@y' }, alertTime: new Date() })
    expect(found[0].ended).toBeNull()
    expect(calls).toHaveLength(0)
  })

  it('sid 带引号等字符：拒绝，杜绝 SPL 注入', async () => {
    splunk()
    await expect(
      findNotableEventIds(conn(), { sid: 'x" OR index=*', row: { src: '1.1.1.1' }, alertTime: new Date() })
    ).rejects.toThrow(/sid has unexpected characters/)
  })
})

describe('updateNotables', () => {
  it('多个 event_id 用重复的 ruleUIDs 提交，不带 output_mode（ES 8 带了会报错）', async () => {
    const calls = splunk({ update: { success: true, success_count: 2, failure_count: 0 } })
    const r = await updateNotables(conn(), { eventIds: ['a@@notable@@1', 'b@@notable@@1'], status: '4', comment: 'c' })
    expect(r).toEqual({ success: 2, failure: 0 })
    const call = updatesOf(calls)[0]
    expect(call.form!.getAll('ruleUIDs')).toEqual(['a@@notable@@1', 'b@@notable@@1'])
    expect(call.form!.get('status')).toBe('4')
    expect(call.form!.has('disposition')).toBe(false)
    expect(call.query.has('output_mode')).toBe(false)
  })

  it('disposition 提交为 disposition:N；只改负责人时不带 status', async () => {
    const calls = splunk()
    await updateNotables(conn(), { eventIds: ['a@@notable@@1'], status: '5', disposition: '3', comment: 'c' })
    expect(updatesOf(calls)[0].form!.get('disposition')).toBe('disposition:3')
    await updateNotables(conn(), { eventIds: ['a@@notable@@1'], newOwner: 'signaldesk', comment: 'c' })
    const claim = updatesOf(calls)[1].form!
    expect(claim.get('newOwner')).toBe('signaldesk')
    expect(claim.has('status')).toBe(false)
  })

  it('disposition 不是数字：拒绝', async () => {
    splunk()
    await expect(updateNotables(conn(), { eventIds: ['a@@notable@@1'], disposition: 'fp', comment: 'c' })).rejects.toThrow(/disposition/)
  })

  it('ES 返回 success=false：抛错交给队列重试', async () => {
    splunk({ update: { success: false, message: 'transition not allowed' } })
    await expect(updateNotables(conn(), { eventIds: ['a@@notable@@1'], status: '5', comment: 'c' })).rejects.toThrow(
      /transition not allowed/
    )
  })
})

/**
 * 回写以工单「当前」状态为准；这里默认让工单当前状态 = 任务的目标状态（正常顺序），
 * 专门测乱序重试的用例自己把 h.ticket.status 钉住。
 */
function syncAt(job: { tenantId: string; ticketId: string; from: string; to: string }) {
  if (h.ticket && !(h.ticket as { pinned?: boolean }).pinned) h.ticket = { ...h.ticket, status: job.to } as typeof h.ticket
  return syncTicketToSiem(job)
}

describe('syncTicketToSiem', () => {
  const job = { tenantId: 't1', ticketId: 'tk1', from: 'IN_PROGRESS', to: 'RESOLVED' }

  it('租户关了 SIEM 同步：什么都不做', async () => {
    h.tenant = { enableSiemSync: false }
    expect((await syncAt(job)).skipped).toBe('SIEM_SYNC_DISABLED')
  })

  it('没有开了 ES 的 Splunk 连接器：跳过', async () => {
    h.connectors = [conn(false)]
    expect((await syncAt(job)).skipped).toBe('NO_ES_CONNECTOR')
  })

  it('状态没有映射（如转 TRIAGE）：跳过', async () => {
    expect((await syncAt({ ...job, to: 'TRIAGE' })).skipped).toBe('STATUS_NOT_MAPPED')
  })

  it('结案：回写对得上的 notable，告警记 closedInSiem；没配 dispositionMap 不写 disposition', async () => {
    const calls = splunk()
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { status: 'FALSE_POSITIVE' })]
    const r = await syncAt(job)
    expect(r).toEqual({ alerts: 1, updated: 1, unmatched: 0, unchanged: 0, guarded: 0 })
    const call = updatesOf(calls)[0]
    expect(call.form!.getAll('ruleUIDs')).toEqual(['aaa@@notable@@time1'])
    expect(call.form!.get('comment')).toContain('TKT-1')
    expect(call.form!.has('disposition')).toBe(false)
    expect(h.updates[0].data).toMatchObject({ closedInSiem: true, siemCloseError: null })
  })

  // 已是目标终态 + closedInSiem：是我们上一次写成的（重试 / 重复流转）。不是我们结的见「结案保护」
  it('去重：notable 已是目标状态，不再写（不重复留言），仍记 closedInSiem', async () => {
    const calls = splunk({ notables: notable({ status: '4', status_end: 'true' }) })
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { closedInSiem: true })]
    const r = await syncAt(job)
    expect(r).toMatchObject({ updated: 0, unchanged: 1 })
    expect(updatesOf(calls)).toHaveLength(0)
    expect(h.updates[0].data).toMatchObject({ closedInSiem: true, siemCloseError: null })
  })

  it('disposition：分析员标了误报 + 配了映射 → 随结案写入；状态相同但 disposition 不同照样写', async () => {
    h.connectors = [conn(true, { dispositionMap: { FALSE_POSITIVE: '3' } })]
    const calls = splunk({ notables: notable({ status: '4', status_end: 'true', disposition: 'disposition:6' }) })
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { status: 'FALSE_POSITIVE', closedInSiem: true })]
    const r = await syncAt(job)
    expect(r.updated).toBe(1)
    expect(updatesOf(calls)[0].form!.get('disposition')).toBe('disposition:3')
  })

  // 工单结案会把名下活跃告警连带置为 RESOLVED（resolvedBy 系统标记）：那不是分析员的结论
  it('disposition：工单结案连带处置的 RESOLVED 不算分析员标的 → 不写；分析员标的 RESOLVED 照写', async () => {
    h.connectors = [conn(true, { dispositionMap: { RESOLVED: '1' } })]
    const calls = splunk({ notables: notable({ status: '4', status_end: 'true' }) })
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { status: 'RESOLVED', resolvedBy: 'system:ticket-closed', closedInSiem: true })]
    expect((await syncAt(job)).unchanged).toBe(1)
    expect(updatesOf(calls)).toHaveLength(0)

    const calls2 = splunk({ notables: notable({ status: '4', status_end: 'true' }) })
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { status: 'RESOLVED', resolvedBy: 'user-1', closedInSiem: true })]
    expect((await syncAt(job)).updated).toBe(1)
    expect(updatesOf(calls2)[0].form!.get('disposition')).toBe('disposition:1')
  })

  // 来源恢复事件自动解决（system:recovered）、以及以后任何 system: 开头的系统标记，同样不是分析员的结论
  it('disposition：来源恢复自动解决的告警（system:recovered）不写 disposition', async () => {
    h.connectors = [conn(true, { dispositionMap: { RESOLVED: '1' } })]
    const calls = splunk({ notables: notable({ status: '4', status_end: 'true' }) })
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { status: 'RESOLVED', resolvedBy: 'system:recovered', closedInSiem: true })]
    expect((await syncAt(job)).unchanged).toBe(1)
    expect(updatesOf(calls)).toHaveLength(0)

    const calls2 = splunk({ notables: notable({ status: '1', status_end: 'false' }) })
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { status: 'RESOLVED', resolvedBy: 'system:future-marker' })]
    await syncAt(job)
    for (const u of updatesOf(calls2)) expect(u.form!.has('disposition')).toBe(false)
  })

  it('disposition：告警状态不在映射里 → 不写；状态已同则去重', async () => {
    h.connectors = [conn(true, { dispositionMap: { FALSE_POSITIVE: '3' } })]
    const calls = splunk({ notables: notable({ status: '4', status_end: 'true' }) })
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { status: 'IN_PROGRESS', closedInSiem: true })]
    expect((await syncAt(job)).unchanged).toBe(1)
    expect(updatesOf(calls)).toHaveLength(0)
  })

  it('disposition 不进非结案流转', async () => {
    h.connectors = [conn(true, { dispositionMap: { FALSE_POSITIVE: '3' } })]
    const calls = splunk()
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { status: 'FALSE_POSITIVE' })]
    await syncAt({ ...job, from: 'NEW', to: 'IN_PROGRESS' })
    expect(updatesOf(calls)[0].form!.has('disposition')).toBe(false)
  })

  it('找不到 notable：不回写，记 siemCloseError，不标已关闭', async () => {
    const calls = splunk()
    h.alerts = [alertRow({ src: '10.99.9.9' })]
    const r = await syncAt(job)
    expect(r.unmatched).toBe(1)
    expect(updatesOf(calls)).toHaveLength(0)
    expect(h.updates[0].data.siemCloseError).toMatch(/找不到/)
    expect(h.updates[0].data.closedInSiem).toBeUndefined()
  })

  it('Splunk 报错：先记下错误再抛出，让队列重试', async () => {
    h.http = async () => ({ status: 503, truncated: false, body: '{"messages":[{"text":"busy"}]}' })
    h.alerts = [alertRow({ src: '10.99.3.1' })]
    await expect(syncAt(job)).rejects.toThrow(/503/)
    expect(h.updates[0].data.siemCloseError).toMatch(/ES 回写失败/)
  })

  it('D7 Splunk 报错文本里带 NUL：剥掉后记下（不然这条告警的回写状态写不进库）', async () => {
    const NUL = String.fromCharCode(0)
    h.http = async () => ({ status: 503, truncated: false, body: JSON.stringify({ messages: [{ text: `bu${NUL}sy` }] }) })
    h.alerts = [alertRow({ src: '10.99.3.1' })]
    await expect(syncAt(job)).rejects.toThrow(/503/)
    expect(h.updates[0].data.siemCloseError).toMatch(/ES 回写失败/)
    expect(h.updates[0].data.siemCloseError).not.toContain(NUL)
  })

  describe('重开保护', () => {
    const reopen = { ...job, from: 'CLOSED', to: 'REOPENED' }

    it('是 SignalDesk 关的：ES 改回处理中，撤掉本地的「已在 SIEM 关闭」', async () => {
      const calls = splunk({ notables: notable({ status: '5', status_end: 'true' }) })
      h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { closedInSiem: true })]
      const r = await syncAt(reopen)
      expect(r.updated).toBe(1)
      expect(updatesOf(calls)[0].form!.get('status')).toBe('2')
      expect(h.updates[0].data).toMatchObject({ closedInSiem: false, closedInSiemAt: null })
    })

    it('是 ES 分析员自己关的（closedInSiem=false）：不重开', async () => {
      const calls = splunk({ notables: notable({ status: '5', status_end: 'true' }) })
      h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { closedInSiem: false })]
      const r = await syncAt(reopen)
      expect(r).toMatchObject({ updated: 0, guarded: 1 })
      expect(updatesOf(calls)).toHaveLength(0)
      expect(h.updates[0].data.closedInSiem).toBeUndefined()
    })

    it('重开后再转处理中：ES 那边仍是别人关的 → 同样不动', async () => {
      const calls = splunk({ notables: notable({ status: '5', status_end: 'true' }) })
      h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { closedInSiem: false })]
      expect((await syncAt({ ...job, from: 'REOPENED', to: 'IN_PROGRESS' })).guarded).toBe(1)
      expect(updatesOf(calls)).toHaveLength(0)
    })

    it('状态读不到：不是我们关的就不动（宁可不写）', async () => {
      const calls = splunk({ notables: [{ event_id: 'aaa@@notable@@time1', src: '10.99.3.1' }] })
      h.alerts = [alertRow({ src: '10.99.3.1' }, { closedInSiem: false })]
      expect((await syncAt({ ...job, from: 'NEW', to: 'IN_PROGRESS' })).guarded).toBe(1)
      expect(updatesOf(calls)).toHaveLength(0)
    })

    it('notable 还开着：正常流转（不是重开）', async () => {
      const calls = splunk()
      h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { closedInSiem: false })]
      expect((await syncAt({ ...job, from: 'NEW', to: 'IN_PROGRESS' })).updated).toBe(1)
      expect(updatesOf(calls)[0].form!.get('status')).toBe('2')
    })

    it('读不到 status_end 时按本连接器映射的结案状态判终态', async () => {
      const calls = splunk({ notables: notable({ status: '5', status_end: undefined }) })
      h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { closedInSiem: false })]
      expect((await syncAt(reopen)).guarded).toBe(1)
      expect(updatesOf(calls)).toHaveLength(0)
    })
  })
})

describe('认领 claimTicketNotables', () => {
  const job = { tenantId: 't1', ticketId: 'tk1' }

  it('没配 esOwner：不认领', async () => {
    const calls = splunk()
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' })]
    expect((await claimTicketNotables(job)).skipped).toBe('NO_ES_OWNER')
    expect(calls).toHaveLength(0)
  })

  it('租户关了 SIEM 同步：不认领', async () => {
    h.tenant = { enableSiemSync: false }
    h.connectors = [conn(true, { esOwner: 'signaldesk' })]
    expect((await claimTicketNotables(job)).skipped).toBe('SIEM_SYNC_DISABLED')
  })

  it('认领：newOwner + 接管留言（配了公网地址带链接），不改状态', async () => {
    process.env.WEBSITE_DOMAIN = 'https://desk.example.com/'
    h.connectors = [conn(true, { esOwner: 'signaldesk' })]
    const calls = splunk()
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' })]
    const r = await claimTicketNotables(job)
    expect(r).toEqual({ claimed: 1, alreadyOwned: 0, ended: 0 })
    const form = updatesOf(calls)[0].form!
    expect(form.getAll('ruleUIDs')).toEqual(['aaa@@notable@@time1'])
    expect(form.get('newOwner')).toBe('signaldesk')
    expect(form.has('status')).toBe(false)
    expect(form.get('comment')).toMatch(/^\[SignalDesk\] .*TKT-1/)
    expect(form.get('comment')).toContain('https://desk.example.com/tickets/tk1')
  })

  it('已经归 esOwner：跳过（重试不重复留言）；已是终态：不碰', async () => {
    h.connectors = [conn(true, { esOwner: 'signaldesk' })]
    const calls = splunk({ notables: notable({ owner: 'SignalDesk' }) })
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' })]
    expect(await claimTicketNotables(job)).toEqual({ claimed: 0, alreadyOwned: 1, ended: 0 })
    splunk({ notables: notable({ status: '5', status_end: 'true' }) })
    expect(await claimTicketNotables(job)).toEqual({ claimed: 0, alreadyOwned: 0, ended: 1 })
    expect(updatesOf(calls)).toHaveLength(0)
  })

  it('notable 还没写出来：抛 NotableNotReadyError 让队列退避重试', async () => {
    h.connectors = [conn(true, { esOwner: 'signaldesk' })]
    splunk({ notables: [] })
    h.alerts = [alertRow({ src: '10.99.3.1' })]
    await expect(claimTicketNotables(job)).rejects.toBeInstanceOf(NotableNotReadyError)
  })

  it('建单钩子：只有带 Splunk 告警的工单才入队，延迟 + 退避', async () => {
    h.alertCount = 0
    await enqueueSiemClaim(job)
    expect(h.queued).toHaveLength(0)
    h.alertCount = 1
    await enqueueSiemClaim(job)
    expect(h.queued).toEqual([{ name: 'claim', data: job, opts: CLAIM_JOB_OPTIONS }])
    expect(CLAIM_JOB_OPTIONS.delay).toBeGreaterThan(0)
    expect(CLAIM_JOB_OPTIONS.attempts).toBeGreaterThan(1)
  })

  it('链接只在配了非本机地址时带', () => {
    expect(ticketLink('tk1', undefined)).toBeNull()
    expect(ticketLink('tk1', 'http://localhost:5173')).toBeNull()
    expect(ticketLink('tk1', 'http://127.0.0.1:3000')).toBeNull()
    expect(ticketLink('tk1', 'javascript:alert(1)')).toBeNull()
    expect(ticketLink('tk1', 'https://desk.example.com')).toBe('https://desk.example.com/tickets/tk1')
  })
})

describe('乱序重试（联调实测：VPN 中断期间工单 处理中 → 已解决）', () => {
  it('迟到的「处理中」任务重试时工单已解决：按当前状态写 4，不把 notable 改回处理中', async () => {
    const calls = splunk()
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { closedInSiem: true })]
    h.ticket = { id: 'tk1', ticketNumber: 'TKT-1', status: 'RESOLVED', pinned: true } as typeof h.ticket
    const r = await syncTicketToSiem({ tenantId: 't1', ticketId: 'tk1', from: 'NEW', to: 'IN_PROGRESS' })
    // 要么写了 4，要么 notable 已是 4 被跳过 —— 总之走到了回写判定，不是空跑
    expect(r.updated + r.unchanged).toBeGreaterThan(0)
    const statuses = calls.filter((c) => c.path === '/services/notable_update').map((c) => c.form!.get('status'))
    expect(statuses).not.toContain('2')
    expect(statuses.every((st) => st === '4')).toBe(true)
  })
})

// ================================================================
// E2E 缺陷回归（Splunk 10.4 + ES 8.7 联调，deploy/e2e/scenarios/chain）
// ================================================================

const SID2 = 'scheduler__admin__SplunkEnterpriseSecuritySuite__RMD50b8fa4e491f1884c_at_1792511880_219'
const SEARCH_HEAD = 'es-search-head-01'

/**
 * 关联搜索一次命中两台主机（同一个外部源 IP）：ES 写出两条 notable，orig_sid 相同、
 * 只差 orig_host（ES 把结果行的 host 改名成 orig_host，notable 自己的 host 是搜索头）。
 */
const MULTI_HOST = [
  { event_id: 'd1@@notable@@time1', orig_sid: SID, orig_host: 'chain-d1', host: SEARCH_HEAD, src: '185.220.101.9', status: '1', status_end: 'false', owner: 'unassigned' },
  { event_id: 'd2@@notable@@time1', orig_sid: SID, orig_host: 'chain-d2', host: SEARCH_HEAD, src: '185.220.101.9', status: '1', status_end: 'false', owner: 'unassigned' },
]
/** 同一条规则对 d1 再触发一次（新 sid）：第二轮的 notable */
const REFIRE = [
  { event_id: 'd1b@@notable@@time2', orig_sid: SID2, orig_host: 'chain-d1', host: SEARCH_HEAD, src: '185.220.101.9', status: '1', status_end: 'false', owner: 'unassigned' },
  { event_id: 'd2b@@notable@@time2', orig_sid: SID2, orig_host: 'chain-d2', host: SEARCH_HEAD, src: '185.220.101.9', status: '1', status_end: 'false', owner: 'unassigned' },
]
const searchesOf = (calls: ReturnType<typeof splunk>) =>
  calls.filter((c) => c.path === '/services/search/jobs').map((c) => c.form!.get('search')!)

describe('D1 多主机关联搜索：notable 按 orig_host 区分', () => {
  const row = { host: 'chain-d1', src: '185.220.101.9', count: '57' }

  it('结果行的 host 去比 notable 的 orig_host：只认自己主机的那条', async () => {
    const calls = splunk({ notables: MULTI_HOST })
    const found = await findNotables(conn(), { sid: SID, row, alertTime: new Date('2026-10-20T15:57:01Z') })
    expect(found.map((n) => n.eventId)).toEqual(['d1@@notable@@time1'])
    expect(searchesOf(calls)[0]).toContain('orig_host')
  })

  it('结果行认出了主机、notable 都对不上：一条也不认（不回落成同 sid 的全部）', async () => {
    splunk({ notables: MULTI_HOST })
    expect(await findNotableEventIds(conn(), { sid: SID, row: { ...row, host: 'chain-d9' }, alertTime: new Date() })).toEqual([])
  })

  it('结果行本身带 orig_host（搜的就是 notable）时用它', async () => {
    splunk({ notables: MULTI_HOST })
    const ids = await findNotableEventIds(conn(), {
      sid: SID,
      row: { orig_host: 'chain-d2', host: SEARCH_HEAD, src: '185.220.101.9' },
      alertTime: new Date(),
    })
    expect(ids).toEqual(['d2@@notable@@time1'])
  })

  it('结果行一个实体字段都没有：同 sid 有多条 notable 时一条也不认，只有一条时认它', async () => {
    splunk({ notables: MULTI_HOST })
    expect(await findNotableEventIds(conn(), { sid: SID, row: { count: '3' }, alertTime: new Date() })).toEqual([])
    splunk({ notables: [MULTI_HOST[0]] })
    expect(await findNotableEventIds(conn(), { sid: SID, row: { count: '3' }, alertTime: new Date() })).toEqual(['d1@@notable@@time1'])
  })

  it('d1 的工单推进到处理中：只回写 d1 的 notable，d2 不动', async () => {
    const calls = splunk({ notables: MULTI_HOST })
    h.alerts = [alertRow(row)]
    const r = await syncAt({ tenantId: 't1', ticketId: 'tk1', from: 'NEW', to: 'IN_PROGRESS' })
    expect(r.updated).toBe(1)
    expect(updatesOf(calls).flatMap((c) => c.form!.getAll('ruleUIDs'))).toEqual(['d1@@notable@@time1'])
  })

  it('认领只认领 d1 的 notable', async () => {
    h.connectors = [conn(true, { esOwner: 'signaldesk' })]
    const calls = splunk({ notables: MULTI_HOST })
    h.alerts = [alertRow(row)]
    expect((await claimTicketNotables({ tenantId: 't1', ticketId: 'tk1' })).claimed).toBe(1)
    expect(updatesOf(calls).flatMap((c) => c.form!.getAll('ruleUIDs'))).toEqual(['d1@@notable@@time1'])
  })
})

describe('D2 重复触发去重进同一条告警：每次触发的 notable 都认领、回写', () => {
  const refs = [
    { sid: SID, at: '2026-10-20T15:57:01.000Z', row: { host: 'chain-d1', src: '185.220.101.9' } },
    { sid: SID2, at: '2026-10-20T15:58:01.000Z', row: { host: 'chain-d1', src: '185.220.101.9' } },
  ]
  // 去重把 rawPayload 覆盖成了第二次触发的报文，externalAlertId 还是第一次的
  const refired = (over: Record<string, unknown> = {}) =>
    alertRow({ host: 'chain-d1', src: '185.220.101.9' }, { rawPayload: { sid: SID2, result: { host: 'chain-d1', src: '185.220.101.9' } }, siemRefs: refs, ...over })

  it('结案：两次触发的 d1 notable 都 Resolved，d2 的一条不碰', async () => {
    const calls = splunk({ notables: [...MULTI_HOST, ...REFIRE] })
    h.alerts = [refired()]
    const r = await syncAt({ tenantId: 't1', ticketId: 'tk1', from: 'IN_PROGRESS', to: 'RESOLVED' })
    expect(r).toMatchObject({ unmatched: 0, guarded: 0 })
    expect(updatesOf(calls).flatMap((c) => c.form!.getAll('ruleUIDs')).sort()).toEqual(['d1@@notable@@time1', 'd1b@@notable@@time2'])
    // 两个 sid 合在一次搜索里查
    const spl = searchesOf(calls)
    expect(spl).toHaveLength(1)
    expect(spl[0]).toContain(`orig_sid="${SID}"`)
    expect(spl[0]).toContain(`orig_sid="${SID2}"`)
  })

  it('认领：第二次触发的 notable 也认领', async () => {
    h.connectors = [conn(true, { esOwner: 'signaldesk' })]
    const calls = splunk({ notables: [...MULTI_HOST, ...REFIRE] })
    h.alerts = [refired()]
    expect((await claimTicketNotables({ tenantId: 't1', ticketId: 'tk1' })).claimed).toBe(1)
    expect(updatesOf(calls)[0].form!.getAll('ruleUIDs').sort()).toEqual(['d1@@notable@@time1', 'd1b@@notable@@time2'])
  })

  it('认领：第二次触发的 notable 还没落盘 → 先认领已有的，再抛 NotableNotReadyError 让队列重试', async () => {
    h.connectors = [conn(true, { esOwner: 'signaldesk' })]
    const calls = splunk({ notables: MULTI_HOST })
    h.alerts = [refired()]
    await expect(claimTicketNotables({ tenantId: 't1', ticketId: 'tk1' })).rejects.toBeInstanceOf(NotableNotReadyError)
    expect(updatesOf(calls)[0].form!.getAll('ruleUIDs')).toEqual(['d1@@notable@@time1'])
  })

  it('加列之前的老告警（siemRefs 为空）：从 externalAlertId 与被覆盖的 rawPayload 还原出两个 sid', () => {
    const got = refsOf(refired({ siemRefs: [] }) as any)
    expect(got.map((x) => x.sid)).toEqual([SID, SID2])
    expect(got.every((x) => (x.row as any)?.host === 'chain-d1')).toBe(true)
  })

  it('引用里的时间决定搜索窗：隔天的重复触发也搜得到', async () => {
    const calls = splunk({ notables: [...MULTI_HOST, ...REFIRE] })
    h.alerts = [refired({ siemRefs: [refs[0], { ...refs[1], at: '2026-10-25T00:00:00.000Z' }] })]
    await syncAt({ tenantId: 't1', ticketId: 'tk1', from: 'NEW', to: 'IN_PROGRESS' })
    const form = calls.find((c) => c.path === '/services/search/jobs')!.form!
    expect(Number(form.get('latest_time'))).toBeGreaterThanOrEqual(Date.parse('2026-10-26T00:00:00Z') / 1000)
  })

  it('Incident Review 的 notable 行（event_id）去重进来：两个 event_id 一次查、一起回写', async () => {
    const a = '11111111-1111-1111-1111-111111111111@@notable@@time1792523537'
    const b = '22222222-2222-2222-2222-222222222222@@notable@@time1792523600'
    const calls = splunk({
      notables: [
        { event_id: a, status: '1', status_end: 'false', owner: 'unassigned' },
        { event_id: b, status: '1', status_end: 'false', owner: 'unassigned' },
      ],
    })
    h.alerts = [alertRow({ event_id: b }, { siemRefs: [{ eventId: a, at: '2026-10-20T15:57:01Z' }, { eventId: b, at: '2026-10-20T15:58:01Z' }] })]
    expect((await syncAt({ tenantId: 't1', ticketId: 'tk1', from: 'NEW', to: 'IN_PROGRESS' })).updated).toBe(1)
    expect(searchesOf(calls)).toHaveLength(1)
    expect(updatesOf(calls)[0].form!.getAll('ruleUIDs')).toEqual([a, b])
  })
})

describe('D4 结案保护：ES 分析员自己结的 notable', () => {
  // 联调实测：分析员把 notable 关成 Closed(5)，SignalDesk 工单 RESOLVED 时被改成 Resolved(4)、
  // 记成 closedInSiem=true，工单 REOPENED 时又被重开成 In Progress(2)
  const closedByAnalyst = () => notable({ status: '5', status_end: 'true', owner: 'alice' })

  it('工单 RESOLVED：不把分析员的 Closed(5) 改成 Resolved(4)，也不记 closedInSiem', async () => {
    const calls = splunk({ notables: closedByAnalyst() })
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { closedInSiem: false })]
    const r = await syncAt({ tenantId: 't1', ticketId: 'tk1', from: 'IN_PROGRESS', to: 'RESOLVED' })
    expect(r).toMatchObject({ updated: 0, guarded: 1, unchanged: 0 })
    expect(updatesOf(calls)).toHaveLength(0)
    expect(h.updates[0].data.closedInSiem).toBeUndefined()
    expect(h.updates[0].data.siemCloseError).toBeNull()
  })

  it('工单 CLOSED（目标状态恰好也是 5）：同样不算 SignalDesk 关的', async () => {
    const calls = splunk({ notables: closedByAnalyst() })
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { closedInSiem: false })]
    expect((await syncAt({ tenantId: 't1', ticketId: 'tk1', from: 'RESOLVED', to: 'CLOSED' })).guarded).toBe(1)
    expect(updatesOf(calls)).toHaveLength(0)
    expect(h.updates[0].data.closedInSiem).toBeUndefined()
  })

  it('接着工单 REOPENED：仍不重开', async () => {
    const calls = splunk({ notables: closedByAnalyst() })
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { closedInSiem: false })]
    expect((await syncAt({ tenantId: 't1', ticketId: 'tk1', from: 'RESOLVED', to: 'REOPENED' })).guarded).toBe(1)
    expect(updatesOf(calls)).toHaveLength(0)
  })

  it('SignalDesk 自己结过的（closedInSiem=true）：RESOLVED → CLOSED 照常写 5', async () => {
    const calls = splunk({ notables: notable({ status: '4', status_end: 'true' }) })
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { closedInSiem: true })]
    expect((await syncAt({ tenantId: 't1', ticketId: 'tk1', from: 'RESOLVED', to: 'CLOSED' })).updated).toBe(1)
    expect(updatesOf(calls)[0].form!.get('status')).toBe('5')
  })
})

describe('认领时机', () => {
  it('(a) 认领任务跑时工单已被快速结案：SignalDesk 自己结的 notable 照样认领', async () => {
    h.connectors = [conn(true, { esOwner: 'signaldesk' })]
    const calls = splunk({ notables: notable({ status: '4', status_end: 'true' }) })
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' }, { closedInSiem: true })]
    expect(await claimTicketNotables({ tenantId: 't1', ticketId: 'tk1' })).toEqual({ claimed: 1, alreadyOwned: 0, ended: 0 })
    expect(updatesOf(calls)[0].form!.get('newOwner')).toBe('signaldesk')
    expect(updatesOf(calls)[0].form!.has('status')).toBe(false)
  })

  it('(b) 退避拉长到小时级：VPN 断一两个小时认领也不丢', () => {
    const { attempts, backoff } = CLAIM_JOB_OPTIONS as { attempts: number; backoff: { delay: number } }
    let total = 0
    for (let i = 0; i < attempts - 1; i++) total += backoff.delay * 2 ** i
    expect(total).toBeGreaterThan(3 * 3600_000)
  })

  it('(b) 兜底：回写时负责人还不是 esOwner → 同一次 notable_update 顺带认领', async () => {
    h.connectors = [conn(true, { esOwner: 'signaldesk' })]
    const calls = splunk()
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' })]
    const r = await syncAt({ tenantId: 't1', ticketId: 'tk1', from: 'NEW', to: 'IN_PROGRESS' })
    expect(r).toMatchObject({ updated: 1, claimed: 1 })
    const form = updatesOf(calls)[0].form!
    expect(form.get('status')).toBe('2')
    expect(form.get('newOwner')).toBe('signaldesk')
    expect(form.get('comment')).toContain('TKT-1: NEW → IN_PROGRESS')
    expect(form.get('comment')).toMatch(/\[SignalDesk\]/)
  })

  it('(b) 兜底：已归 esOwner 的不再带 newOwner；已是目标状态但没认领的只改负责人', async () => {
    h.connectors = [conn(true, { esOwner: 'signaldesk' })]
    let calls = splunk({ notables: notable({ owner: 'signaldesk' }) })
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' })]
    await syncAt({ tenantId: 't1', ticketId: 'tk1', from: 'NEW', to: 'IN_PROGRESS' })
    expect(updatesOf(calls)[0].form!.has('newOwner')).toBe(false)

    calls = splunk({ notables: notable({ status: '2' }) })
    const r = await syncAt({ tenantId: 't1', ticketId: 'tk1', from: 'NEW', to: 'IN_PROGRESS' })
    expect(r).toMatchObject({ updated: 0, unchanged: 1, claimed: 1 })
    expect(updatesOf(calls)[0].form!.has('status')).toBe(false)
    expect(updatesOf(calls)[0].form!.get('newOwner')).toBe('signaldesk')
  })

  it('(b) 兜底不碰分析员结掉的 notable', async () => {
    h.connectors = [conn(true, { esOwner: 'signaldesk' })]
    const calls = splunk({ notables: notable({ status: '5', status_end: 'true', owner: 'alice' }) })
    h.alerts = [alertRow({ src: '10.99.3.1', dest: '185.220.101.50' })]
    await syncAt({ tenantId: 't1', ticketId: 'tk1', from: 'IN_PROGRESS', to: 'RESOLVED' })
    expect(updatesOf(calls)).toHaveLength(0)
  })
})

describe('D5 告警并入已有工单后认领', () => {
  it('并入钩子：只在「还没跑」的认领任务上合并，不用固定 jobId', async () => {
    h.alertCount = 2
    await enqueueSiemClaim({ tenantId: 't1', ticketId: 'tk1' }, { debounce: true })
    expect(h.queued).toHaveLength(1)
    // 固定 jobId 会让 BullMQ 静默丢弃同 id 的后续任务（即使前一个已完成）——联调实测漏认领
    expect(h.queued[0].opts.jobId).toBeUndefined()
    expect(h.queued[0].opts.deduplication).toEqual({ id: 'claim-tk1' })
    // 不设 ttl：去重只在任务完成前有效
    expect(h.queued[0].opts.deduplication.ttl).toBeUndefined()
    expect(h.queued[0].opts.attempts).toBe(CLAIM_JOB_OPTIONS.attempts)
  })

  it('connectors 模块实现 onAlertLinked', async () => {
    const { connectorsModule } = await import('../../server/services/soc/connectors')
    h.alertCount = 1
    await connectorsModule.onAlertLinked!('t1', 'tk1', 'al9')
    expect(h.queued[0]).toMatchObject({ name: 'claim', data: { tenantId: 't1', ticketId: 'tk1' } })
  })
})
