// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 许可证只读视图 —— 运维排错用。
 *
 * GET /api/admin/license  当前许可证状态 / 版本 / 到期 / 绑机指纹 / 已授权特征
 *
 * why 需要这个接口：门禁本身不需要它（真源是 hasFeature 与密封解封），但没有它，
 * 许可证进 GRACE / EXPIRED / REVOKED 时管理员在产品里看不到任何线索 —— 只能表现为
 * 「自动分派突然不干活了」，然后打电话。到期时间、上次校验时间、绑机指纹三样
 * 落在 License 读模型里一直没有出口，这里把它们接出来。
 *
 * 激活 / 解绑（POST / DELETE）是企业版，在 server/ee/routes/license.ts，挂在同一前缀。
 * 社区版构建没有许可证实现：licensing=false，指纹等排错字段为空，页面只显示版本与对比。
 *
 * 仅 OPS_ADMIN：指纹与 license_id 是提工单给我们时要报的东西，不是给全员看的。
 */
import { Hono } from 'hono'

import { getInstanceStatus } from '../services/instance-heartbeat'
import { auth, requireRoles } from '../middleware/auth'
import {
  getEdition,
  getLicenseDetails,
  getLicenseState,
  isLicensingAvailable,
} from '../services/license'
import type { AppEnv } from '../types'

export const licenseRoutes = new Hono<AppEnv>()

licenseRoutes.use('*', auth())
licenseRoutes.use('*', requireRoles('OPS_ADMIN'))

licenseRoutes.get('/', async (c) => {
  const state = getLicenseState()
  const details = await getLicenseDetails()

  // 剩余天数在服务端算：客户端算要在渲染期读当前时间（React 视为不纯），
  // 而且以服务端时钟为准与心跳/宽限期的判定同源。
  const expiry = state.expiryDate ? new Date(state.expiryDate) : null
  const daysLeft =
    expiry && !Number.isNaN(expiry.getTime())
      ? Math.ceil((expiry.getTime() - Date.now()) / 86_400_000)
      : null

  return c.json({
    success: true,
    data: {
      ...state,
      edition: getEdition(),
      daysLeft,
      fingerprint: details?.fingerprint ?? null,
      lastValidatedAt: details?.lastValidatedAt ?? null,
      tokenFromEnv: details?.tokenFromEnv ?? false,
      licensing: isLicensingAvailable(),
      instances: getInstanceStatus(),
    },
  })
})
