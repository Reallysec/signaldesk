// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 租户（核心）：列表与详情（只读）、当前租户的通用设置与 logo。
 * 新建 / 编辑 / 删除 / 切换租户是企业版多租户，在 server/ee/routes/tenants.ts，挂同一前缀。
 */
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { bodyLimit } from 'hono/body-limit'
import { prisma } from '../lib/prisma'
import { saveObject, readObject } from '../lib/storage'
import { sniffLogoMime, extForImageMime, isSafeLogoFilename, logoMimeFor } from '../lib/upload-guard'
import { auth, type AuthUser, requireRoles } from '../middleware/auth'
import { writeAuditLog } from '../services/audit'
import { getTenantSettings, tenantSettingsSchema, updateTenantSettings } from '../services/tenant-settings'
import type { AppEnv } from '../types'

export const tenantRoutes = new Hono<AppEnv>()

tenantRoutes.use('*', auth())

// ========== 租户列表 ==========

/**
 * GET /api/tenants — 获取当前用户可访问的租户列表
 *
 * OPS_ADMIN 可见所有租户，其余角色只可见自己所在的租户。
 * why 不再放 SOC_MANAGER：租户是平台级资源，客户租户里的 SOC_MANAGER 拿到
 * 其他租户的联系人 / 配置就是跨租户泄露。
 */
tenantRoutes.get('/', async (c) => {
  const user = c.get('user') as AuthUser

  const isAdmin = user.role === 'OPS_ADMIN'

  const tenants = await prisma.tenant.findMany({
    where: isAdmin
      ? { isDeleted: false }
      : { id: user.tenantId, isDeleted: false },
    select: {
      id: true,
      name: true,
      displayName: true,
      description: true,
      type: true,
      status: true,
      contactEmail: true,
      contactName: true,
      maxUsers: true,
      maxTicketsPerMonth: true,
      enableAiSummary: true,
      enableAutoAssignment: true,
      enableSlaTracking: true,
      enableSiemSync: true,
      enforce2FA: true,
      requireCloseApproval: true,
      ticketVisibility: true,
      createdAt: true,
      _count: { select: { users: true, tickets: true } },
    },
    orderBy: { createdAt: 'asc' },
  })

  return c.json({ success: true, data: tenants })
})

// ========== 租户详情 ==========

tenantRoutes.get('/:id', async (c) => {
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  // 非 OPS_ADMIN 只能读自己所在租户,防止越权读其他租户详情
  if (user.role !== 'OPS_ADMIN' && id !== user.tenantId) {
    throw new HTTPException(403, { message: '权限不足' })
  }

  const tenant = await prisma.tenant.findFirst({
    where: { id, isDeleted: false },
    include: {
      _count: { select: { users: true, tickets: true, alerts: true } },
    },
  })

  if (!tenant) throw new HTTPException(404, { message: '租户不存在' })

  return c.json({ success: true, data: tenant })
})

// ========== 当前租户通用设置（设置 → 通用） ==========

/** GET /api/tenants/current/settings：带默认值的整份设置 */
tenantRoutes.get('/current/settings', requireRoles('OPS_ADMIN'), async (c) => {
  const user = c.get('user') as AuthUser
  return c.json({ success: true, data: await getTenantSettings(user.tenantId) })
})

/**
 * PATCH /api/tenants/current/settings：只改传了的键。
 * 域名白名单会拒绝注册与邮件建单，所以每次保存都留审计（含改前改后）。
 */
tenantRoutes.patch('/current/settings', requireRoles('OPS_ADMIN'), async (c) => {
  const user = c.get('user') as AuthUser
  const parsed = tenantSettingsSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    throw new HTTPException(400, { message: parsed.error.issues[0]?.message || '设置格式不正确' })
  }
  const result = await updateTenantSettings(user.tenantId, parsed.data)
  if (!result) throw new HTTPException(404, { message: '租户不存在' })

  await writeAuditLog({
    tenantId: user.tenantId,
    userId: user.userId,
    userName: user.name,
    type: 'TENANT_SETTINGS_UPDATE',
    action: '更新租户通用设置',
    description: `更新字段: ${Object.keys(parsed.data).join(', ')}`,
    resourceType: 'Tenant',
    resourceId: user.tenantId,
    before: result.before,
    after: result.after,
  })
  return c.json({ success: true, data: result.after })
})

// ========== 当前租户 logo（左上角品牌位） ==========

const LOGO_MAX_BYTES = 1024 * 1024

/**
 * POST /api/tenants/current/logo：替换当前租户的左上角 logo。
 * 走对象存储 `logos/<tenantId>.<ext>`，Tenant.logo 存回取路径；不传即用内置 RST logo。
 * bodyLimit 在解析前掐断，理由同头像上传。
 */
tenantRoutes.post(
  '/current/logo',
  requireRoles('OPS_ADMIN'),
  bodyLimit({ maxSize: LOGO_MAX_BYTES + 4096 }),
  async (c) => {
    const user = c.get('user') as AuthUser
    const formData = await c.req.formData()
    const file = formData.get('file') as File | null
    if (!file) throw new HTTPException(400, { message: '未选择文件' })
    if (file.size > LOGO_MAX_BYTES) {
      throw new HTTPException(400, { message: 'Logo 不能超过 1MB' })
    }

    const buffer = Buffer.from(await file.arrayBuffer())
    const mime = sniffLogoMime(buffer)
    if (!mime) {
      throw new HTTPException(400, { message: 'Logo 必须是 SVG / PNG / JPEG / GIF / WebP 图片' })
    }

    const filename = `${user.tenantId}.${extForImageMime(mime)}`
    await saveObject(`logos/${filename}`, buffer, mime)
    const logo = `/api/tenants/logo/${filename}?t=${Date.now()}`

    await prisma.tenant.update({ where: { id: user.tenantId }, data: { logo } })
    await writeAuditLog({
      tenantId: user.tenantId,
      userId: user.userId,
      userName: user.name,
      type: 'TENANT_LOGO_UPDATE',
      action: '更新租户 logo',
      description: '更新租户 logo',
      resourceType: 'Tenant',
      resourceId: user.tenantId,
      after: { mime, size: file.size },
    })

    return c.json({ success: true, data: { logo } })
  }
)

/** DELETE /api/tenants/current/logo：恢复内置 logo */
tenantRoutes.delete('/current/logo', requireRoles('OPS_ADMIN'), async (c) => {
  const user = c.get('user') as AuthUser
  await prisma.tenant.update({ where: { id: user.tenantId }, data: { logo: null } })
  return c.json({ success: true, data: { logo: null } })
})

/**
 * GET /api/tenants/logo/:filename：只在对象存储 `logos/` 前缀下取键，文件名走白名单正则
 * 防穿越（同头像）。SVG 以 CSP sandbox 交付，内嵌脚本在 <img> 里本就不执行，
 * 直接打开 URL 也执行不了。
 */
tenantRoutes.get('/logo/:filename', async (c) => {
  const { filename } = c.req.param()
  if (!isSafeLogoFilename(filename)) throw new HTTPException(404, { message: 'Not found' })

  let data: Buffer
  try {
    data = await readObject(`logos/${filename}`)
  } catch {
    throw new HTTPException(404, { message: 'Not found' })
  }

  return new Response(new Uint8Array(data), {
    headers: {
      'Content-Type': logoMimeFor(filename),
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    },
  })
})
