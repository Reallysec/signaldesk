// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { prisma } from '../lib/prisma'
import { outboundPost, outboundUrlError, resolvedHostError } from '../lib/outbound-url'
import { decryptSecret } from '../lib/secret-box'
import { logger } from '../lib/logger'
import { stripNul } from '../lib/nul-bytes'
import { eeHooks } from '../ee-hooks'
import { createMasker, type Masker, type MaskingMode } from './soc/masking'
import { getAiSocSettings } from './soc/settings'

export interface AiConfig {
  id: string
  /** 配额按租户算，所以配置必须带上它 —— 闸门在 callAi 里，不能靠调用方自觉 */
  tenantId: string
  provider: string
  auth: { apiKey: string; organizationId?: string }
  modelParams: { model: string; maxTokens: number; temperature: number; topP: number }
  endpoint: { baseUrl?: string; apiVersion?: string; timeout?: number }
  /** AIConfig.rateLimit 原样带出，由配额闸门（ee）解析 */
  rateLimit?: unknown
  /** AIConfig.features 原样带出，输出护栏/置信度阈值都在里面 */
  features?: unknown
}

/** 厂商返回非 2xx。带状态码，让上游能区分「配置错」（4xx）和「瞬时故障」（429/5xx） */
export class AiApiError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message)
    this.name = 'AiApiError'
  }
}

/** 模型回了 200 但正文是空的：推理模型把输出上限全花在思考上。token 已经花掉，调用方写失败审计时要带上 */
export class AiEmptyAnswerError extends Error {
  constructor(
    public readonly tokensUsed: number,
    public readonly durationMs: number
  ) {
    super('模型没有返回内容，可能是输出 Token 上限太小（推理模型需要更大的上限）')
    this.name = 'AiEmptyAnswerError'
  }
}

/** 正文要直接落库或展示的调用用它把关，免得空内容盖掉已有的摘要、还记成成功 */
export function requireAnswer<T extends { content: string; tokensUsed: number; durationMs: number }>(result: T): T {
  if (!result.content.trim()) throw new AiEmptyAnswerError(result.tokensUsed, result.durationMs)
  return result
}

/**
 * 是否值得重试：厂商限流 / 服务端错误 / 网络与超时。
 * 401/403/400 这类是配置错，重试只会把同样的 401 再打两遍；配额超限由护栏自己处理。
 */
export function isTransientAiError(err: unknown): boolean {
  if (err instanceof AiApiError) return err.status === 429 || err.status >= 500
  if (!(err instanceof Error)) return false
  // outboundPost 与 fetch 同形：超时是 TimeoutError / AbortError，连不上是 TypeError('fetch failed')
  return err.name === 'TimeoutError' || err.name === 'AbortError' || err instanceof TypeError
}

/**
 * 按厂商拼请求地址与鉴权头。callAi 与 configs 的「测试连接」共用，别让两处各拼一份。
 *
 * Azure OpenAI 不是 OpenAI 兼容形态：路径里带部署名、鉴权走 api-key 头、必须带
 * api-version 查询参数，且资源端点是租户自己的域名，没有可内置的默认 baseUrl。
 */
export function resolveAiEndpoint(config: Pick<AiConfig, 'provider' | 'auth' | 'modelParams' | 'endpoint'>): {
  url: string
  headers: Record<string, string>
} {
  const azure = config.provider === 'AZURE_OPENAI'
  const baseUrl = (config.endpoint.baseUrl || (azure ? '' : PROVIDER_BASE_URLS[config.provider]) || '').replace(/\/+$/, '')
  if (!baseUrl) {
    throw new Error(azure ? 'Azure OpenAI 必须填写资源端点 baseUrl（https://<资源名>.openai.azure.com）' : `未配置 ${config.provider} 的 API 端点`)
  }
  // 出站地址在 configs 路由写入时已校验；这里再拦一次是为了校验上线前就存在的配置行
  const urlErr = outboundUrlError(baseUrl)
  if (urlErr) throw new Error(`AI 端点 ${baseUrl} 不允许：${urlErr}`)
  // apiKey 落库是 secret-box 密文（加密上线前写入的行仍是明文，decryptSecret 原样放行）。
  // 只在这一处解密：callAi 与「测试连接」都经过这里，别让明文 key 在别处流转
  const apiKey = decryptSecret(config.auth.apiKey)

  if (azure) {
    const apiVersion = config.endpoint.apiVersion || '2024-10-21'
    return {
      url: `${baseUrl}/openai/deployments/${encodeURIComponent(config.modelParams.model)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`,
      headers: { 'Content-Type': 'application/json', 'api-key': apiKey },
    }
  }
  return {
    url: `${baseUrl}/chat/completions`,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      ...(config.auth.organizationId ? { 'OpenAI-Organization': config.auth.organizationId } : {}),
    },
  }
}

const PROVIDER_BASE_URLS: Record<string, string> = {
  OPENAI: 'https://api.openai.com/v1',
  ANTHROPIC: 'https://api.anthropic.com/v1',
  DOUBAO: 'https://ark.cn-beijing.volces.com/api/v3',
  QWEN: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  ZHIPU: 'https://open.bigmodel.cn/api/paas/v4',
  DEEPSEEK: 'https://api.deepseek.com/v1',
  BAICHUAN: 'https://api.baichuan-ai.com/v1',
  MINIMAX: 'https://api.minimax.chat/v1',
  MOONSHOT: 'https://api.moonshot.cn/v1',
  SPARK: 'https://spark-api-open.xf-yun.com/v1',
  HUNYUAN: 'https://api.hunyuan.cloud.tencent.com/v1',
}

/**
 * 获取租户的默认（或唯一活跃的）AI 配置
 */
export async function getActiveAiConfig(tenantId: string): Promise<AiConfig | null> {
  // 优先找默认配置
  let config = await prisma.aIConfig.findFirst({
    where: { tenantId, isDeleted: false, status: 'ACTIVE', isDefault: true },
  })

  // 没有默认的就找第一个活跃的
  if (!config) {
    config = await prisma.aIConfig.findFirst({
      where: { tenantId, isDeleted: false, status: 'ACTIVE' },
      orderBy: { createdAt: 'asc' },
    })
  }

  if (!config) return null

  return {
    id: config.id,
    tenantId: config.tenantId,
    provider: config.provider,
    auth: config.auth as any,
    modelParams: config.modelParams as any,
    endpoint: config.endpoint as any,
    rateLimit: config.rateLimit,
    features: config.features,
  }
}

/** 厂商响应里我们读的那几个字段；全是可选 —— 兼容网关的形状参差不齐，取值处逐个判类型 */
interface ChatCompletionResponse {
  choices?: Array<{
    finish_reason?: unknown
    message?: { content?: unknown; tool_calls?: unknown }
  }>
  usage?: { total_tokens?: number }
}

// ========== 出站脱敏 ==========

/**
 * 出站脱敏选项。callAi / callAiWithTools 都收这一组，默认（什么都不传）就按租户设置脱敏。
 *
 * - masker：调用方自己持有的脱敏器。调查 / 改写要在一次任务里跨多轮共用占位符编号、
 *   再把模型写回的占位符换回原值，就把自己的那个传进来；出口用同一个实例再遮一遍，
 *   已有占位符受保护、已遮过的值命中同一编号，不会二次替换出错。
 *   要把发出去的那份写审计的调用方，也用 createEgressMasker 建一个传进来，审计与请求体逐字一致。
 * - sendUnmaskedReason：显式声明发原文。只给「内容里确定没有任何租户数据」的调用用，
 *   而且必须在调用处写注释说明为何安全。目前没有调用方使用。
 */
export interface AiEgressOptions {
  masker?: Masker
  sendUnmaskedReason?: string
}

/**
 * 租户的脱敏模式（Tenant.settings.aiSoc.masking.mode，默认 pii）。
 * 读设置本身失败时按 strict 处理：宁可多遮主机名 / 用户名，也不能因为一次 DB 抖动把卡号发出去。
 */
async function egressMaskingMode(tenantId: string): Promise<MaskingMode> {
  try {
    return (await getAiSocSettings(tenantId)).masking.mode
  } catch (err) {
    logger.warn({ tenantId, err: err instanceof Error ? err.message : String(err) }, '[AI] 读取脱敏设置失败，按 strict 脱敏')
    return 'strict'
  }
}

/** 按租户设置建一个脱敏器。调用方需要把「实际发出的内容」写审计时用它，并把同一个实例传给 callAi */
export async function createEgressMasker(tenantId: string): Promise<Masker> {
  return createMasker(await egressMaskingMode(tenantId))
}

/**
 * 遮掉 messages 里所有会发给模型的文本：各角色的 content，以及历史里 assistant 写过的工具参数。
 * 工具声明（名称 / 描述 / JSON Schema）是代码里的常量，不含租户数据，不处理。
 */
export function maskChatMessages(messages: AiChatMessage[], masker: Masker): AiChatMessage[] {
  if (!masker.enabled) return messages
  return messages.map((m): AiChatMessage => {
    if (m.role === 'assistant') {
      return {
        ...m,
        content: typeof m.content === 'string' ? masker.maskText(m.content) : m.content,
        ...(m.tool_calls
          ? {
              tool_calls: m.tool_calls.map((c) => ({
                ...c,
                function: { ...c.function, arguments: masker.maskText(c.function.arguments) },
              })),
            }
          : {}),
      }
    }
    return { ...m, content: masker.maskText(m.content) }
  })
}

/**
 * 打一次 `/chat/completions`，callAi 与 callAiWithTools 共用的唯一出口。
 *
 * why 抽成内部函数而不是两份 fetch：配额闸门、出站脱敏、出站地址校验、解析结果复核（防 DNS
 * rebinding）、超时、用量统计、AiApiError 这几道关卡任何一道漏在新入口上，都等于
 * 给调查 Agent 开了一个绕过的口子。两个入口只负责拼 body 和取结果。
 */
async function postChatCompletion(
  config: AiConfig,
  messages: AiChatMessage[],
  extra: Record<string, unknown>,
  opts: { operation?: string; timeoutMs?: number } & AiEgressOptions
): Promise<{ data: ChatCompletionResponse; tokensUsed: number; durationMs: number }> {
  /*
   * 配额闸门放在这里而不是各调用点：这里是打模型的唯一出口，
   * 挡在这一层，分诊 / 手动分析 / 调查 Agent / 以后新增的任何调用都自动被覆盖。
   * 超限抛 AiQuotaExceededError，绝不发出请求。
   */
  await eeHooks.assertAiQuota(config.tenantId, config.rateLimit, { operation: opts.operation })

  /*
   * 出站脱敏同理放在出口：以前只有调查 / 改写自己调了 masking，分诊、手动分析、收尾报告把
   * 工单原文（含 SIEM 告警里的完整卡号）直接发给了外部模型。挡在这里，任何新调用默认就是脱敏的，
   * 不用记得去调；要发原文必须显式传 sendUnmaskedReason。
   */
  const outbound = opts.sendUnmaskedReason
    ? messages
    : maskChatMessages(messages, opts.masker ?? (await createEgressMasker(config.tenantId)))

  const { url, headers } = resolveAiEndpoint(config)
  // 超时最少 120 秒，避免配置中存的旧值太短；调用方（调查 Agent）可按剩余预算再收紧
  const configured = Math.max(config.endpoint.timeout || 120000, 120000)
  const timeout = opts.timeoutMs && opts.timeoutMs > 0 ? Math.min(configured, opts.timeoutMs) : configured
  const start = Date.now()

  logger.info(
    { provider: config.provider, model: config.modelParams.model, url, timeout },
    '[AI] 调用大模型'
  )

  // 出站前再按解析结果拦一次：写入时校验挡不住之后改解析到内网的域名（DNS rebinding）
  const hostErr = await resolvedHostError(new URL(url).hostname)
  if (hostErr) throw new Error(`AI 端点 ${url} 不允许：${hostErr}`)

  const res = await outboundPost(url, {
    headers,
    body: JSON.stringify({
      model: config.modelParams.model,
      messages: outbound,
      ...extra,
      max_tokens: config.modelParams.maxTokens,
      temperature: config.modelParams.temperature,
      top_p: config.modelParams.topP,
    }),
    signal: AbortSignal.timeout(timeout),
  })

  const durationMs = Date.now() - start

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new AiApiError(res.status, `AI API 返回 ${res.status}: ${errText.slice(0, 300)}`)
  }

  // 模型输出可能带 NUL（个别网关 / 模型会吐控制字符），落库的摘要、调查报告存不了；在出口统一剥掉
  const data = stripNul((await res.json()) as ChatCompletionResponse)
  const tokensUsed = data.usage?.total_tokens || 0

  // 更新使用统计
  prisma.aIConfig.update({
    where: { id: config.id },
    data: {
      totalRequestsMade: { increment: 1 },
      totalTokensUsed: { increment: tokensUsed },
      lastUsedAt: new Date(),
    },
  }).catch(() => {})

  return { data, tokensUsed, durationMs }
}

/**
 * 调用 AI 大模型（OpenAI 兼容接口）。
 *
 * 发出的 system / user 都经过出站脱敏（见 AiEgressOptions）。返回的 content 原样保留模型写的
 * 占位符（如 [CARD#1]）：分诊摘要、分析、收尾报告会落库、展示、外发，留占位符比换回原值安全；
 * 确需换回的调用方（如改写）传自己的 masker，拿到结果后自己 unmaskText。
 */
export async function callAi(
  config: AiConfig,
  systemPrompt: string,
  userPrompt: string,
  opts: { operation?: string } & AiEgressOptions = {}
): Promise<{ content: string; tokensUsed: number; durationMs: number }> {
  const { data, tokensUsed, durationMs } = await postChatCompletion(
    config,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    {},
    { operation: opts.operation, masker: opts.masker, sendUnmaskedReason: opts.sendUnmaskedReason }
  )
  const raw = data.choices?.[0]?.message?.content
  const content = typeof raw === 'string' ? stripReasoning(raw) : ''
  return { content, tokensUsed, durationMs }
}

/**
 * 去掉推理模型写在正文里的思考过程（`<think>…</think>`）。
 *
 * why 收在这里：MiniMax-M2、DeepSeek-R1 一类模型把思考过程直接放进 content，
 * 不剥的话分诊 / 调查的 JSON 解析会失败，AI 分析与结案报告会把整段思考写进工单，
 * Telegram 通报也会带出去。所有调用都经过这两个出口，剥一次就全覆盖。
 * 只有开头没有收尾标签（输出被 max_tokens 截断）时，思考过程之后没有正文，返回空串。
 */
export function stripReasoning(text: string): string {
  const closed = text.replace(/<think>[\s\S]*?<\/think>/gi, '')
  const open = closed.search(/<think>/i)
  return (open >= 0 ? closed.slice(0, open) : closed).trim()
}

// ========== 工具调用（调查 Agent 用） ==========

/** OpenAI tools 格式里模型发回来的一次调用；arguments 是模型写的 JSON 字符串，未经校验 */
export interface AiToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export type AiChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: AiToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

/** 交给模型的工具声明（InvestigationTool 的子集；ai.ts 不依赖 soc 契约） */
export interface AiToolSpec {
  name: string
  description: string
  /** JSON Schema，type: 'object' */
  parameters: Record<string, unknown>
}

export interface AiToolsResult {
  content: string
  toolCalls: AiToolCall[]
  finishReason: string | null
  tokensUsed: number
  durationMs: number
}

/** 模型 / 网关不支持工具调用。调用方据此退回一次性研判，而不是当瞬时错误去重试 */
export class AiToolsUnsupportedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AiToolsUnsupportedError'
  }
}

/** Azure 从 2023-12-01-preview 起才在 chat/completions 上支持 tools；更老的 api-version 发过去只会 400 */
const AZURE_TOOLS_MIN_API_VERSION = '2023-12-01'

/**
 * 带工具的一轮对话（OpenAI 兼容 tools / tool_choice / tool_calls）。
 *
 * 只负责一轮请求：工具执行、预算、边界标记都是调查 Agent 的事，这里不碰。
 * 闸门与 callAi 完全同一套（postChatCompletion）。tools 为空时不发 tools 字段 ——
 * 部分厂商对空数组直接 400。Azure 的路径 / 鉴权差异已在 resolveAiEndpoint 里，
 * 这里只多一道 api-version 下限检查。
 */
export async function callAiWithTools(
  config: AiConfig,
  messages: AiChatMessage[],
  tools: AiToolSpec[],
  opts: { operation?: string; toolChoice?: 'auto' | 'none' | 'required'; timeoutMs?: number } & AiEgressOptions = {}
): Promise<AiToolsResult> {
  if (config.provider === 'AZURE_OPENAI' && tools.length) {
    // api-version 形如 YYYY-MM-DD[-preview]，取前 10 位按字典序比就是按日期比
    const apiVersion = config.endpoint.apiVersion || '2024-10-21'
    if (apiVersion.slice(0, 10) < AZURE_TOOLS_MIN_API_VERSION) {
      throw new AiToolsUnsupportedError(
        `Azure api-version ${apiVersion} 不支持工具调用，需要 ${AZURE_TOOLS_MIN_API_VERSION} 及以上`
      )
    }
  }

  const body: Record<string, unknown> = {}
  if (tools.length) {
    body.tools = tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }))
    body.tool_choice = opts.toolChoice ?? 'auto'
  }

  let result: Awaited<ReturnType<typeof postChatCompletion>>
  try {
    result = await postChatCompletion(config, messages, body, {
      operation: opts.operation,
      timeoutMs: opts.timeoutMs,
      masker: opts.masker,
      sendUnmaskedReason: opts.sendUnmaskedReason,
    })
  } catch (err) {
    // 400 / 404 / 422 且报错提到 tool / function：模型或网关不认 tools 字段，既不是配置错也不是瞬时故障
    if (
      tools.length &&
      err instanceof AiApiError &&
      [400, 404, 422].includes(err.status) &&
      /tool|function/i.test(err.message)
    ) {
      throw new AiToolsUnsupportedError(err.message)
    }
    throw err
  }

  const choice = result.data?.choices?.[0] ?? {}
  const msg = choice.message ?? {}
  const rawCalls: unknown[] = Array.isArray(msg.tool_calls) ? msg.tool_calls : []
  const toolCalls: AiToolCall[] = []
  rawCalls.forEach((item, i) => {
    const c = (item ?? {}) as { id?: unknown; function?: { name?: unknown; arguments?: unknown } }
    const name = c?.function?.name
    if (typeof name !== 'string' || !name) return
    const args = c.function?.arguments
    toolCalls.push({
      // 个别兼容网关不回 id；补一个本轮唯一的，tool 消息要靠它对上号
      id: typeof c.id === 'string' && c.id ? c.id : `call_${i}`,
      type: 'function',
      function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}) },
    })
  })

  return {
    content: typeof msg.content === 'string' ? stripReasoning(msg.content) : '',
    toolCalls,
    finishReason: typeof choice.finish_reason === 'string' ? choice.finish_reason : null,
    tokensUsed: result.tokensUsed,
    durationMs: result.durationMs,
  }
}
