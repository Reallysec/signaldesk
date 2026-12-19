// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * API Key 管理 —— 签发 / 列表 / 改作用域 / 吊销 / 删除。
 *
 * 门禁两层（API 密钥是社区版能力，不挂商业门禁）：
 *   auth()                      登录
 *   requireRoles(OPS_ADMIN)     能签 key 就等于能给外部系统开一条绕过会话的通道，
 *                               与改 SSO 同一危险级别，比 configs.ts 更严。
 */

import { Hono } from 'hono'
import { z } from 'zod'
import { HTTPException } from 'hono/http-exception'

import { prisma } from '../lib/prisma'
import { auth, requireRoles, type AuthUser } from '../middleware/auth'
import { writeAuditLog } from '../services/audit'
import { ALL_API_KEY_SCOPES, generateApiKey, isValidScope } from '../services/api-key'
import type { AppEnv } from '../types'

export const apiKeyRoutes = new Hono<AppEnv>()

apiKeyRoutes.use('*', auth())
apiKeyRoutes.use('*', requireRoles('OPS_ADMIN'))

// ========== Schemas ==========

const scopesSchema = z
  .array(z.string())
  .min(1, '至少选择一个作用域')
  .refine((arr) => arr.every(isValidScope), {
    message: `作用域只能是: ${['*', ...ALL_API_KEY_SCOPES].join(', ')}`,
  })

const createSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  permissions: scopesSchema,
  // ISO 字符串;不传 = 永不过期(界面会提示,但不强制 —— 有些机房集成确实要长期 key)
  expiresAt: z.string().datetime().optional(),
  allowedIps: z.array(z.string()).optional(),
})

const updateSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
  permissions: scopesSchema.optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  allowedIps: z.array(z.string()).optional(),
})

// ========== 工具 ==========

/** 出站永远不含 key 列（那是哈希，但没有任何理由让它离开服务端） */
const publicFields = {
  id: true,
  name: true,
  description: true,
  keyPrefix: true,
  status: true,
  permissions: true,
  expiresAt: true,
  allowedIps: true,
  requestCount: true,
  lastUsedAt: true,
  lastUsedIp: true,
  createdBy: true,
  createdAt: true,
} as const

async function loadOwn(tenantId: string, id: string) {
  const record = await prisma.apiKey.findFirst({
    where: { id, tenantId, isDeleted: false },
    select: publicFields,
  })
  if (!record) throw new HTTPException(404, { message: 'API Key 不存在' })
  return record
}

// ========== Routes ==========

/** GET /api/api-keys - 列表（只回 keyPrefix，明文不可再得） */
apiKeyRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const items = await prisma.apiKey.findMany({
    where: { tenantId, isDeleted: false },
    select: publicFields,
    orderBy: { createdAt: 'desc' },
  })
  return c.json({ success: true, data: items, scopes: ALL_API_KEY_SCOPES })
})

/**
 * POST /api/api-keys - 签发
 *
 * 明文**只在这一次响应里出现**：库里存的是 sha256，服务端自己也读不回来。
 * 用户丢了就只能吊销重发 —— 这正是想要的性质。
 */
apiKeyRoutes.post('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = createSchema.parse(await c.req.json())

  const generated = generateApiKey()
  const item = await prisma.apiKey.create({
    data: {
      tenantId,
      name: body.name,
      description: body.description,
      key: generated.hash,
      keyPrefix: generated.prefix,
      permissions: body.permissions,
      expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
      allowedIps: body.allowedIps ?? [],
      createdBy: user.userId,
    },
    select: publicFields,
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_CREATE', action: '签发 API Key',
    severity: 'WARNING',
    description: `作用域: ${body.permissions.join(', ')}`,
    resourceType: 'ApiKey', resourceId: item.id, resourceName: item.name,
  })

  return c.json({ success: true, data: { ...item, plaintext: generated.plaintext } }, 201)
})

/** PATCH /api/api-keys/:id - 改名 / 改作用域 / 改有效期 / 改 IP 白名单 */
apiKeyRoutes.patch('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = updateSchema.parse(await c.req.json())
  const existing = await loadOwn(tenantId, id)

  const item = await prisma.apiKey.update({
    where: { id },
    data: {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.permissions !== undefined ? { permissions: body.permissions } : {}),
      ...(body.allowedIps !== undefined ? { allowedIps: body.allowedIps } : {}),
      ...(body.expiresAt !== undefined
        ? {
            expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
            // 延长有效期时把 EXPIRED 拨回 ACTIVE(中间件到点会自动打 EXPIRED),
            // 但绝不复活 REVOKED —— 吊销是单向的。
            ...(existing.status === 'EXPIRED' ? { status: 'ACTIVE' as const } : {}),
          }
        : {}),
    },
    select: publicFields,
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_UPDATE', action: '更新 API Key',
    severity: 'WARNING',
    description: body.permissions
      ? `作用域: ${existing.permissions.join(', ')} → ${body.permissions.join(', ')}`
      : undefined,
    resourceType: 'ApiKey', resourceId: id, resourceName: item.name,
  })

  return c.json({ success: true, data: item })
})

/**
 * POST /api/api-keys/:id/revoke - 吊销
 *
 * 立即生效：中间件每次请求都按 status 判定，没有任何缓存层。
 */
apiKeyRoutes.post('/:id/revoke', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const existing = await loadOwn(tenantId, id)

  const item = await prisma.apiKey.update({
    where: { id },
    data: { status: 'REVOKED' },
    select: publicFields,
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_UPDATE', action: '吊销 API Key',
    severity: 'CRITICAL',
    resourceType: 'ApiKey', resourceId: id, resourceName: existing.name,
  })

  return c.json({ success: true, data: item })
})

/** DELETE /api/api-keys/:id - 软删除（同时吊销，删了不代表还能用） */
apiKeyRoutes.delete('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const existing = await loadOwn(tenantId, id)

  await prisma.apiKey.update({
    where: { id },
    data: { isDeleted: true, status: 'REVOKED' },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'CONFIG_DELETE', action: '删除 API Key',
    severity: 'CRITICAL',
    resourceType: 'ApiKey', resourceId: id, resourceName: existing.name,
  })

  return c.json({ success: true })
})
