// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * AI 值班助手的租户设置，存 Tenant.settings.aiSoc（JSON，不跑迁移，与 tenant-settings.ts 同一做法）。
 *
 * 默认值就是最保守的姿态：影子模式、B 级不开、白名单为空。任何字段读不出来都回落默认，
 * 脏值不能把租户意外推进 LIVE。
 */
import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { prisma } from '../../lib/prisma'
import { MASKING_MODES } from './masking'

export const SOC_MODES = ['OFF', 'SHADOW', 'LIVE'] as const
export type SocMode = (typeof SOC_MODES)[number]

/** 单次调查时长上限（秒）；调查队列的运行锁 TTL 与等锁上限也按它算 */
export const MAX_INVESTIGATION_DURATION_SEC = 900

export const aiSocSettingsSchema = z.object({
  /** OFF：不调查不处置；SHADOW：调查 + 记录「本来会做什么」；LIVE：按策略执行 */
  mode: z.enum(SOC_MODES),
  /** 总开关：true 时 B/C 级一律不执行（调查照常） */
  paused: z.boolean(),
  /** 是否在建单后自动发起调查 */
  autoInvestigate: z.boolean(),
  investigation: z.object({
    maxToolCalls: z.number().int().min(1).max(30),
    maxDurationSec: z.number().int().min(30).max(MAX_INVESTIGATION_DURATION_SEC),
  }),
  /** 永不处置的对象。白名单为空时 B 级不开放 */
  allowlist: z.object({
    ips: z.array(z.string().trim()).max(2000),
    /** CIDR，如 203.0.113.0/24 */
    cidrs: z.array(z.string().trim()).max(500),
    domains: z.array(z.string().trim().toLowerCase()).max(2000),
    /** 本来就该公开的 S3 桶 */
    publicBuckets: z.array(z.string().trim()).max(500),
  }),
  limits: z.object({
    /** 每小时最多自动执行的 B 级动作数（按租户） */
    maxAutoActionsPerHour: z.number().int().min(0).max(500),
    /** 同时生效（未回滚）的 B 级动作上限 */
    maxActiveAutoActions: z.number().int().min(0).max(2000),
    /** 连续失败多少次熔断 */
    breakerFailureThreshold: z.number().int().min(1).max(20),
    /**
     * 人工驳回后，AI 在同一工单上对同一动作 + 同一目标的冷却分钟数：期间不再提议，
     * 有新告警并入工单则提前解除。0 = 不冷却。只约束 AI，人工发起不受限
     */
    rejectCooldownMin: z.number().int().min(0).max(10080),
  }),
  approval: z.object({
    timeoutMin: z.number().int().min(5).max(1440),
    /** CRITICAL 资产需要的审批人数 */
    criticalApprovers: z.number().int().min(1).max(3),
  }),
  /**
   * 发给模型之前的脱敏（soc/masking.ts）。off：不遮；pii：卡号 / 证件 / 手机 /
   * 凭据等，IP 与主机名保留；strict：再遮用户名、主机名、整段邮箱
   */
  masking: z.object({
    mode: z.enum(MASKING_MODES),
  }),
})

export type AiSocSettings = z.infer<typeof aiSocSettingsSchema>

export const AI_SOC_DEFAULTS: AiSocSettings = {
  mode: 'SHADOW',
  paused: false,
  autoInvestigate: true,
  investigation: { maxToolCalls: 12, maxDurationSec: 300 },
  allowlist: { ips: [], cidrs: [], domains: [], publicBuckets: [] },
  limits: { maxAutoActionsPerHour: 10, maxActiveAutoActions: 50, breakerFailureThreshold: 3, rejectCooldownMin: 240 },
  approval: { timeoutMin: 30, criticalApprovers: 2 },
  masking: { mode: 'pii' },
}

/** 从 Tenant.settings 里读出带默认值的设置；整段校验失败就整段回落默认 */
export function aiSocSettingsFrom(settings: unknown): AiSocSettings {
  const raw = settings && typeof settings === 'object' ? (settings as Record<string, unknown>).aiSoc : undefined
  if (!raw || typeof raw !== 'object') return AI_SOC_DEFAULTS
  const merged = deepMerge(AI_SOC_DEFAULTS, raw as Record<string, unknown>)
  const parsed = aiSocSettingsSchema.safeParse(merged)
  return parsed.success ? parsed.data : AI_SOC_DEFAULTS
}

export async function getAiSocSettings(tenantId: string): Promise<AiSocSettings> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } })
  return aiSocSettingsFrom(tenant?.settings)
}

/**
 * 合并写入；返回合并后的完整设置。校验不过抛 ZodError，由路由转 400。
 *
 * 读改写的是整段 Tenant.settings JSON，所以先锁租户行：设置页上「模式 / 脱敏」与「自动处置」是两个保存按钮，
 * 再加 Telegram 的暂停、驳回加白名单，几路并发时不加锁后写的一方会带着旧快照把对方刚存的值盖掉
 */
export async function updateAiSocSettings(tenantId: string, patch: unknown): Promise<AiSocSettings> {
  return (await updateAiSocSettingsWithBefore(tenantId, patch)).after
}

/**
 * 同 updateAiSocSettings，另返回锁内读到的改前值。审计用它：锁外先读 before 的话，并发保存时
 * 别人的改动会算进这次请求的审计（看起来像这次关了脱敏 / 切了实时执行）
 */
export async function updateAiSocSettingsWithBefore(
  tenantId: string,
  patch: unknown
): Promise<{ before: AiSocSettings; after: AiSocSettings }> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "Tenant" WHERE "id" = ${tenantId} FOR UPDATE`
    const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } })
    const current = aiSocSettingsFrom(tenant?.settings)
    const next = aiSocSettingsSchema.parse(deepMerge(current, (patch ?? {}) as Record<string, unknown>))
    const json = (tenant?.settings && typeof tenant.settings === 'object' ? tenant.settings : {}) as Record<string, unknown>
    await tx.tenant.update({
      where: { id: tenantId },
      data: { settings: { ...json, aiSoc: next } as Prisma.InputJsonValue },
    })
    return { before: current, after: next }
  })
}

/**
 * 改 AI 值班设置的审计等级。切到实时执行（开始真改客户环境）、关掉脱敏（原始数据开始发给模型）都要显眼；
 * 核心 /soc/settings 与企业版 /soc/actions/settings 共用，哪条路改的都一样标
 */
export function aiSocAuditSeverity(
  before: Pick<AiSocSettings, 'mode' | 'masking'>,
  after: Pick<AiSocSettings, 'mode' | 'masking'>
): 'WARNING' | 'INFO' {
  const toLive = after.mode === 'LIVE' && before.mode !== 'LIVE'
  const maskingOff = after.masking.mode === 'off' && before.masking.mode !== 'off'
  return toLive || maskingOff ? 'WARNING' : 'INFO'
}

function deepMerge<T>(base: T, patch: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  for (const [k, v] of Object.entries(patch)) {
    const b = out[k]
    out[k] =
      v && typeof v === 'object' && !Array.isArray(v) && b && typeof b === 'object' && !Array.isArray(b)
        ? deepMerge(b, v as Record<string, unknown>)
        : v
  }
  return out as T
}
