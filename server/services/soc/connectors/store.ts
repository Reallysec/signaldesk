// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 连接器的读库与形状转换。所有查询都带 tenantId。
 *
 * 两种出口形状：
 *  - ResolvedConnector：secret 已解密，只在服务端内存里流转（调 AWS / Splunk 时用）
 *  - PublicConnector：给浏览器的，只有 hasSecret，永远不带 secret 本身（哪怕是掩码）
 */
import type { IntegrationConnector, IntegrationKind } from '@prisma/client'
import { prisma } from '../../../lib/prisma'
import { decryptSecret } from '../../../lib/secret-box'
import { logger } from '../../../lib/logger'
import type { ResolvedConnector } from '../contracts'

export interface PublicConnector {
  id: string
  kind: IntegrationKind
  name: string
  enabled: boolean
  config: Record<string, unknown>
  hasSecret: boolean
  lastTestedAt: Date | null
  lastTestResult: boolean | null
  lastTestError: string | null
  createdAt: Date
  updatedAt: Date
}

export function toPublic(row: IntegrationConnector): PublicConnector {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    enabled: row.enabled,
    config: (row.config ?? {}) as Record<string, unknown>,
    hasSecret: !!row.secret,
    lastTestedAt: row.lastTestedAt,
    lastTestResult: row.lastTestResult,
    lastTestError: row.lastTestError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/**
 * 解密 secret。JWT_SECRET 轮换后解不开的旧密文当作「没有 secret」：
 * 调用方会得到「未配置 Token」一类的错误，提示管理员重填，而不是 500。
 */
export function resolveRow(row: IntegrationConnector): ResolvedConnector {
  let secret: string | null = null
  if (row.secret) {
    try {
      secret = decryptSecret(row.secret)
    } catch {
      logger.warn({ connectorId: row.id }, '[SOC] 连接器 secret 解密失败，需要重新填写')
    }
  }
  return {
    id: row.id,
    tenantId: row.tenantId,
    kind: row.kind,
    name: row.name,
    config: (row.config ?? {}) as Record<string, unknown>,
    secret,
  }
}

export async function hasEnabledConnector(tenantId: string, kind: IntegrationKind): Promise<boolean> {
  const n = await prisma.integrationConnector.count({ where: { tenantId, kind, enabled: true } })
  return n > 0
}

/** 按创建时间排序：多个同类连接器时「第一个」是稳定的 */
export async function listEnabledConnectors(tenantId: string, kind: IntegrationKind): Promise<ResolvedConnector[]> {
  const rows = await prisma.integrationConnector.findMany({
    where: { tenantId, kind, enabled: true },
    orderBy: { createdAt: 'asc' },
  })
  return rows.map(resolveRow)
}
