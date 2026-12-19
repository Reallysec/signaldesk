// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

/**
 * 告警报文顶层的结构化 `ai` 字段（services/alert-ai.ts）。
 *
 *  - 纯函数：每个字段可选、类型不对的丢掉、超长截断、数组里的坏元素逐个丢；整个不是对象 / 全不可用为 null
 *  - 真库：webhook 带畸形 ai 照样建告警、建单；规整后的结果落 Alert.aiInsight；去重计数时新的 ai 覆盖旧的，
 *    没带 ai 的那次不清掉
 *
 * 真库部分需要可达的 Postgres（TEST_DATABASE_URL 或 DATABASE_URL），否则跳过。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''
const hasDb = /:\/\/[^@]+@[^:/]+:\d+\//.test(DB_URL)
if (hasDb) process.env.DATABASE_URL = DB_URL

let authTenantId = ''

vi.mock('../../server/lib/queue', () => {
  const fake = { add: vi.fn(async () => ({ id: 'job' })) }
  return { slaAttachQueue: fake, slaCheckQueue: fake, notificationQueue: fake, aiTriageQueue: fake, automationQueue: fake }
})
vi.mock('../../server/lib/event-bus', () => ({ eventBus: { emit: vi.fn(), on: vi.fn() } }))
vi.mock('../../server/services/notification', () => ({ triggerNotification: vi.fn() }))
vi.mock('../../server/services/automation-events', () => ({ enqueueAutomation: vi.fn(), buildTicketFacts: vi.fn(() => ({})) }))
vi.mock('../../server/services/audit', () => ({ writeAuditLog: vi.fn() }))
vi.mock('../../server/services/assignment', () => ({ autoAssignTicket: vi.fn(async () => {}) }))
vi.mock('../../server/services/soc', () => ({
  socAfterTicketCreated: vi.fn(async () => {}),
  socAfterAlertLinked: vi.fn(async () => {}),
  socAfterTicketStatusChanged: vi.fn(async () => {}),
}))
vi.mock('../../server/middleware/api-key', () => ({
  apiKeyAuth: () => async (c: any, next: any) => {
    c.set('tenantId', authTenantId)
    c.set('apiKeyId', 'key-ai')
    await next()
  },
  requireScope: () => async (_c: any, next: any) => next(),
}))
vi.mock('../../server/middleware/rate-limit', () => ({
  rateLimiter: () => async (_c: any, next: any) => next(),
  getClientIp: () => '127.0.0.1',
}))

const { parseAlertAi, AI_SUMMARY_MAX, AI_ACTIONS_MAX, AI_ACTION_LEN_MAX, AI_ASSETS_MAX } = await import(
  '../../server/services/alert-ai'
)

describe('parseAlertAi（宽松校验）', () => {
  it('完整字段原样规整；severity 大小写不敏感；首尾空白去掉', () => {
    expect(
      parseAlertAi({
        ai: {
          summary: '  扫描器触发，非真实攻击  ',
          is_likely_false_positive: true,
          recommended_actions: ['加白扫描器 IP', '复核规则阈值'],
          affected_assets: ['pay-api-01', '10.30.0.5'],
          severity: 'high',
          confidence: 0.82,
          analysis_id: 'an-123',
        },
      })
    ).toEqual({
      summary: '扫描器触发，非真实攻击',
      is_likely_false_positive: true,
      recommended_actions: ['加白扫描器 IP', '复核规则阈值'],
      affected_assets: ['pay-api-01', '10.30.0.5'],
      severity: 'HIGH',
      confidence: 0.82,
      analysis_id: 'an-123',
    })
  })

  it('类型不对的字段丢掉，其余照收', () => {
    expect(
      parseAlertAi({
        ai: {
          summary: 42,
          is_likely_false_positive: 'yes',
          recommended_actions: '不是数组',
          affected_assets: ['ok', 7, null, '', { x: 1 }],
          severity: 'SEVERE',
          confidence: 150,
          analysis_id: ['x'],
          extra: 'ignored',
        },
      })
    ).toEqual({ affected_assets: ['ok'] })
  })

  it('超长截断：summary、条数、每条长度', () => {
    const r = parseAlertAi({
      ai: {
        summary: 's'.repeat(AI_SUMMARY_MAX + 50),
        recommended_actions: Array.from({ length: AI_ACTIONS_MAX + 5 }, (_, i) => `${i}`.padEnd(AI_ACTION_LEN_MAX + 10, 'a')),
        affected_assets: Array.from({ length: AI_ASSETS_MAX + 5 }, (_, i) => `h${i}`),
      },
    })!
    expect(r.summary!.length).toBe(AI_SUMMARY_MAX)
    expect(r.recommended_actions).toHaveLength(AI_ACTIONS_MAX)
    expect(r.recommended_actions!.every((a) => a.length === AI_ACTION_LEN_MAX)).toBe(true)
    expect(r.affected_assets).toHaveLength(AI_ASSETS_MAX)
  })

  it('没有 ai、ai 不是对象、全部字段都不可用：null', () => {
    expect(parseAlertAi({ title: 'x' })).toBeNull()
    expect(parseAlertAi({ ai: 'AI 说是误报' })).toBeNull()
    expect(parseAlertAi({ ai: ['x'] })).toBeNull()
    expect(parseAlertAi({ ai: { summary: '   ', recommended_actions: [] } })).toBeNull()
    expect(parseAlertAi(null)).toBeNull()
    expect(parseAlertAi([{ ai: { summary: 'x' } }])).toBeNull()
  })

  it('confidence：数字或文字档位 HIGH / MEDIUM / LOW（大小写不敏感，规整成大写）；不认识的字符串丢掉', () => {
    expect(parseAlertAi({ ai: { confidence: 'high' } })).toEqual({ confidence: 'HIGH' })
    expect(parseAlertAi({ ai: { confidence: ' Medium ' } })).toEqual({ confidence: 'MEDIUM' })
    expect(parseAlertAi({ ai: { confidence: 'LOW' } })).toEqual({ confidence: 'LOW' })
    expect(parseAlertAi({ ai: { confidence: 85 } })).toEqual({ confidence: 85 })
    expect(parseAlertAi({ ai: { confidence: 'very high', summary: 'x' } })).toEqual({ summary: 'x' })
    expect(parseAlertAi({ ai: { confidence: '0.8', summary: 'x' } })).toEqual({ summary: 'x' })
  })

  it('疑似误报 false 也是有效值', () => {
    expect(parseAlertAi({ ai: { is_likely_false_positive: false } })).toEqual({ is_likely_false_positive: false })
  })
})

// ============================ 真库：webhook ============================

let prisma: any
let app: any
let seq = 0
const SUFFIX = Date.now().toString(36)

const post = (body: unknown) =>
  app.request('/webhook/splunk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

const notable = (fp: string, extra: Record<string, unknown> = {}) => ({
  search_name: `rule ${fp}`,
  sid: `scheduler__ai_${SUFFIX}_${++seq}`,
  result: { src: '10.9.9.9', user: 'alice', urgency: 'high', event_id: `EV-${SUFFIX}-${seq}` },
  fingerprint: `${authTenantId}-${fp}`,
  ...extra,
})

beforeAll(async () => {
  if (!hasDb) return
  ;({ prisma } = await import('../../server/lib/prisma'))
  const { alertRoutes } = await import('../../server/routes/alerts')
  const { errorHandler } = await import('../../server/middleware/error-handler')
  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/', alertRoutes)
  app.onError(errorHandler)
  authTenantId = (await prisma.tenant.create({ data: { name: 'alert-ai ' + SUFFIX }, select: { id: true } })).id
})

afterAll(async () => {
  if (!hasDb || !authTenantId) return
  await prisma.alert.deleteMany({ where: { tenantId: authTenantId } })
  await prisma.ticketTimeline.deleteMany({ where: { ticket: { tenantId: authTenantId } } })
  await prisma.ticket.deleteMany({ where: { tenantId: authTenantId } }).catch(() => {})
  await prisma.tenant.delete({ where: { id: authTenantId } }).catch(() => {})
})

describe.skipIf(!hasDb)('webhook 带 ai', () => {
  it('畸形 ai 照样建告警、建单；能用的字段落 aiInsight', async () => {
    const res = await post(
      notable('bad-ai', { ai: { summary: ['不是字符串'], is_likely_false_positive: 'maybe', recommended_actions: [1, '封禁 10.9.9.9'], confidence: 'certain' } })
    )
    expect(res.status).toBeLessThan(300)
    const { data } = await res.json()
    expect(data.ticketId).toBeTruthy()
    const alert = await prisma.alert.findUnique({ where: { id: data.alertId ?? data.id } })
    expect(alert.aiInsight).toEqual({ recommended_actions: ['封禁 10.9.9.9'] })
    // 原文照旧在 rawPayload 里
    expect(alert.rawPayload.ai.summary).toEqual(['不是字符串'])
  })

  it('ai 整个是字符串：照样建单，aiInsight 为空', async () => {
    const res = await post(notable('str-ai', { ai: '### Markdown 报告' }))
    const { data } = await res.json()
    expect(data.ticketId).toBeTruthy()
    expect((await prisma.alert.findUnique({ where: { id: data.alertId ?? data.id } })).aiInsight).toBeNull()
  })

  it('去重计数：带新 ai 覆盖，没带不清掉', async () => {
    const first = await (await post(notable('dedup', { ai: { summary: '第一次', is_likely_false_positive: false } }))).json()
    await post(notable('dedup', { ai: { summary: '第二次', is_likely_false_positive: true } }))
    let alert = await prisma.alert.findUnique({ where: { id: first.data.alertId ?? first.data.id } })
    expect(alert.occurrenceCount).toBe(2)
    expect(alert.aiInsight).toEqual({ summary: '第二次', is_likely_false_positive: true })
    await post(notable('dedup'))
    alert = await prisma.alert.findUnique({ where: { id: first.data.alertId ?? first.data.id } })
    expect(alert.occurrenceCount).toBe(3)
    expect(alert.aiInsight).toEqual({ summary: '第二次', is_likely_false_positive: true })
  })
})
