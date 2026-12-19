// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 调查工具的公共骨架：参数校验、deadline 超时、结果收敛、可用性判定。
 *
 * why 统一走 defineTool：每个工具都必须满足同一组约束（严格参数、受 deadline 约束、
 * 返回有上限、出错不抛）。逐个手写迟早有一个漏掉，而漏掉的那一个就是调查卡死或
 * 把几 MB 日志塞进 prompt 的那一个。
 */
import { z } from 'zod'
import type { IntegrationKind } from '@prisma/client'
import { logger } from '../../../../lib/logger'
import type { InvestigationTool, ToolContext, ToolResult } from '../../contracts'
import { hasEnabledConnector } from '../store'

/** 交给模型的 data 序列化后的上限（字符）。Agent 还会再截，这里先收敛到要点 */
export const MAX_DATA_CHARS = 16_000

export class ToolInputError extends Error {}

interface ToolSpec<S extends z.ZodObject> {
  name: string
  description: string
  schema: S
  /** 依赖哪种连接器；isAvailable 据此判定 */
  kind: IntegrationKind
  /** 单次调用的超时上限；实际超时取它与 deadline 剩余时间的较小值 */
  maxMs: number
  run(ctx: ToolContext, args: z.infer<S>, signal: AbortSignal, budgetMs: number): Promise<{ data: unknown; summary: string }>
}

/** zod → OpenAI tools 用的 JSON Schema。去掉 $schema，模型侧不需要 */
export function toParameters(schema: z.ZodObject): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>
  delete json.$schema
  return json
}

export function defineTool<S extends z.ZodObject>(spec: ToolSpec<S>): InvestigationTool {
  return {
    name: spec.name,
    description: spec.description,
    parameters: toParameters(spec.schema),

    async isAvailable(tenantId: string) {
      try {
        return await hasEnabledConnector(tenantId, spec.kind)
      } catch (err) {
        logger.warn({ err: (err as Error).message, tool: spec.name }, '[SOC] 工具可用性判定失败')
        return false
      }
    },

    async execute(ctx: ToolContext, rawArgs: Record<string, unknown>): Promise<ToolResult> {
      const parsed = spec.schema.safeParse(rawArgs ?? {})
      if (!parsed.success) {
        const error = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
        return { ok: false, summary: `${spec.name}: invalid arguments`, error }
      }

      const budgetMs = Math.min(spec.maxMs, ctx.deadline.getTime() - Date.now())
      if (budgetMs <= 0) return { ok: false, summary: `${spec.name}: no time left`, error: 'Investigation deadline reached' }

      const controller = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      // why 再套一层 race：SDK 在换凭据、DNS 解析这类环节不一定理会 abortSignal，
      // 只靠 signal 的话个别调用会拖过 deadline
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new Error(`Timed out after ${budgetMs} ms`))
        }, budgetMs)
      })
      try {
        const out = await Promise.race([spec.run(ctx, parsed.data, controller.signal, budgetMs), timeout])
        return { ok: true, data: boundData(out.data), summary: out.summary }
      } catch (err) {
        const message = errorText(err)
        logger.info({ tool: spec.name, ticketId: ctx.ticketId, err: message }, '[SOC] 调查工具失败')
        return { ok: false, summary: `${spec.name}: failed`, error: message }
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

/** 错误文案只取 name + message，截短；不带 stack、请求参数或响应体 */
export function errorText(err: unknown): string {
  const e = err as { name?: string; message?: string }
  const name = e?.name && e.name !== 'Error' ? `${e.name}: ` : ''
  return `${name}${e?.message ?? String(err)}`.slice(0, 500)
}

// ================================================================
// 结果收敛
// ================================================================

interface CompactLimits {
  maxDepth: number
  maxArray: number
  maxString: number
  maxKeys: number
}

/**
 * 把任意值收敛成小而纯的 JSON：去 null / undefined / 空数组，截长字符串，
 * 截长数组，限制深度与键数，Date 转 ISO。返回值一定可 JSON 序列化。
 */
export function compact(value: unknown, limits: CompactLimits, depth = 0): unknown {
  if (value === null || value === undefined) return undefined
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString()
  if (typeof value === 'string') return value.length > limits.maxString ? `${value.slice(0, limits.maxString)}…` : value
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'boolean') return value
  if (typeof value === 'bigint') return value.toString()
  if (depth >= limits.maxDepth) return '[…]'
  if (Array.isArray(value)) {
    const items = value
      .slice(0, limits.maxArray)
      .map((v) => compact(v, limits, depth + 1))
      .filter((v) => v !== undefined)
    if (value.length > limits.maxArray) items.push(`…(+${value.length - limits.maxArray} more)`)
    return items.length ? items : undefined
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    let n = 0
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (n >= limits.maxKeys) break
      const c = compact(v, limits, depth + 1)
      if (c === undefined) continue
      out[k] = c
      n++
    }
    return Object.keys(out).length ? out : undefined
  }
  return undefined
}

const LEVELS: CompactLimits[] = [
  { maxDepth: 8, maxArray: 50, maxString: 1000, maxKeys: 60 },
  { maxDepth: 6, maxArray: 20, maxString: 400, maxKeys: 40 },
  { maxDepth: 5, maxArray: 10, maxString: 200, maxKeys: 30 },
  { maxDepth: 4, maxArray: 5, maxString: 100, maxKeys: 20 },
]

/** 逐级收紧直到放得下；实在放不下就给截断的预览，保证上限 */
export function boundData(data: unknown, maxChars = MAX_DATA_CHARS): unknown {
  let last = ''
  for (const limits of LEVELS) {
    const c = compact(data, limits) ?? null
    last = JSON.stringify(c)
    if (last.length <= maxChars) return c
  }
  return { truncated: true, preview: last.slice(0, maxChars - 100) }
}

// ================================================================
// 时间范围
// ================================================================

export const isoTime = z.iso.datetime({ offset: true })

/**
 * 解析 [start, end]：end 缺省 = 现在，start 缺省 = end - defaultHours。
 * 超过 maxHours 时把 start 收到 end - maxHours，并在结果里标出 clamped，
 * 让模型知道它看到的不是要求的全部区间。
 */
export function resolveRange(
  start: string | undefined,
  end: string | undefined,
  opts: { defaultHours: number; maxHours: number; maxAgeDays?: number }
): { start: Date; end: Date; clamped: boolean } {
  const now = Date.now()
  let endMs = end ? Date.parse(end) : now
  if (endMs > now) endMs = now
  let startMs = start ? Date.parse(start) : endMs - opts.defaultHours * 3600_000
  if (startMs >= endMs) throw new ToolInputError('startTime must be before endTime')
  let clamped = false
  if (endMs - startMs > opts.maxHours * 3600_000) {
    startMs = endMs - opts.maxHours * 3600_000
    clamped = true
  }
  if (opts.maxAgeDays) {
    const floor = now - opts.maxAgeDays * 86400_000
    if (endMs <= floor) throw new ToolInputError(`Time range is older than ${opts.maxAgeDays} days`)
    if (startMs < floor) {
      startMs = floor
      clamped = true
    }
  }
  return { start: new Date(startMs), end: new Date(endMs), clamped }
}

/** abortSignal 已触发就别再发下一个请求（轮询类工具用） */
export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new Error('Aborted: tool time budget exhausted')
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        reject(new Error('Aborted: tool time budget exhausted'))
      },
      { once: true }
    )
  })
}
