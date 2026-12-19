// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * /api/soc/settings：AI 值班里社区版也用得上的两项 —— 运行模式、发给模型前的脱敏。
 *
 * 运行模式管 Telegram 值班通报（OFF 时不推），脱敏管所有 AI 出站（分诊、分析、改写）。
 * 处置相关的设置（总开关、白名单、上限、审批、熔断）在企业版的 /api/soc/actions/settings。
 *
 * 读：SOC_MANAGER / OPS_ADMIN；改：只有 OPS_ADMIN，与企业版处置设置同一口径。
 */
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../../types'
import { auth, requireRoles } from '../../middleware/auth'
import { writeAuditLog } from '../audit'
import { MASKING_MODES } from './masking'
import { SOC_MODES, aiSocAuditSeverity, getAiSocSettings, updateAiSocSettingsWithBefore, type AiSocSettings } from './settings'

export const socSettingsRoutes = new Hono<AppEnv>()
socSettingsRoutes.use('*', auth())

// strict：这里只能改这两项，带了处置字段直接 400，不悄悄忽略
const patchSchema = z
  .object({
    mode: z.enum(SOC_MODES).optional(),
    masking: z.object({ mode: z.enum(MASKING_MODES) }).strict().optional(),
  })
  .strict()

function coreView(s: AiSocSettings) {
  return { mode: s.mode, masking: s.masking }
}

socSettingsRoutes.get('/', requireRoles('SOC_MANAGER', 'OPS_ADMIN'), async (c) => {
  return c.json({ success: true, data: coreView(await getAiSocSettings(c.get('tenantId'))) })
})

socSettingsRoutes.patch('/', requireRoles('OPS_ADMIN'), async (c) => {
  const tenantId = c.get('tenantId')
  const user = c.get('user')
  // 校验失败抛 ZodError，由 errorHandler 转 400
  const patch = patchSchema.parse(await c.req.json())
  // 改前值在同一把租户行锁里读，并发保存时审计只算这次请求的改动
  const result = await updateAiSocSettingsWithBefore(tenantId, patch)
  const before = coreView(result.before)
  const after = coreView(result.after)

  writeAuditLog({
    tenantId,
    userId: user.userId,
    userName: user.name,
    type: 'TENANT_SETTINGS_UPDATE',
    action: 'soc.settings.update',
    description: before.mode !== after.mode ? `AI 值班模式 ${before.mode} → ${after.mode}` : '更新 AI 值班设置',
    severity: aiSocAuditSeverity(before, after),
    resourceType: 'Tenant',
    resourceId: tenantId,
    before,
    after,
  })
  return c.json({ success: true, data: after })
})
