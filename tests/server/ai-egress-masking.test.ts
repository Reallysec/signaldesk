// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { HAS_SERVER_EE } from '../helpers/ee'

/**
 * AI 出站脱敏（联调发现：支付类告警里的完整测试卡号原样进了分诊请求）。
 *
 * 脱敏挡在 ai.ts 的唯一出口 postChatCompletion：callAi / callAiWithTools 不管调用方记没记得
 * 调 masking，发出去的 messages 一律按租户设置（默认 pii）脱敏。这里全部 mock 到 fetch 这一层，
 * 断言的是真正的请求体，而不是调用方传进 callAi 的参数。
 *
 * 覆盖：统一出口；每个调用点（分诊、ai-analyze、收尾报告、口语化改写、调查 Agent）；
 * AIAudit 只存脱敏后的 prompt；共用脱敏器不二次替换；EC2 实例 ID 不被当卡号。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

/** Visa 测试卡号（过 Luhn） */
const CARD = '4111111111111111'
const CARD_SPACED = '4111 1111 1111 1111'
/** 回归：数字段 6956928725537 恰好过 Luhn，曾被遮成 i-f[CARD#1]c45 */
const EC2 = 'i-f6956928725537c45'
const SPLUNK_ALERT = `Splunk notable: payment gateway anomaly card_number=${CARD} host=pay-gw-01 instance=${EC2} src=10.1.2.3`

const h = vi.hoisted(() => {
  const state = {
    aiSoc: {} as Record<string, unknown>,
    tenantFails: false,
    ticket: null as any,
    alerts: [] as any[],
    audits: [] as any[],
    /** 写进工单 / 交接单的内容 */
    writes: [] as any[],
  }
  const aiConfigRow = {
    id: 'cfg', tenantId: 't1', provider: 'OPENAI', isDefault: true, status: 'ACTIVE',
    auth: { apiKey: 'sk-test' },
    modelParams: { model: 'gpt-4o', maxTokens: 500, temperature: 0, topP: 1 },
    endpoint: {}, rateLimit: null, features: null,
  }
  const explicit: Record<string, any> = {
    tenant: {
      findUnique: async (args: any) => {
        if (state.tenantFails) throw new Error('db down')
        // 设置读取必须按租户 id 查
        if (args?.where?.id !== 't1') return null
        return { settings: { aiSoc: state.aiSoc } }
      },
      findFirst: async () => ({ settings: { aiSoc: state.aiSoc } }),
    },
    ticket: {
      findFirst: async () => state.ticket,
      findMany: async () => [],
      update: async (args: any) => {
        state.writes.push(args.data)
        return state.ticket
      },
    },
    onCallHandover: {
      findFirst: async () => ({ id: 'hv1', notes: null, snapshot: {} }),
      updateMany: async (args: any) => {
        state.writes.push(args.data)
        return { count: 1 }
      },
    },
    alert: { findMany: async () => state.alerts },
    ticketRelation: { findMany: async () => [] },
    aIConfig: { findFirst: async () => aiConfigRow, update: async () => ({}) },
    aIAudit: {
      create: async (args: any) => {
        state.audits.push(args.data)
        return args.data
      },
    },
    aiInvestigation: {
      create: async () => ({ id: 'inv1' }),
      update: async () => ({}),
    },
  }
  const prisma: any = new Proxy(explicit, {
    get(target, key: string) {
      if (key in target) return target[key]
      // 其余模型的查询一律空结果
      return new Proxy({}, { get: () => async () => null })
    },
  })
  return { state, prisma }
})

vi.mock('../../server/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('../../server/lib/event-bus', () => ({ eventBus: { emit: vi.fn() } }))
vi.mock('../../server/lib/queue', () => {
  const fake = { add: vi.fn(async () => ({ id: 'job' })), upsertJobScheduler: vi.fn(), removeJobScheduler: vi.fn() }
  return {
    slaAttachQueue: fake, slaCheckQueue: fake, notificationQueue: fake,
    aiTriageQueue: fake, ldapSyncQueue: fake, retentionQueue: fake, automationQueue: fake,
  }
})
vi.mock('../../server/lib/outbound-url', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  // 不做真实 DNS 解析
  return { ...actual, resolvedHostError: async () => null, outboundPost: (...a: Parameters<typeof fetch>) => fetch(...a) }
})
vi.mock('../../server/services/survey', () => ({ getTicketSurvey: async () => null }))
vi.mock('../../server/middleware/auth', () => ({
  auth: () => async (c: any, next: any) => {
    c.set('tenantId', 't1')
    c.set('user', { userId: 'u1', name: 'U', role: 'OPS_ADMIN', tenantId: 't1', assignmentGroups: [] })
    await next()
  },
  requireRoles: () => async (_c: any, next: any) => next(),
}))

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

const { callAi, callAiWithTools, createEgressMasker, maskChatMessages } = await import('../../server/services/ai')
const { createMasker } = await import('../../server/services/soc/masking')
const { triageTicket } = await import('../../server/services/triage')
const { generateAiSummary } = await import('../../server/services/oncall/handover')
const { toEnglish } = await import('../../server/lib/messages')
const { humanizeText, humanizePrompt } = await import('../../server/services/soc/telegram/humanizer')
const { AI_PROMPTS } = await import('../../server/services/ai-prompts')
// 调查 Agent 是企业版模块（server/ee/），社区版源码里没有，对应用例只在企业版跑
type EeInvestigation = typeof import('../../server/ee/soc/investigation/service') & typeof import('../../server/ee/soc/investigation/prompts')
const inv = (HAS_SERVER_EE
  ? { ...(await import('../../server/ee/soc/investigation/service')), ...(await import('../../server/ee/soc/investigation/prompts')) }
  : undefined) as EeInvestigation
const { Hono } = await import('hono')
const { ticketRoutes } = await import('../../server/routes/tickets')
const app = new Hono()
app.route('/api/tickets', ticketRoutes)

const config = {
  id: 'cfg', tenantId: 't1', provider: 'OPENAI',
  auth: { apiKey: 'sk-test' },
  modelParams: { model: 'gpt-4o', maxTokens: 500, temperature: 0, topP: 1 },
  endpoint: {},
}

function reply(content: string) {
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }], usage: { total_tokens: 3 } }), text: async () => content }
}

/** 所有发出去的请求体（原始字符串），断言卡号不在里面 */
function sentBodies(): string[] {
  return fetchMock.mock.calls.map((c) => String(c[1].body))
}
function sentMessages(i = 0): any[] {
  return JSON.parse(String(fetchMock.mock.calls[i][1].body)).messages
}
function expectNoCard() {
  expect(fetchMock).toHaveBeenCalled()
  for (const body of sentBodies()) {
    expect(body).not.toContain(CARD)
    expect(body).not.toContain(CARD_SPACED)
  }
}

function ticketWith(description: string) {
  return {
    id: 'tk1', tenantId: 't1', ticketNumber: 'TKT-1', title: `支付告警 ${CARD_SPACED}`,
    description, source: 'SIEM', priority: 'P2', status: 'OPEN', category: null,
    customFields: {}, relatedAlertIds: ['al1'], isDeleted: false, aiSummary: null,
    comments: [{ authorName: 'analyst', content: `复核卡号 ${CARD}`, createdAt: new Date() }],
    timeline: [{ description: `告警并入，card ${CARD}`, performedByName: 'system', createdAt: new Date() }],
    assignee: null,
  }
}

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockResolvedValue(reply('{"summary":"ok"}'))
  h.state.aiSoc = {}
  h.state.tenantFails = false
  h.state.ticket = ticketWith(SPLUNK_ALERT)
  h.state.alerts = []
  h.state.audits = []
  h.state.writes = []
})

// ============================ 统一出口 ============================

describe('统一出口：callAi / callAiWithTools 默认脱敏', () => {
  it('callAi：默认 pii，卡号换占位符；EC2 实例 ID、IP、主机名原样保留', async () => {
    await callAi(config, 'sys', SPLUNK_ALERT)
    expectNoCard()
    const user = sentMessages()[1].content
    expect(user).toContain('card_number=[CARD#1]')
    expect(user).toContain(EC2)
    expect(user).toContain('10.1.2.3')
    expect(user).toContain('pay-gw-01')
  })

  it('system prompt 同样脱敏（调用方把数据拼进 system 也不漏）', async () => {
    await callAi(config, `context: ${CARD}`, 'hi')
    expectNoCard()
    expect(sentMessages()[0].content).toBe('context: [CARD#1]')
  })

  it('callAiWithTools：user / tool 返回 / assistant 文本与工具参数全部脱敏', async () => {
    await callAiWithTools(
      config,
      [
        { role: 'system', content: 'sys' },
        { role: 'user', content: SPLUNK_ALERT },
        {
          role: 'assistant',
          content: `looking at ${CARD_SPACED}`,
          tool_calls: [{ id: 'c1', type: 'function', function: { name: 'siem_search', arguments: `{"q":"card=${CARD}"}` } }],
        },
        { role: 'tool', tool_call_id: 'c1', content: `{"rows":[{"pan":"${CARD}","instance":"${EC2}"}]}` },
      ],
      []
    )
    expectNoCard()
    expect(sentBodies()[0]).toContain(EC2)
  })

  it('租户设置 strict：用户名也遮；off：原样发（租户自己的选择）', async () => {
    h.state.aiSoc = { masking: { mode: 'strict' } }
    await callAi(config, 'sys', 'user=alice')
    expect(sentMessages()[1].content).toBe('user=[USER#1]')

    fetchMock.mockClear()
    h.state.aiSoc = { masking: { mode: 'off' } }
    await callAi(config, 'sys', SPLUNK_ALERT)
    expect(sentMessages()[1].content).toBe(SPLUNK_ALERT)
  })

  it('读设置失败：按 strict 脱敏，不因为 DB 抖动把卡号发出去', async () => {
    h.state.tenantFails = true
    await callAi(config, 'sys', `${SPLUNK_ALERT} user=alice`)
    expectNoCard()
    // strict 才遮的用户名也遮了，证明走的是 strict 而不是 pii
    expect(sentMessages()[1].content).toContain('user=[USER#1]')
  })

  it('显式 sendUnmaskedReason 才发原文', async () => {
    await callAi(config, 'sys', `ping ${CARD}`, { sendUnmaskedReason: 'test: 显式声明' })
    expect(sentMessages()[1].content).toBe(`ping ${CARD}`)
  })

  it('调用方传入自己的脱敏器：已遮过的内容出口再遮一遍不变，编号一致、可还原', async () => {
    const masker = createMasker('pii')
    const pre = masker.maskText(`a ${CARD} b 5500000000000004`)
    expect(pre).toBe('a [CARD#1] b [CARD#2]')
    // 第二次出现的原值（模型回填后又发回来的那种）落到同一编号；新值接着编号
    await callAi(config, 'sys', `${pre} again ${CARD} new 378282246310005`, { masker })
    expect(sentMessages()[1].content).toBe('a [CARD#1] b [CARD#2] again [CARD#1] new [CARD#3]')
    expect(masker.unmaskText('[CARD#3]')).toBe('378282246310005')
  })

  it('回复里的占位符原样返回（不替调用方还原）', async () => {
    fetchMock.mockResolvedValueOnce(reply('涉及卡号 [CARD#1]'))
    const r = await callAi(config, 'sys', `card ${CARD}`)
    expect(r.content).toBe('涉及卡号 [CARD#1]')
  })

  it('maskChatMessages：off 模式原样返回同一数组', () => {
    const msgs = [{ role: 'user' as const, content: CARD }]
    expect(maskChatMessages(msgs, createMasker('off'))).toBe(msgs)
  })

  it('静态提示词经过出口脱敏后不变（脱敏不改坏指令）', async () => {
    const masker = await createEgressMasker('t1')
    const prompts = (['zh', 'en'] as const).flatMap((lang) => [
      AI_PROMPTS.triage(lang),
      AI_PROMPTS.analysis(lang),
      AI_PROMPTS.closingReport(lang),
      humanizePrompt(lang),
      ...(HAS_SERVER_EE ? [inv.investigationSystemPrompt(lang, [])] : []),
    ])
    for (const p of prompts) expect(masker.maskText(p)).toBe(p)
  })
})

describe('EC2 实例 ID 不误判为卡号（回归）', () => {
  it('i-f6956928725537c45 及常见 AWS 资源 ID 原样出站', async () => {
    const ids = [EC2, 'vol-0f6956928725537c4', 'sg-6956928725537aa', 'arn:aws:ec2:us-east-1:123456789012:instance/i-f6956928725537c45']
    await callAi(config, 'sys', ids.join(' '))
    const user = sentMessages()[1].content
    for (const id of ids) expect(user).toContain(id)
    expect(user).not.toContain('[CARD#')
  })
})

// ============================ 各调用点 ============================

describe('调用点：AI 自动分诊（triage.ts）', () => {
  it('请求体不含卡号；AIAudit.prompt 存的也是脱敏后的那份', async () => {
    fetchMock.mockResolvedValue(reply('{"suggestedPriority":"P2","summary":"支付网关异常","confidence":0.8}'))
    await triageTicket('tk1', 't1')
    expectNoCard()
    expect(sentBodies()[0]).toContain(EC2)
    const audit = h.state.audits.find((a) => a.operationType === 'auto_triage')
    expect(audit.success).toBe(true)
    expect(audit.prompt).toContain('[CARD#1]')
    expect(audit.prompt).not.toContain(CARD)
    expect(audit.prompt).not.toContain(CARD_SPACED)
    // 审计与真实请求逐字一致
    expect(sentMessages()[1].content.startsWith(audit.prompt.slice(0, 200))).toBe(true)
  })

  it('失败审计同样不存原文', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401, text: async () => 'bad key', json: async () => ({}) })
    await triageTicket('tk1', 't1')
    const audit = h.state.audits.find((a) => a.operationType === 'auto_triage')
    expect(audit.success).toBe(false)
    expect(audit.prompt).not.toContain(CARD)
    expect(audit.prompt).not.toContain(CARD_SPACED)
  })
})

describe('调用点：POST /api/tickets/:id/ai-analyze', () => {
  it('描述 / 标题 / 评论里的卡号不出站，AIAudit 不存原文', async () => {
    fetchMock.mockResolvedValue(reply('分析：卡号 [CARD#1] 疑似测试卡'))
    const res = await app.request('/api/tickets/tk1/ai-analyze', { method: 'POST' })
    expect(res.status).toBe(200)
    expectNoCard()
    const audit = h.state.audits.find((a) => a.operationType === 'ticket_analysis')
    expect(audit.prompt).not.toContain(CARD)
    expect(audit.prompt).not.toContain(CARD_SPACED)
    expect(audit.prompt).toContain('[CARD#1]')
  })

  it('模型失败时的失败审计也不存原文', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400, text: async () => 'bad', json: async () => ({}) })
    const res = await app.request('/api/tickets/tk1/ai-analyze', { method: 'POST' })
    expect(res.status).toBe(500)
    const audit = h.state.audits.find((a) => a.operationType === 'ticket_analysis')
    expect(audit.success).toBe(false)
    expect(audit.prompt).not.toContain(CARD)
  })
})

describe('调用点：POST /api/tickets/:id/closing-report', () => {
  it('描述 / 时间线 / 评论里的卡号不出站，AIAudit 不存原文', async () => {
    fetchMock.mockResolvedValue(reply('## 收尾报告'))
    const res = await app.request('/api/tickets/tk1/closing-report', { method: 'POST' })
    expect(res.status).toBe(200)
    expectNoCard()
    const audit = h.state.audits.find((a) => a.operationType === 'closing_report')
    expect(audit.prompt).not.toContain(CARD)
    expect(audit.prompt).not.toContain(CARD_SPACED)
  })
})

describe('模型返回空正文（推理模型把输出上限全花在思考上）', () => {
  // 空串，以及只有思考、没写完的 <think>
  it.each(['', '<think>还在想'])('报错、不覆盖已有内容，失败审计带上花掉的 token：%j', async (content) => {
    fetchMock.mockResolvedValue(reply(content))
    for (const path of ['ai-analyze', 'closing-report']) {
      const res = await app.request(`/api/tickets/tk1/${path}`, { method: 'POST' })
      expect(res.status).toBe(502)
      expect(await res.text()).toContain('输出 Token 上限太小')
    }
    const err = await generateAiSummary('t1', 'hv1', { userId: 'u1', name: 'U', role: 'OPS_ADMIN' }).catch((e) => e)
    expect(err.name).toBe('AiEmptyAnswerError')
    expect(toEnglish(err.message)).toContain('output token limit')

    expect(h.state.writes).toEqual([])
    expect(h.state.audits.map((a) => [a.operationType, a.success, a.tokensUsed])).toEqual([
      ['ticket_analysis', false, 3],
      ['closing_report', false, 3],
      ['oncall_handover', false, 3],
    ])
    for (const a of h.state.audits) expect(a.prompt).not.toContain(CARD)
  })
})

describe('调用点：口语化改写（humanizer）', () => {
  it('卡号不出站；改写结果按同一脱敏器还原，不被出口二次脱敏打乱', async () => {
    const facts = `调查完成，卡号 ${CARD} 出现在 ${EC2} 的日志里。`
    // 模型只见过占位符，原样写回占位符
    fetchMock.mockResolvedValue(reply(`卡号 [CARD#1] 出现在 ${EC2} 的日志里，调查完成。`))
    const out = await humanizeText('t1', facts, { getActiveAiConfig: async () => config as any })
    expectNoCard()
    expect(out).toBe(`卡号 ${CARD} 出现在 ${EC2} 的日志里，调查完成。`)
    const audit = h.state.audits.find((a) => a.operationType === 'soc_humanize')
    expect(audit.prompt).not.toContain(CARD)
  })
})

describe.runIf(HAS_SERVER_EE)('调用点：调查 Agent（callAiWithTools）', () => {
  it('工单与告警原文里的卡号不出站', async () => {
    h.state.aiSoc = { mode: 'SHADOW' }
    h.state.alerts = [
      { id: 'al1', title: 'payment anomaly', description: SPLUNK_ALERT, rawPayload: { _raw: SPLUNK_ALERT, card: CARD }, alertTime: new Date() },
    ]
    fetchMock.mockResolvedValue(reply('{"verdict":"UNDETERMINED","confidence":0.3,"summary":"need more data","evidence":[],"proposedActions":[]}'))
    const id = await inv.investigateTicket('t1', 'tk1', { trigger: 'manual' })
    expect(id).toBe('inv1')
    expectNoCard()
    expect(sentBodies()[0]).toContain(EC2)
  })
})
