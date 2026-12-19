// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * /api/soc/connectors —— AWS / Splunk 连接器的增删改查与测试连接。
 *
 * 权限：读 SOC_MANAGER | OPS_ADMIN；写（含测试，测试会带着凭据出站）只给 OPS_ADMIN。
 * why 写只给 OPS_ADMIN：连接器决定 SignalDesk 能以什么身份进客户的 AWS / Splunk，
 * 改错一个角色 ARN 就是去别人的账号取数，这是平台级配置而不是租户日常运营。
 *
 * Splunk token 进 secret 列（secret-box 密文），任何响应都只给 hasSecret，不回显、不掩码。
 */
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import type { ActionStatus, IntegrationConnector, Prisma } from '@prisma/client'
import type { AppEnv } from '../../../types'
import { prisma } from '../../../lib/prisma'
import { stripNul } from '../../../lib/nul-bytes'
import { encryptSecret } from '../../../lib/secret-box'
import { auth, requireRoles, type AuthUser } from '../../../middleware/auth'
import { writeAuditLog } from '../../audit'
import { auditRequestContext, writeViewAuditLog } from '../../audit-view'
import { awsConfigSchema, splunkConfigSchema } from './schemas'
import { resolveRow, toPublic } from './store'
import { AwsConnectorError, invalidateAwsCredentials, testAwsConnector } from './aws'
import { SplunkConnectorError, assertSplunkBaseUrl, testSplunkConnector } from './splunk'
import { errorText } from './tools/common'

const TEST_TIMEOUT_MS = 15_000

const nameSchema = z.string().trim().min(1).max(100)
const tokenSchema = z.string().trim().min(1).max(4096)

const createSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('AWS'), name: nameSchema, enabled: z.boolean().default(true), config: awsConfigSchema }),
  z.strictObject({
    kind: z.literal('SPLUNK'),
    name: nameSchema,
    enabled: z.boolean().default(true),
    config: splunkConfigSchema,
    token: tokenSchema,
  }),
])

/** PATCH 的 config 是整段替换（按该连接器的 kind 校验），不做字段级合并 */
const updateSchema = z.strictObject({
  name: nameSchema.optional(),
  enabled: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  token: tokenSchema.optional(),
})

export const connectorRoutes = new Hono<AppEnv>()

connectorRoutes.use('*', auth())
connectorRoutes.use('*', requireRoles('SOC_MANAGER', 'OPS_ADMIN'))

const adminOnly = requireRoles('OPS_ADMIN')

async function findOwned(tenantId: string, id: string): Promise<IntegrationConnector> {
  const row = await prisma.integrationConnector.findFirst({ where: { id, tenantId } })
  if (!row) throw new HTTPException(404, { message: '连接器不存在' })
  return row
}

/**
 * 还要靠 AWS 连接器的处置动作状态：待审批 / 待执行 / 执行中会去调 AWS；已执行、回滚中、回滚失败的
 * 将来要回滚，回滚同样要用连接器的处置角色。
 */
const AWS_DEPENDENT_STATUSES: ActionStatus[] = [
  'PROPOSED', 'PENDING_APPROVAL', 'EXECUTING', 'EXECUTED', 'ROLLING_BACK', 'ROLLBACK_FAILED',
]
const MAX_TICKETS_IN_MESSAGE = 10

/** 连接器配了处置角色（与 actions/aws/connector.ts 的 loadRespondConnector 同一判定） */
function hasRespondRole(row: IntegrationConnector): boolean {
  const cfg = (row.config ?? {}) as { respondRoleArn?: unknown; externalId?: unknown }
  return typeof cfg.respondRoleArn === 'string' && cfg.respondRoleArn.startsWith('arn:aws') && typeof cfg.externalId === 'string' && !!cfg.externalId
}

/**
 * 删除 / 停用 AWS 连接器前，确认没有处置动作还依赖它。
 *
 * why：处置动作不记用的是哪个连接器，执行和回滚都按「租户里最早一个启用、配了处置角色的 AWS 连接器」现取。
 * 连接器一删一停，到期回滚就拿不到凭据而失败，失败还计入熔断，最后熔断把整个租户的处置停掉，
 * 而云上的封禁 / 隔离一直留着没人撤。所以只要这条连接器当前可用于处置、租户里还有 aws.* 动作在依赖，就拦下，
 * 让人先回滚（或在动作面板里确认已手工处理）再删。
 * 没配处置角色、或本来就停用的连接器，处置从来不会用到它，不拦。
 */
async function assertNoDependentActions(tenantId: string, row: IntegrationConnector, op: 'delete' | 'disable'): Promise<void> {
  if (row.kind !== 'AWS' || !row.enabled || !hasRespondRole(row)) return
  const actions = await prisma.responseAction.findMany({
    where: { tenantId, actionKey: { startsWith: 'aws.' }, status: { in: AWS_DEPENDENT_STATUSES } },
    select: { ticketId: true },
  })
  if (actions.length === 0) return
  const ticketIds = [...new Set(actions.map((a) => a.ticketId))]
  const tickets = await prisma.ticket.findMany({
    where: { tenantId, id: { in: ticketIds } },
    select: { ticketNumber: true },
    orderBy: { ticketNumber: 'asc' },
    take: MAX_TICKETS_IN_MESSAGE,
  })
  const shown = tickets.map((t) => t.ticketNumber)
  const list = ticketIds.length > shown.length ? `${shown.join(', ')}, ...` : shown.join(', ')
  if (op === 'delete') {
    throw new HTTPException(409, { message: `仍有 ${actions.length} 条处置动作依赖该 AWS 连接器（工单 ${list}），请先回滚后再删除` })
  }
  throw new HTTPException(409, { message: `仍有 ${actions.length} 条处置动作依赖该 AWS 连接器（工单 ${list}），请先回滚后再停用` })
}

connectorRoutes.get('/', async (c) => {
  const tenantId = c.get('tenantId')
  const user = c.get('user') as AuthUser
  const rows = await prisma.integrationConnector.findMany({ where: { tenantId }, orderBy: { createdAt: 'asc' } })
  // 连接器配置暴露外部系统地址、账号、AWS 角色等攻击面信息（密钥本身已脱敏），查看要留痕；按人去重
  writeViewAuditLog({
    tenantId, userId: user.userId, userName: user.name,
    type: 'DATA_VIEW', action: '查看外部连接器配置', resourceType: 'IntegrationConnector',
    metadata: { count: rows.length },
    ...auditRequestContext(c),
  })
  return c.json({ success: true, data: rows.map(toPublic) })
})

connectorRoutes.post('/', adminOnly, async (c) => {
  const tenantId = c.get('tenantId')
  const user = c.get('user') as AuthUser
  const body = createSchema.parse(await c.req.json())
  if (body.kind === 'SPLUNK') await assertSplunkBaseUrl(body.config)

  const row = await prisma.integrationConnector.create({
    data: {
      tenantId,
      kind: body.kind,
      name: body.name,
      enabled: body.enabled,
      config: body.config as Prisma.InputJsonValue,
      secret: body.kind === 'SPLUNK' ? encryptSecret(body.token) : null,
    },
  })

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name, type: 'CONFIG_CREATE',
    action: `创建外部连接器 (${row.kind})`, resourceType: 'IntegrationConnector', resourceId: row.id, resourceName: row.name,
  })
  return c.json({ success: true, data: toPublic(row) }, 201)
})

connectorRoutes.patch('/:id', adminOnly, async (c) => {
  const tenantId = c.get('tenantId')
  const user = c.get('user') as AuthUser
  const existing = await findOwned(tenantId, c.req.param('id') ?? '')
  const body = updateSchema.parse(await c.req.json())
  if (body.enabled === false) await assertNoDependentActions(tenantId, existing, 'disable')

  const data: Prisma.IntegrationConnectorUpdateInput = {}
  if (body.name !== undefined) data.name = body.name
  if (body.enabled !== undefined) data.enabled = body.enabled

  if (existing.kind === 'AWS') {
    if (body.token !== undefined) throw new HTTPException(400, { message: 'AWS 连接器不接受 Token' })
    if (body.config) data.config = awsConfigSchema.parse(body.config) as Prisma.InputJsonValue
  } else {
    if (body.config) {
      const cfg = splunkConfigSchema.parse(body.config)
      const oldUrl = (existing.config as { baseUrl?: string } | null)?.baseUrl
      // 改地址必须同时重填 token：否则把地址指到自己的主机再点「测试」，
      // 服务端就会把库里的 token 以 Bearer 送过去（同 configs.ts 的 AI baseUrl 规则）
      if (cfg.baseUrl !== oldUrl) {
        await assertSplunkBaseUrl(cfg)
        if (!body.token) throw new HTTPException(400, { message: '修改 Splunk 地址时必须重新填写 Token' })
      } else if (cfg.privateNetwork !== (existing.config as { privateNetwork?: boolean } | null)?.privateNetwork) {
        // 地址没变、只切了内网开关：按新开关再校验一遍，关掉开关时内网地址当场报错，而不是等出站才失败
        await assertSplunkBaseUrl(cfg)
      }
      data.config = cfg as Prisma.InputJsonValue
    }
    if (body.token) data.secret = encryptSecret(body.token)
  }

  // 连接参数变了，上一次的测试结果不再代表现在的配置
  if (data.config || data.secret) {
    data.lastTestedAt = null
    data.lastTestResult = null
    data.lastTestError = null
  }

  const row = await prisma.integrationConnector.update({ where: { id: existing.id }, data })
  invalidateAwsCredentials(existing.id)

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name, type: 'CONFIG_UPDATE',
    action: `修改外部连接器 (${row.kind})`, resourceType: 'IntegrationConnector', resourceId: row.id, resourceName: row.name,
    // 只记改了哪些字段，不记 token 本身
    metadata: { fields: Object.keys(body).filter((k) => k !== 'token').concat(body.token ? ['token(updated)'] : []) },
  })
  return c.json({ success: true, data: toPublic(row) })
})

connectorRoutes.delete('/:id', adminOnly, async (c) => {
  const tenantId = c.get('tenantId')
  const user = c.get('user') as AuthUser
  const existing = await findOwned(tenantId, c.req.param('id') ?? '')
  await assertNoDependentActions(tenantId, existing, 'delete')
  await prisma.integrationConnector.delete({ where: { id: existing.id } })
  invalidateAwsCredentials(existing.id)

  writeAuditLog({
    tenantId, userId: user.userId, userName: user.name, type: 'CONFIG_DELETE', severity: 'WARNING',
    action: `删除外部连接器 (${existing.kind})`, resourceType: 'IntegrationConnector', resourceId: existing.id, resourceName: existing.name,
  })
  return c.json({ success: true })
})

/**
 * 测试连接。结果写回 lastTested*，并以 200 返回 {ok, code, message}：
 * 失败是测试的正常结果，不是请求错误，前端据此显示状态而不是弹报错。
 */
connectorRoutes.post('/:id/test', adminOnly, async (c) => {
  const tenantId = c.get('tenantId')
  const existing = await findOwned(tenantId, c.req.param('id') ?? '')
  const conn = resolveRow(existing)
  const signal = AbortSignal.timeout(TEST_TIMEOUT_MS)

  let result: { ok: boolean; code?: string; message: string; identity?: Record<string, string> }
  try {
    if (conn.kind === 'AWS') {
      const id = await testAwsConnector(conn, signal)
      result = { ok: true, message: id.arn, identity: id }
    } else {
      const info = await testSplunkConnector(conn, signal)
      result = { ok: true, message: `${info.serverName} ${info.version}`.trim(), identity: info }
    }
  } catch (err) {
    const code =
      err instanceof AwsConnectorError || err instanceof SplunkConnectorError
        ? err.code
        : (err as Error)?.name === 'TimeoutError' || (err as Error)?.name === 'AbortError'
          ? 'TIMEOUT'
          : 'UNREACHABLE'
    result = { ok: false, code, message: errorText(err) }
  }

  const row = await prisma.integrationConnector.update({
    where: { id: existing.id },
    data: {
      lastTestedAt: new Date(),
      lastTestResult: result.ok,
      // 报错文本来自对方服务的响应，可能带 NUL；写不进去会被兜底成「请求含 NUL」的 400，误导排错
      lastTestError: result.ok ? null : stripNul(`${result.code}: ${result.message}`).slice(0, 1000),
    },
  })
  return c.json({ success: true, data: { ...result, connector: toPublic(row) } })
})
