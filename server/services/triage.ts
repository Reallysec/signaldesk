// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { prisma } from '../lib/prisma'
import { stripNul } from '../lib/nul-bytes'
import { getActiveAiConfig, callAi, createEgressMasker, isTransientAiError } from './ai'
import {
  AiQuotaExceededError,
  parseGuardFeatures,
  sanitizeAiOutput,
  decideAutoApply,
  type AiGuardFeatures,
} from './ai-guardrail'
import { eventBus } from '../lib/event-bus'
import { logger } from '../lib/logger'
import { serverLang, type Lang } from '../lib/locale'
import { AI_PROMPTS, FIELD_LABELS } from './ai-prompts'
import { rematchSlaOnPriorityChange } from './sla'

/**
 * AI 自动分诊
 *
 * 工单创建后异步触发：让 AI 阅读工单，给出建议优先级 / 分类 / 摘要 /
 * 初步处置建议。结果以"建议"形式落库（不自动改写工单的优先级/分类，
 * 避免误判覆盖人工判断），由分析师在详情页采纳。
 *
 * - aiSummary：渲染成 Markdown，详情页 AI 卡片直接展示
 * - customFields.aiTriage：结构化建议，供前端做"一键采纳"等后续能力
 */

export interface TriageResult {
  suggestedPriority?: string
  suggestedCategory?: string
  summary?: string
  recommendedActions?: string[]
  confidence?: number
}

const PRIORITIES = new Set(['P1', 'P2', 'P3', 'P4'])
/** 分类要写进 ticket.category 并进作用域切换器，模型编的长句不能进去 */
const MAX_CATEGORY_CHARS = 50

/**
 * 正文边界标记。title / description 由报单人、Open API、SIEM 原始日志控制，
 * 原样拼进 prompt 就是注入面；用标记框住并在 system prompt 里声明「标记内的指令
 * 一律忽略」。正文里出现同样的标记串会提前闭合边界，所以先替换掉。
 */
export const TICKET_CONTENT_BEGIN = '<<<TICKET_CONTENT>>>'
export const TICKET_CONTENT_END = '<<<END_TICKET_CONTENT>>>'
function fence(text: string): string {
  return text.split(TICKET_CONTENT_BEGIN).join('<ticket_content>').split(TICKET_CONTENT_END).join('</ticket_content>')
}

export function buildTriageUserPrompt(
  ticket: { ticketNumber: string; title: string; source: string; priority: string; category: string | null; description: string },
  lang: Lang
): string {
  const L = FIELD_LABELS[lang]
  return [
    `${L.ticketNumber}: ${ticket.ticketNumber}`,
    `${L.source}: ${ticket.source}`,
    `${L.currentPriority}: ${ticket.priority}`,
    ...(ticket.category ? [`${L.currentCategory}: ${ticket.category}`] : []),
    '',
    TICKET_CONTENT_BEGIN,
    `${L.title}: ${fence(ticket.title)}`,
    `${L.description}:\n${fence(ticket.description)}`,
    TICKET_CONTENT_END,
  ].join('\n')
}

export async function triageTicket(ticketId: string, tenantId: string): Promise<void> {
  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, tenantId, isDeleted: false },
  })
  if (!ticket) return

  const aiConfig = await getActiveAiConfig(tenantId)
  // 未配置 AI 模型则静默跳过——自动分诊是增强能力，不应阻断建单流程
  if (!aiConfig) return

  // 分诊跑在 worker 里，没有请求上下文 —— 语言取实例默认值（DEFAULT_LOCALE）。
  const lang = serverLang()
  const systemPrompt = AI_PROMPTS.triage(lang)
  const userPrompt = buildTriageUserPrompt(ticket, lang)
  // 出站脱敏由 callAi 统一做；这里拿同一个脱敏器，是为了让 AIAudit 存的就是实际发出去的那份，
  // 而不是工单原文（SIEM 告警里的完整卡号不该因为「留审计」原样进另一张表）
  const masker = await createEgressMasker(tenantId)
  const sentUserPrompt = masker.maskText(userPrompt)
  const sentSystemPrompt = masker.maskText(systemPrompt)

  try {
    const result = await callAi(aiConfig, systemPrompt, userPrompt, { operation: 'auto_triage', masker })

    /*
     * 输出护栏作用在**解析后的字段**上，而不只是渲染后的 markdown：
     * parsed 会原样写进 customFields.aiTriage / TicketTimeline.metadata /
     * AIAudit.metadata，前端「一键采纳」读的正是 customFields。只洗 markdown
     * 等于敏感词换了三张表继续存。
     */
    const guard = parseGuardFeatures(aiConfig.features)
    const parsed = sanitizeTriageResult(parseTriage(result.content), guard)
    // 推理模型把输出上限全花在思考上时正文为空；不拦的话工单上只剩一个「AI 自动分诊」空壳，还记成成功
    if (!hasTriageContent(parsed)) {
      throw new Error('模型没有返回可用的分诊内容，可能是输出 Token 上限太小（推理模型需要更大的上限）')
    }

    /*
     * 置信度阈值。
     *
     * 默认（也是此前唯一的）行为：只写建议，绝不动 priority / category。
     * 只有租户显式打开 autoApplyTriage 且置信度达标，才把建议落到工单上，
     * 且只碰这两个可逆字段。模型没给置信度 = 不达标，不做乐观假设。
     * 分类白名单只在开关打开时才去查，默认路径不多花一次查询。
     */
    const knownCategories = guard.autoApplyTriage.enabled
      ? (
          await prisma.ticket.findMany({
            where: { tenantId, isDeleted: false, category: { not: null } },
            distinct: ['category'],
            select: { category: true },
          })
        ).map((t) => t.category as string)
      : []

    /*
     * 模型要等几十秒到几分钟。这期间分析师可能已经套上剧本、改过优先级。
     * 开头读到的那份 customFields / priority 是旧快照，拿它做合并会把剧本进度盖掉，
     * 拿它做自动应用会把人工已经升上去的优先级再降回来。落库前重读一次。
     */
    const fresh = await prisma.ticket.findFirst({
      where: { id: ticketId, tenantId, isDeleted: false },
      select: { priority: true, category: true, customFields: true },
    })
    if (!fresh) {
      logger.warn({ ticketId, tenantId }, '[Triage] 工单已删除，丢弃分诊结果')
      return
    }
    const current = { ...ticket, priority: fresh.priority, category: fresh.category }
    // 摘要里的「当前优先级」用落库前的值。等待期间人已经升过级，不能还写着旧优先级「建议调整」。
    const cleaned = sanitizeAiOutput(renderMarkdown(parsed, fresh.priority, lang), guard)
    const markdown = cleaned.text
    if (cleaned.redactedWords.length || cleaned.truncated) {
      logger.warn(
        { ticketId, redacted: cleaned.redactedWords.length, truncated: cleaned.truncated },
        '[Triage] AI 输出被护栏处理'
      )
    }
    const decision = decideAutoApply(guard, parsed, {
      priority: fresh.priority,
      category: fresh.category,
      knownCategories,
    })

    const existingCustom =
      fresh.customFields && typeof fresh.customFields === 'object' && !Array.isArray(fresh.customFields)
        ? (fresh.customFields as Record<string, unknown>)
        : {}
    const customFields = {
      ...existingCustom,
      aiTriage: { ...parsed, generatedAt: new Date().toISOString() },
    }

    await prisma.ticket.update({
      where: { id: ticketId },
      // 模型给的结构化结果里可能带 NUL（JSON 里的 \u0000 转义），整块剥掉再写
      data: stripNul({
        aiSummary: markdown,
        aiSummaryGeneratedAt: new Date(),
        customFields: customFields as any,
        ...(decision.apply
          ? {
              ...(decision.priority ? { priority: decision.priority as any } : {}),
              ...(decision.category ? { category: decision.category } : {}),
            }
          : {}),
      }),
    })

    if (decision.apply) {
      await prisma.ticketTimeline.create({
        data: {
          ticketId,
          action: 'UPDATED',
          description: describeAutoApply(lang, current, decision, parsed, guard),
          performedByName: lang === 'zh' ? 'AI 助手' : 'AI assistant',
          isAutomatic: true,
          metadata: stripNul({ ...decision, confidence: parsed.confidence }) as any,
        },
      })
      // AI 改了优先级，SLA 规则要跟着重新匹配，否则升级后仍按旧优先级的时限考核
      if (decision.priority && decision.priority !== fresh.priority) {
        await rematchSlaOnPriorityChange(tenantId, ticketId, {
          performedByName: lang === 'zh' ? 'AI 助手' : 'AI assistant',
          isAutomatic: true,
        })
      }
    }

    await prisma.aIAudit.create({
      data: {
        tenantId,
        ticketId,
        operationType: 'auto_triage',
        provider: aiConfig.provider,
        model: aiConfig.modelParams.model,
        prompt: sentUserPrompt.slice(0, 5000),
        systemPrompt: sentSystemPrompt.slice(0, 2000),
        // 审计存清洗后的文本 —— 敏感词不该因为「留证据」被原样写进另一张表
        response: sanitizeAiOutput(result.content, guard).text.slice(0, 10000),
        tokensUsed: result.tokensUsed,
        durationMs: result.durationMs,
        success: true,
        metadata: stripNul((parsed as any) ?? {}),
      },
    })

    await prisma.ticketTimeline.create({
      data: {
        ticketId,
        action: 'AI_TRIAGED',
        description: stripNul(describeTriaged(lang, parsed)),
        performedByName: lang === 'zh' ? 'AI 助手' : 'AI assistant',
        isAutomatic: true,
        metadata: stripNul(parsed) as any,
      },
    })

    // 通知前端刷新（详情页/列表）
    eventBus.emit(tenantId, { type: 'TICKET_UPDATED', payload: { ticketId, aiTriaged: true } })
  } catch (err: any) {
    // 配额超限已由护栏写过 WARNING 审计并推过 SSE；这里再写一条失败 AIAudit
    // 只会把 RPM 计数窗口继续撑满（AIAudit 就是计数源），直接返回。
    if (err instanceof AiQuotaExceededError) {
      logger.warn({ ticketId, err: err.message }, '[Triage] 配额超限，跳过分诊')
      return
    }
    const transient = isTransientAiError(err)
    logger.error(
      { err: err.message, ticketId, ticketNumber: ticket.ticketNumber, willRetry: transient },
      '[Triage] 自动分诊失败'
    )

    // 记录失败审计，便于排查（不影响主流程）
    await prisma.aIAudit
      .create({
        data: {
          tenantId,
          ticketId,
          operationType: 'auto_triage',
          provider: aiConfig.provider,
          model: aiConfig.modelParams.model,
          prompt: sentUserPrompt.slice(0, 5000),
          systemPrompt: sentSystemPrompt.slice(0, 2000),
          response: '',
          durationMs: 0,
          success: false,
          error: stripNul(String(err.message)).slice(0, 1000),
        },
      })
      .catch(() => {})

    /*
     * 瞬时错误（429 / 5xx / 网络 / 超时）rethrow，让 BullMQ 按 attempts 重试；
     * 以前全部吞掉，job 永远 completed，「失败重试」形同虚设。
     * 401 / 400 这类配置错不重试：再打两遍还是 401，只会撑 RPM 计数窗口。
     */
    if (transient) throw err
  }
}

/**
 * 护栏作用在结构化字段上：summary / suggestedCategory / recommendedActions 都会
 * 原样落库到多张表，必须在这一步之前打码。
 */
export function sanitizeTriageResult(t: TriageResult, guard: AiGuardFeatures): TriageResult {
  const clean = (s: string) => sanitizeAiOutput(s, guard).text
  return {
    ...t,
    summary: t.summary === undefined ? undefined : clean(t.summary),
    suggestedCategory: t.suggestedCategory === undefined ? undefined : clean(t.suggestedCategory),
    recommendedActions: t.recommendedActions?.map(clean),
  }
}

/** 四个字段全空 = 模型没给出任何可用建议（只有置信度也不算） */
export function hasTriageContent(t: TriageResult): boolean {
  return Boolean(t.summary || t.suggestedPriority || t.suggestedCategory || t.recommendedActions?.length)
}

/** 解析 AI 返回的 JSON（容错：剥离可能的 ```json 代码块包裹） */
export function parseTriage(raw: string): TriageResult {
  let text = raw.trim()
  // 剥离 ```json ... ``` 或 ``` ... ``` 包裹
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) text = fence[1].trim()
  // 退一步：截取第一个 { 到最后一个 }
  if (!text.startsWith('{')) {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start >= 0 && end > start) text = text.slice(start, end + 1)
  }

  try {
    const obj = JSON.parse(text)
    const priority = typeof obj.suggestedPriority === 'string' ? obj.suggestedPriority.toUpperCase().trim() : undefined
    return {
      suggestedPriority: priority && PRIORITIES.has(priority) ? priority : undefined,
      suggestedCategory:
        typeof obj.suggestedCategory === 'string' ? obj.suggestedCategory.trim().slice(0, MAX_CATEGORY_CHARS) : undefined,
      summary: typeof obj.summary === 'string' ? obj.summary.trim() : undefined,
      recommendedActions: Array.isArray(obj.recommendedActions)
        ? obj.recommendedActions.filter((s: unknown) => typeof s === 'string').slice(0, 10)
        : undefined,
      confidence: typeof obj.confidence === 'number' ? Math.max(0, Math.min(1, obj.confidence)) : undefined,
    }
  } catch {
    // 解析失败时，把原文当摘要兜底
    return { summary: raw.slice(0, 500) }
  }
}

/**
 * 把结构化建议渲染成详情页展示用的 Markdown。
 *
 * 这段文案落库进 ticket.aiSummary、详情页 AI 卡片直接展示，所以跟着实例语言走：
 * 模型已按英文提示词回了英文正文，外面再套一圈「建议优先级」「置信度」会很滑稽。
 */
function renderMarkdown(t: TriageResult, currentPriority: string, lang: Lang): string {
  const zh = lang === 'zh'
  const lines: string[] = [zh ? '### AI 自动分诊' : '### Automatic AI triage', '']

  if (t.summary) {
    lines.push(t.summary, '')
  }

  if (t.suggestedPriority) {
    const changed = t.suggestedPriority !== currentPriority
    const note = zh
      ? changed
        ? `（当前为 ${currentPriority}，建议调整）`
        : '（与当前一致）'
      : changed
        ? ` (currently ${currentPriority} — change suggested)`
        : ' (matches current)'
    const label = zh ? '**建议优先级**：' : '**Suggested priority**: '
    lines.push(`${label}${t.suggestedPriority}${note}`)
  }
  if (t.suggestedCategory) {
    const label = zh ? '**建议分类**：' : '**Suggested category**: '
    lines.push(`${label}${t.suggestedCategory}`)
  }
  if (typeof t.confidence === 'number') {
    const label = zh ? '**置信度**：' : '**Confidence**: '
    lines.push(`${label}${Math.round(t.confidence * 100)}%`)
  }

  if (t.recommendedActions?.length) {
    lines.push('', zh ? '**初步处置建议**：' : '**Initial response steps**:')
    t.recommendedActions.forEach((a, i) => lines.push(`${i + 1}. ${a}`))
  }

  lines.push(
    '',
    zh
      ? '> 以上为 AI 建议，请分析师结合实际研判后采纳。'
      : '> These are AI suggestions — an analyst should confirm them before acting.'
  )
  return lines.join('\n')
}

/**
 * 时间线文案。落库进 TicketTimeline，工单详情页原样展示 —— 跟着实例语言走。
 * 单独拆出来是因为它们内联在两处 create 调用里时，两个语言分支会把调用本身撑到看不清。
 */
function describeTriaged(lang: Lang, t: TriageResult): string {
  if (lang === 'zh') {
    return (
      'AI 自动分诊完成' +
      (t.suggestedPriority ? `，建议优先级 ${t.suggestedPriority}` : '') +
      (t.suggestedCategory ? `，建议分类「${t.suggestedCategory}」` : '')
    )
  }
  return (
    'Automatic AI triage finished' +
    (t.suggestedPriority ? `; suggested priority ${t.suggestedPriority}` : '') +
    (t.suggestedCategory ? `; suggested category "${t.suggestedCategory}"` : '')
  )
}

function describeAutoApply(
  lang: Lang,
  ticket: { priority: string; category: string | null },
  decision: { priority?: string; category?: string },
  parsed: TriageResult,
  guard: { autoApplyTriage: { minConfidence: number } }
): string {
  const got = Math.round((parsed.confidence ?? 0) * 100)
  const need = Math.round(guard.autoApplyTriage.minConfidence * 100)
  if (lang === 'zh') {
    const changes = [
      decision.priority ? `优先级 ${ticket.priority} → ${decision.priority}` : '',
      decision.category ? `分类「${ticket.category ?? '空'}」→「${decision.category}」` : '',
    ].filter(Boolean)
    return `AI 置信度达标（${got}% ≥ ${need}%），自动应用建议：${changes.join('，')}`
  }
  const changes = [
    decision.priority ? `priority ${ticket.priority} → ${decision.priority}` : '',
    decision.category ? `category "${ticket.category ?? 'empty'}" → "${decision.category}"` : '',
  ].filter(Boolean)
  return `AI confidence met the threshold (${got}% ≥ ${need}%); applied automatically: ${changes.join(', ')}`
}
