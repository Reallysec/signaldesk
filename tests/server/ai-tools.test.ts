// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * ai.ts 工具调用（callAiWithTools）与它和 callAi 共用的闸门。
 * 全部 mock 到 fetch 这一层：配额闸门、出站地址复核、用量统计必须两条入口都走。
 */

process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-chars-long-xxxx'

const assertAiQuota = vi.fn(async () => {})
vi.mock('../../server/ee-hooks', () => ({ eeHooks: { assertAiQuota } }))

const resolvedHostError = vi.fn(async () => null as string | null)
vi.mock('../../server/lib/outbound-url', () => ({
  outboundUrlError: () => null,
  resolvedHostError,
  outboundPost: (...a: Parameters<typeof fetch>) => fetch(...a),
}))

const aiConfigUpdate = vi.fn(async () => ({}))
vi.mock('../../server/lib/prisma', () => ({ prisma: { aIConfig: { update: aiConfigUpdate } } }))

const { callAi, callAiWithTools, AiApiError, AiToolsUnsupportedError, stripReasoning } = await import('../../server/services/ai')

const config = {
  id: 'cfg', tenantId: 't1', provider: 'OPENAI',
  auth: { apiKey: 'sk' },
  modelParams: { model: 'gpt-4o', maxTokens: 500, temperature: 0, topP: 1 },
  endpoint: {},
  rateLimit: { rpm: 10 },
}

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

function ok(body: unknown) {
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }
}

beforeEach(() => {
  fetchMock.mockReset()
  assertAiQuota.mockClear()
  resolvedHostError.mockClear()
  aiConfigUpdate.mockClear()
})

const tools = [{ name: 'asset_lookup', description: 'who is this host', parameters: { type: 'object', properties: { ip: { type: 'string' } } } }]

describe('callAiWithTools', () => {
  it('发 tools / tool_choice，解析 tool_calls，走同一套配额闸门与用量统计', async () => {
    fetchMock.mockResolvedValueOnce(
      ok({
        choices: [{
          finish_reason: 'tool_calls',
          message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'asset_lookup', arguments: '{"ip":"10.0.0.1"}' } }] },
        }],
        usage: { total_tokens: 42 },
      })
    )
    const r = await callAiWithTools(config, [{ role: 'user', content: 'hi' }], tools, { operation: 'soc_investigation' })

    expect(assertAiQuota).toHaveBeenCalledWith('t1', { rpm: 10 }, { operation: 'soc_investigation' })
    expect(resolvedHostError).toHaveBeenCalledWith('api.openai.com')
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.tools[0]).toEqual({ type: 'function', function: tools[0] })
    expect(body.tool_choice).toBe('auto')
    expect(body.model).toBe('gpt-4o')
    expect(body.max_tokens).toBe(500)
    expect(r.toolCalls).toEqual([{ id: 'c1', type: 'function', function: { name: 'asset_lookup', arguments: '{"ip":"10.0.0.1"}' } }])
    expect(r.finishReason).toBe('tool_calls')
    expect(r.content).toBe('')
    expect(r.tokensUsed).toBe(42)
    expect(aiConfigUpdate).toHaveBeenCalledTimes(1)
  })

  it('没有工具时不发 tools 字段（部分厂商对空数组 400）；缺 id 的调用补一个', async () => {
    fetchMock.mockResolvedValueOnce(ok({ choices: [{ message: { content: 'done', tool_calls: [{ function: { name: 'x', arguments: { a: 1 } } }] } }] }))
    const r = await callAiWithTools(config, [{ role: 'user', content: 'hi' }], [])
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.tools).toBeUndefined()
    expect(body.tool_choice).toBeUndefined()
    expect(r.toolCalls[0]).toEqual({ id: 'call_0', type: 'function', function: { name: 'x', arguments: '{"a":1}' } })
  })

  it('D7 模型响应里的 NUL（正文与工具参数）在出口剥掉', async () => {
    const NUL = String.fromCharCode(0)
    fetchMock.mockResolvedValueOnce(
      ok({ choices: [{ message: { content: `结${NUL}论`, tool_calls: [{ id: 'c1', function: { name: 'asset_lookup', arguments: `{"ip":"10.0.0.1${NUL}"}` } }] } }] })
    )
    const r = await callAiWithTools(config, [{ role: 'user', content: 'hi' }], tools)
    expect(r.content).toBe('结论')
    expect(r.toolCalls[0].function.arguments).toBe('{"ip":"10.0.0.1"}')
  })

  it('配额超限：不发请求', async () => {
    assertAiQuota.mockRejectedValueOnce(new Error('quota'))
    await expect(callAiWithTools(config, [{ role: 'user', content: 'x' }], tools)).rejects.toThrow('quota')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('解析结果落到内网：不发请求', async () => {
    resolvedHostError.mockResolvedValueOnce('出站地址解析到内网、环回或链路本地地址')
    await expect(callAiWithTools(config, [{ role: 'user', content: 'x' }], tools)).rejects.toThrow(/不允许/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('400 且提到 tools → AiToolsUnsupportedError；其他非 2xx 仍是 AiApiError', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 400, text: async () => 'model does not support tools' })
    await expect(callAiWithTools(config, [{ role: 'user', content: 'x' }], tools)).rejects.toBeInstanceOf(AiToolsUnsupportedError)
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, text: async () => 'busy' })
    await expect(callAiWithTools(config, [{ role: 'user', content: 'x' }], tools)).rejects.toBeInstanceOf(AiApiError)
  })

  it('Azure：部署路径 + api-key；过旧 api-version 不支持 tools，直接拒绝不发请求', async () => {
    const azure = { ...config, provider: 'AZURE_OPENAI', endpoint: { baseUrl: 'https://res.openai.azure.com' } }
    fetchMock.mockResolvedValueOnce(ok({ choices: [{ message: { content: 'ok' } }] }))
    await callAiWithTools(azure, [{ role: 'user', content: 'x' }], tools)
    expect(fetchMock.mock.calls[0][0]).toBe('https://res.openai.azure.com/openai/deployments/gpt-4o/chat/completions?api-version=2024-10-21')
    expect(fetchMock.mock.calls[0][1].headers['api-key']).toBe('sk')

    fetchMock.mockClear()
    const old = { ...azure, endpoint: { ...azure.endpoint, apiVersion: '2023-05-15' } }
    await expect(callAiWithTools(old, [{ role: 'user', content: 'x' }], tools)).rejects.toBeInstanceOf(AiToolsUnsupportedError)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('timeoutMs 只能收紧，不能放宽配置的超时', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout')
    fetchMock.mockResolvedValue(ok({ choices: [{ message: { content: 'ok' } }] }))
    await callAiWithTools(config, [{ role: 'user', content: 'x' }], tools, { timeoutMs: 10_000 })
    expect(spy).toHaveBeenLastCalledWith(10_000)
    await callAiWithTools(config, [{ role: 'user', content: 'x' }], tools, { timeoutMs: 999_999 })
    expect(spy).toHaveBeenLastCalledWith(120_000)
    spy.mockRestore()
  })
})

describe('callAi（重构后行为不变）', () => {
  it('同样的请求体：system + user，无 tools 字段', async () => {
    fetchMock.mockResolvedValueOnce(ok({ choices: [{ message: { content: 'answer' } }], usage: { total_tokens: 7 } }))
    const r = await callAi(config, 'sys', 'usr', { operation: 'auto_triage' })
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body).toEqual({
      model: 'gpt-4o',
      messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'usr' }],
      max_tokens: 500, temperature: 0, top_p: 1,
    })
    expect(r.content).toBe('answer')
    expect(r.tokensUsed).toBe(7)
    expect(assertAiQuota).toHaveBeenCalledWith('t1', { rpm: 10 }, { operation: 'auto_triage' })
  })
})

// MiniMax-M2 / DeepSeek-R1 一类推理模型把思考过程写进 content（实测 MiniMax-M2：<think>…</think> 在 JSON 前面）
describe('推理模型的思考过程', () => {
  it('stripReasoning：去掉 <think> 段，保留正文', () => {
    expect(stripReasoning('<think>\nlet me see {"x":1}\n</think>\n\n{"verdict":"TRUE_POSITIVE"}')).toBe('{"verdict":"TRUE_POSITIVE"}')
    expect(stripReasoning('<THINK>a</THINK>b<think>c</think>d')).toBe('bd')
    expect(stripReasoning('plain answer')).toBe('plain answer')
  })

  it('被 max_tokens 截断、只有开头标签：没有正文，返回空串而不是半截思考', () => {
    expect(stripReasoning('<think>\nstill thinking about 10.0.0.1 ...')).toBe('')
    expect(stripReasoning('answer first <think>tail')).toBe('answer first')
  })

  it('callAi 返回的 content 已剥掉思考过程', async () => {
    fetchMock.mockResolvedValueOnce(ok({ choices: [{ message: { content: '<think>reasoning 1.2.3.4</think>{"ok":true}' } }], usage: { total_tokens: 9 } }))
    expect((await callAi(config, 's', 'u')).content).toBe('{"ok":true}')
  })

  it('callAiWithTools 同样剥掉，tool_calls 不受影响', async () => {
    fetchMock.mockResolvedValueOnce(
      ok({
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              content: '<think>need asset info</think>',
              tool_calls: [{ id: 'c1', type: 'function', function: { name: 'asset_lookup', arguments: '{"ip":"10.0.0.1"}' } }],
            },
          },
        ],
      })
    )
    const r = await callAiWithTools(config, [{ role: 'user', content: 'x' }], tools)
    expect(r.content).toBe('')
    expect(r.toolCalls[0].function.name).toBe('asset_lookup')
  })
})
