// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 租户级通用设置（设置 → 通用）。
 *
 * 全部存 Tenant.settings JSON，不加列、不跑迁移：这些都是「没设就是现在的行为」的
 * 可选项，用 JSON 的好处是回滚只需回退代码。displayName、requireCloseApproval、enforce2FA、ticketVisibility
 * 例外，它们本来就是 Tenant 的列（服务层直接读列）。
 *
 * 每个字段的消费方：
 *  - displayName        门户与邮件页眉的产品名、顶栏租户名
 *  - portalUrl          邮件页脚「客户门户」链接；空则不放
 *  - allowedEmailDomains  自助注册与邮件建单的发件域名白名单；空 = 不限制
 *  - brandColor         门户页眉与邮件页眉底色。刻意不进坐席后台的 --primary
 *  - portalLanguage     邮件与门户默认语言；空 = 跟实例 DEFAULT_LOCALE
 *  - dateFormat         全站时间戳的年月日顺序；auto = 跟界面语言（现状）
 *  - requireCloseApproval  关单前必须有通过的审批（services/approval.ts）
 *  - enforce2FA         没绑 2FA 的人登录时必须先绑定（routes/auth.ts）
 *  - ticketVisibility   工单可见范围 TENANT / GROUP（services/access-scope.ts）
 */
import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import type { TicketVisibility } from './access-scope'

export const DATE_FORMATS = ['auto', 'ymd', 'dmy', 'mdy'] as const
export type DateFormat = (typeof DATE_FORMATS)[number]

/**
 * 工单可见范围的取值。只按类型引 access-scope：它拖着 portal 等一串依赖，而 notification / email
 * 都引本文件，值引用会让这些模块（和 mock 了 access-scope 的测试）全被牵连。satisfies 保证两边不走样
 */
const VISIBILITY = ['TENANT', 'GROUP'] as const satisfies readonly TicketVisibility[]

/** 与前端 add-domain-dialog 的 DOMAIN_PATTERN 同一条正则 */
export const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z]{2,})+$/

export const tenantSettingsSchema = z.object({
  displayName: z.string().trim().min(1).max(100).optional(),
  portalUrl: z
    .string()
    .trim()
    .max(300)
    .refine((v) => v === '' || /^https?:\/\/[^\s/$.?#][^\s]*$/i.test(v), {
      message: '门户地址必须是 http(s):// 开头的完整地址',
    })
    .optional(),
  allowedEmailDomains: z
    .array(z.string().trim().toLowerCase().regex(DOMAIN_RE, { message: '域名格式不正确' }))
    .max(50)
    .transform((list) => [...new Set(list)])
    .optional(),
  brandColor: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^(#[0-9a-f]{6}|)$/, { message: '品牌色必须是 #rrggbb' })
    .optional(),
  portalLanguage: z.enum(['', 'zh', 'en']).optional(),
  dateFormat: z.enum(DATE_FORMATS).optional(),
  requireCloseApproval: z.boolean().optional(),
  enforce2FA: z.boolean().optional(),
  ticketVisibility: z.enum(VISIBILITY).optional(),
})

export type TenantSettingsInput = z.infer<typeof tenantSettingsSchema>

export interface TenantSettings {
  displayName: string
  portalUrl: string
  allowedEmailDomains: string[]
  brandColor: string
  portalLanguage: '' | 'zh' | 'en'
  dateFormat: DateFormat
  requireCloseApproval: boolean
  enforce2FA: boolean
  ticketVisibility: TicketVisibility
}

/** 读设置要的 Tenant 列：JSON 加上几个直接落列的字段 */
const TENANT_SELECT = {
  name: true,
  displayName: true,
  settings: true,
  requireCloseApproval: true,
  enforce2FA: true,
  ticketVisibility: true,
} as const

const SETTINGS_KEYS = ['portalUrl', 'allowedEmailDomains', 'brandColor', 'portalLanguage', 'dateFormat'] as const

/** 从 Tenant 行拼出带默认值的设置；脏值（历史 JSON、手改库）一律回落默认 */
export function settingsFrom(tenant: {
  name: string
  displayName: string | null
  settings: unknown
  requireCloseApproval?: boolean
  enforce2FA?: boolean
  ticketVisibility?: string
}): TenantSettings {
  const raw = (tenant.settings && typeof tenant.settings === 'object' ? tenant.settings : {}) as Record<string, unknown>
  const domains = Array.isArray(raw.allowedEmailDomains)
    ? raw.allowedEmailDomains.filter((d): d is string => typeof d === 'string' && DOMAIN_RE.test(d))
    : []
  const dateFormat = DATE_FORMATS.includes(raw.dateFormat as DateFormat) ? (raw.dateFormat as DateFormat) : 'auto'
  const lang = raw.portalLanguage === 'zh' || raw.portalLanguage === 'en' ? raw.portalLanguage : ''
  return {
    displayName: tenant.displayName || tenant.name,
    portalUrl: typeof raw.portalUrl === 'string' ? raw.portalUrl : '',
    allowedEmailDomains: domains,
    brandColor: typeof raw.brandColor === 'string' && /^#[0-9a-f]{6}$/.test(raw.brandColor) ? raw.brandColor : '',
    portalLanguage: lang,
    dateFormat,
    requireCloseApproval: tenant.requireCloseApproval === true,
    enforce2FA: tenant.enforce2FA === true,
    // 非法值回落 TENANT，与 access-scope 的口径一致
    ticketVisibility: tenant.ticketVisibility === 'GROUP' ? 'GROUP' : 'TENANT',
  }
}

export async function getTenantSettings(tenantId: string): Promise<TenantSettings> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: TENANT_SELECT,
  })
  if (!tenant) return settingsFrom({ name: '', displayName: null, settings: {} })
  return settingsFrom(tenant)
}

/** 只改传了的键，其余 settings JSON 原样保留（别的模块也往这个 JSON 里写东西） */
export async function updateTenantSettings(tenantId: string, input: TenantSettingsInput) {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: TENANT_SELECT,
  })
  if (!tenant) return null
  const before = settingsFrom(tenant)
  const current = (tenant.settings && typeof tenant.settings === 'object' ? tenant.settings : {}) as Record<string, unknown>
  const nextJson: Record<string, unknown> = { ...current }
  for (const key of SETTINGS_KEYS) {
    if (input[key] !== undefined) nextJson[key] = input[key]
  }
  const updated = await prisma.tenant.update({
    where: { id: tenantId },
    data: {
      ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
      ...(input.requireCloseApproval !== undefined ? { requireCloseApproval: input.requireCloseApproval } : {}),
      ...(input.enforce2FA !== undefined ? { enforce2FA: input.enforce2FA } : {}),
      ...(input.ticketVisibility !== undefined ? { ticketVisibility: input.ticketVisibility } : {}),
      settings: nextJson as Prisma.InputJsonValue,
    },
    select: TENANT_SELECT,
  })
  return { before, after: settingsFrom(updated) }
}

/** 白名单为空 = 不限制；否则邮箱域名必须精确命中其中一项 */
export function emailDomainAllowed(email: string, allowed: string[]): boolean {
  if (allowed.length === 0) return true
  const domain = email.split('@')[1]?.trim().toLowerCase() ?? ''
  return allowed.includes(domain)
}
