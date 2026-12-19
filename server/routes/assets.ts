// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Hono } from 'hono'
import { z } from 'zod'
import { HTTPException } from 'hono/http-exception'
import { prisma } from '../lib/prisma'
import { ASSET_TYPES, ASSET_STATUSES, ASSET_CRITICALITIES } from '../domain/enums'
import { pageQuery, limitQuery, toSkipTake } from '../lib/pagination'
import { auth, type AuthUser, requireRoles } from '../middleware/auth'
import { OPEN_TICKET_STATUSES } from '../services/ticket-state-machine'
import { writeAuditLog } from '../services/audit'
import {
  assetIocs,
  countOpenTicketsByAsset,
  listAlertsForAsset,
  listTicketsForAsset,
  upsertAssetsFromSync,
  SYNC_MATCH_FIELDS,
} from '../services/asset'
import type { AppEnv } from '../types'

export const assetRoutes = new Hono<AppEnv>()

assetRoutes.use('*', auth())
// 资产台账是社区版能力（2026-09-28 起），不挂商业门禁。


// ========== Schemas ==========

// 与前端 app/features/assets/components/ledger-columns.tsx 列 id 对应（asset 列排 name，address 列排 hostname）
const SORTABLE_COLUMNS = ['name', 'type', 'criticality', 'hostname', 'owner', 'status', 'updatedAt'] as const

const listQuerySchema = z.object({
  page: pageQuery,
  limit: limitQuery(25),
  type: z.string().optional(),
  status: z.string().optional(),
  criticality: z.string().optional(),
  tag: z.string().optional(),
  search: z.string().optional(),
  // 白名单：sortBy 直接进 Prisma orderBy，自由串会打出 500；非法值回落默认（同 routes/tickets.ts）
  sortBy: z.enum(SORTABLE_COLUMNS).catch('updatedAt'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
})

/** 可写字段。id / tenantId / lastScanDate / createdBy* 一律不由客户端决定。 */
const assetFields = {
  name: z.string().trim().min(1).max(200),
  type: z.enum(ASSET_TYPES),
  status: z.enum(ASSET_STATUSES),
  criticality: z.enum(ASSET_CRITICALITIES),
  description: z.string().max(2000).nullable(),
  ipAddresses: z.array(z.string().trim().min(1).max(45)).max(64),
  hostname: z.string().trim().max(255).nullable(),
  macAddress: z.string().trim().max(64).nullable(),
  fqdn: z.string().trim().max(255).nullable(),
  location: z.string().max(200).nullable(),
  datacenter: z.string().max(200).nullable(),
  rack: z.string().max(100).nullable(),
  owner: z.string().max(120).nullable(),
  ownerEmail: z.string().max(200).nullable(),
  department: z.string().max(120).nullable(),
  operatingSystem: z.string().max(120).nullable(),
  osVersion: z.string().max(60).nullable(),
  vendor: z.string().max(120).nullable(),
  model: z.string().max(120).nullable(),
  serialNumber: z.string().trim().max(120).nullable(),
  cloudProvider: z.string().max(60).nullable(),
  cloudRegion: z.string().max(60).nullable(),
  cloudAccountId: z.string().max(120).nullable(),
  cloudResourceId: z.string().trim().max(255).nullable(),
  tags: z.array(z.string().trim().min(1).max(50)).max(30),
  customFields: z.record(z.string(), z.unknown()),
}

const createSchema = z.object({
  ...assetFields,
  status: assetFields.status.default('ACTIVE'),
  criticality: assetFields.criticality.default('MEDIUM'),
  description: assetFields.description.optional(),
  ipAddresses: assetFields.ipAddresses.default([]),
  hostname: assetFields.hostname.optional(),
  macAddress: assetFields.macAddress.optional(),
  fqdn: assetFields.fqdn.optional(),
  location: assetFields.location.optional(),
  datacenter: assetFields.datacenter.optional(),
  rack: assetFields.rack.optional(),
  owner: assetFields.owner.optional(),
  ownerEmail: assetFields.ownerEmail.optional(),
  department: assetFields.department.optional(),
  operatingSystem: assetFields.operatingSystem.optional(),
  osVersion: assetFields.osVersion.optional(),
  vendor: assetFields.vendor.optional(),
  model: assetFields.model.optional(),
  serialNumber: assetFields.serialNumber.optional(),
  cloudProvider: assetFields.cloudProvider.optional(),
  cloudRegion: assetFields.cloudRegion.optional(),
  cloudAccountId: assetFields.cloudAccountId.optional(),
  cloudResourceId: assetFields.cloudResourceId.optional(),
  tags: assetFields.tags.default([]),
  customFields: assetFields.customFields.default({}),
})

const updateSchema = z.object(assetFields).partial()

const syncSchema = z.object({
  matchBy: z.enum(SYNC_MATCH_FIELDS).default('hostname'),
  // 单批上限 500：同步是「查—分—写」逐条落库，批次再大就该分页推
  assets: z.array(createSchema.partial().extend({ name: assetFields.name.optional() })).min(1).max(500),
})

// ========== 列表 / 详情 ==========

/**
 * 整本台账的汇总（不受筛选影响）：页头 KPI 行与健康条要数全量，列表改成服务端
 * 分页后当前页算不出来，随列表一并返回，省一次请求与一份 loader 预取。
 */
async function ledgerSummary(tenantId: string) {
  const [byStatus, byCriticality, scan, wip] = await Promise.all([
    prisma.asset.groupBy({ by: ['status'], where: { tenantId }, _count: { _all: true } }),
    prisma.asset.groupBy({ by: ['criticality'], where: { tenantId }, _count: { _all: true } }),
    prisma.asset.aggregate({
      where: { tenantId, lastScanDate: { not: null } },
      _count: { _all: true },
      _max: { lastScanDate: true },
    }),
    // 同 countOpenTicketsByAsset 的口径，但不按资产 id 过滤：一张工单挂两台资产计两次
    prisma.$queryRaw<Array<{ withTickets: number; openTickets: number }>>`
      SELECT COUNT(DISTINCT a)::int AS "withTickets", COUNT(*)::int AS "openTickets"
      FROM "Ticket" t
      CROSS JOIN unnest(t."assetIds") AS a
      JOIN "Asset" x ON x."id" = a AND x."tenantId" = ${tenantId}
      WHERE t."tenantId" = ${tenantId}
        AND t."isDeleted" = false
        AND t."status" = ANY(${OPEN_TICKET_STATUSES as unknown as string[]}::"TicketStatus"[])
    `,
  ])
  const statusCounts = Object.fromEntries(byStatus.map((r) => [r.status, r._count._all]))
  const criticalityCounts = Object.fromEntries(byCriticality.map((r) => [r.criticality, r._count._all]))
  return {
    total: byStatus.reduce((sum, r) => sum + r._count._all, 0),
    byStatus: statusCounts,
    byCriticality: criticalityCounts,
    withTickets: wip[0]?.withTickets ?? 0,
    openTickets: wip[0]?.openTickets ?? 0,
    syncedCount: scan._count._all,
    lastSync: scan._max.lastScanDate,
  }
}

/**
 * GET /api/assets - 资产台账（服务端分页 + 搜索 + 筛选，另带整本台账的 summary）
 *
 * 在办工单数由 countOpenTicketsByAsset() 一条 unnest 查询实算（原先那个
 * openTicketCount 列已在迁移里删掉，它从来没被任何代码写过，恒 0）。
 */
assetRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string
  const query = listQuerySchema.parse(c.req.query())

  const where: Record<string, unknown> = { tenantId }
  if (query.type) where.type = { in: query.type.split(',') }
  if (query.status) where.status = { in: query.status.split(',') }
  if (query.criticality) where.criticality = { in: query.criticality.split(',') }
  if (query.tag) where.tags = { has: query.tag }
  if (query.search) {
    where.OR = [
      { name: { contains: query.search, mode: 'insensitive' } },
      { hostname: { contains: query.search, mode: 'insensitive' } },
      { fqdn: { contains: query.search, mode: 'insensitive' } },
      { ipAddresses: { has: query.search } },
      { serialNumber: { contains: query.search, mode: 'insensitive' } },
    ]
  }

  const { skip, take } = toSkipTake(query.page, query.limit)
  const [items, total, summary] = await Promise.all([
    prisma.asset.findMany({
      where,
      select: {
        id: true, name: true, type: true, status: true, criticality: true,
        ipAddresses: true, hostname: true, fqdn: true, owner: true, department: true,
        operatingSystem: true, cloudProvider: true, tags: true,
        lastScanDate: true, updatedAt: true,
      },
      // 默认按更新时间；criticality 是 Postgres 原生枚举，排序走声明序（CRITICAL 在前），不是字母序
      orderBy: { [query.sortBy]: query.sortOrder },
      skip,
      take,
    }),
    prisma.asset.count({ where }),
    ledgerSummary(tenantId),
  ])

  const wipByAsset = await countOpenTicketsByAsset(tenantId, items.map((a) => a.id))

  return c.json({
    success: true,
    data: {
      items: items.map((a) => ({ ...a, openTicketCount: wipByAsset.get(a.id) ?? 0 })),
      total,
      page: query.page,
      limit: query.limit,
      totalPages: Math.ceil(total / query.limit),
      summary,
    },
  })
})

/** GET /api/assets/:id - 资产详情 */
assetRoutes.get('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string
  const asset = await prisma.asset.findFirst({
    where: { id: c.req.param('id'), tenantId },
  })
  if (!asset) throw new HTTPException(404, { message: '资产不存在' })

  const wip = await countOpenTicketsByAsset(tenantId, [asset.id])
  return c.json({
    success: true,
    data: { ...asset, openTicketCount: wip.get(asset.id) ?? 0 },
  })
})

/** GET /api/assets/:id/tickets - 按资产查历史工单 */
assetRoutes.get('/:id/tickets', async (c) => {
  const tenantId = c.get('tenantId') as string
  const query = z.object({ page: pageQuery, limit: limitQuery(20, 100) }).parse(c.req.query())

  const asset = await prisma.asset.findFirst({
    where: { id: c.req.param('id'), tenantId },
    select: { id: true },
  })
  if (!asset) throw new HTTPException(404, { message: '资产不存在' })

  const { skip, take } = toSkipTake(query.page, query.limit)
  const { items, total } = await listTicketsForAsset(tenantId, asset.id, { skip, take })
  return c.json({
    success: true,
    data: { items, total, page: query.page, limit: query.limit },
  })
})

/**
 * GET /api/assets/:id/alerts - 按资产查关联告警
 *
 * 没有任何关联列：拿资产的 IP / 主机名实时撞告警的 IOC（见 services/asset.ts 的
 * 顶注）。资产改了 IP，这里下一次查询立刻就是新的答案，不需要谁去维护。
 */
assetRoutes.get('/:id/alerts', async (c) => {
  const tenantId = c.get('tenantId') as string
  const query = z.object({ page: pageQuery, limit: limitQuery(20, 100) }).parse(c.req.query())

  const asset = await prisma.asset.findFirst({
    where: { id: c.req.param('id'), tenantId },
    select: { id: true, ipAddresses: true, hostname: true, fqdn: true },
  })
  if (!asset) throw new HTTPException(404, { message: '资产不存在' })

  const { skip, take } = toSkipTake(query.page, query.limit)
  const { items, total } = await listAlertsForAsset(tenantId, assetIocs(asset), { skip, take })
  return c.json({
    success: true,
    data: { items, total, page: query.page, limit: query.limit },
  })
})

// ========== 写操作（SOC_MANAGER | OPS_ADMIN）==========

assetRoutes.post('/', requireRoles('SOC_MANAGER', 'OPS_ADMIN'), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = createSchema.parse(await c.req.json())

  const asset = await prisma.asset.create({
    data: {
      ...body,
      tenantId,
      customFields: body.customFields as never,
      createdById: user.userId,
      createdByName: user.name,
    },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'ASSET_CREATE', action: '创建资产',
    resourceType: 'Asset', resourceId: asset.id, resourceName: asset.name,
    severity: 'INFO',
  })

  return c.json({ success: true, data: asset }, 201)
})

assetRoutes.patch('/:id', requireRoles('SOC_MANAGER', 'OPS_ADMIN'), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')
  const body = updateSchema.parse(await c.req.json())

  const existing = await prisma.asset.findFirst({ where: { id, tenantId }, select: { id: true } })
  if (!existing) throw new HTTPException(404, { message: '资产不存在' })

  const asset = await prisma.asset.update({
    where: { id },
    data: { ...body, customFields: body.customFields as never },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'ASSET_UPDATE', action: '更新资产',
    resourceType: 'Asset', resourceId: id, resourceName: asset.name,
    severity: 'INFO',
  })

  return c.json({ success: true, data: asset })
})

/**
 * DELETE /api/assets/:id
 *
 * 硬删：Asset 没有 isDeleted 列，而它被 Ticket.assetIds 以裸 id 引用（没有外键）。
 * 所以删之前必须把引用摘干净，否则工单详情里会留下一个查不到的资产 id，
 * 「按资产查工单」也会数出一个不存在的资产。
 */
assetRoutes.delete('/:id', requireRoles('SOC_MANAGER', 'OPS_ADMIN'), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const id = c.req.param('id')

  const existing = await prisma.asset.findFirst({ where: { id, tenantId }, select: { id: true, name: true } })
  if (!existing) throw new HTTPException(404, { message: '资产不存在' })

  // 数组列没法靠 Prisma 的关系级联，用一条 SQL 把引用摘掉。
  // 同事务：摘引用成功而删资产失败的话，工单会白白丢掉一条正确的关联。
  await prisma.$transaction([
    prisma.$executeRaw`
      UPDATE "Ticket"
      SET "assetIds" = array_remove("assetIds", ${id})
      WHERE "tenantId" = ${tenantId} AND ${id} = ANY("assetIds")
    `,
    prisma.asset.delete({ where: { id } }),
  ])

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'ASSET_DELETE', action: '删除资产',
    resourceType: 'Asset', resourceId: id, resourceName: existing.name,
    description: '删除资产，并从相关工单的 assetIds 里摘除引用',
    severity: 'WARNING',
  })

  return c.json({ success: true })
})

/**
 * POST /api/assets/sync - CMDB / SIEM 批量同步入口
 *
 * why 是「推」不是「拉」：见 services/asset.ts 的 upsertAssetsFromSync 注释 ——
 * 没有真实目标系统可对接时，写一个凭想象拼的连接器只能是假功能。
 */
assetRoutes.post('/sync', requireRoles('SOC_MANAGER', 'OPS_ADMIN'), async (c) => {
  const tenantId = c.get('tenantId') as string
  const user = c.get('user') as AuthUser
  const body = syncSchema.parse(await c.req.json())

  const result = await upsertAssetsFromSync(
    tenantId,
    body.assets as Array<Record<string, unknown>>,
    body.matchBy,
    { id: user.userId, name: user.name }
  )

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'ASSET_SYNC', action: '资产同步',
    resourceType: 'Asset',
    description: `按 ${body.matchBy} 同步：新建 ${result.created}、更新 ${result.updated}、跳过 ${result.skipped.length}`,
    severity: 'INFO',
  })

  return c.json({ success: true, data: result })
})
