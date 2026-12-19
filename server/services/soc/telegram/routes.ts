// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * /api/soc/telegram：当前登录用户自己的 Telegram 绑定。
 * 只操作 c.get('user') 自己的绑定，不收 userId 参数 —— 谁也不能替别人生成绑定码。
 */
import { Hono } from 'hono'
import { auth, type AuthUser } from '../../../middleware/auth'
import { writeAuditLog } from '../../audit'
import type { AppEnv } from '../../../types'
import { createBindCode, getIdentity, unbindIdentity } from './binding'
import { listTenantTelegramChannels } from './channels'

export const telegramRoutes = new Hono<AppEnv>()

telegramRoutes.use('*', auth())

/** GET /identity — 绑定状态；channelConfigured 让前端提示「管理员还没配 Telegram 渠道」 */
telegramRoutes.get('/identity', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const [ident, channels] = await Promise.all([getIdentity(tenantId, user.userId), listTenantTelegramChannels(tenantId)])
  return c.json({
    success: true,
    data: {
      bound: !!ident,
      externalName: ident?.externalName ?? null,
      boundAt: ident?.createdAt ?? null,
      channelConfigured: channels.length > 0,
    },
  })
})

/** POST /bind-code — 生成一次性绑定码（10 分钟），旧码同时作废 */
telegramRoutes.post('/bind-code', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const data = await createBindCode(tenantId, user.userId)
  return c.json({ success: true, data })
})

/** DELETE /identity — 解绑 */
telegramRoutes.delete('/identity', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const count = await unbindIdentity(tenantId, user.userId)
  if (count) {
    writeAuditLog({
      tenantId,
      userId: user.userId,
      userName: user.name,
      type: 'CONFIG_DELETE',
      action: '解绑 Telegram 账号',
      resourceType: 'ChatIdentity',
      resourceId: user.userId,
      resourceName: user.name,
    })
  }
  return c.json({ success: true, data: { removed: count } })
})
