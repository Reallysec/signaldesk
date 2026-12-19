// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * AWS 类工具共用的参数片段与连接器选择。
 */
import { z } from 'zod'
import type { ResolvedConnector } from '../../contracts'
import { awsConfigOf, pickRegion } from '../aws'
import { listEnabledConnectors } from '../store'
import { ToolInputError } from './common'

export const accountIdArg = z
  .string()
  .regex(/^\d{12}$/)
  .optional()
  .describe('AWS account ID (12 digits). Omit to use the first configured account.')

export const regionArg = z
  .string()
  .regex(/^[a-z]{2}(-gov)?-[a-z]+-\d{1,2}$/)
  .optional()
  .describe('AWS region, must be one of the connector regions. Omit to use the first configured region.')

/**
 * 选连接器：带 accountId 就按账号找，不带就用最早建的那个。
 * 一个租户多个 AWS 账号是常态（生产 / 测试分账号），模型从告警里能看到账号号。
 */
export async function pickAwsConnector(
  tenantId: string,
  accountId: string | undefined,
  region: string | undefined
): Promise<{ conn: ResolvedConnector; accountId: string; region: string }> {
  const conns = await listEnabledConnectors(tenantId, 'AWS')
  if (!conns.length) throw new ToolInputError('No enabled AWS connector')
  const withCfg = conns.flatMap((conn) => {
    try {
      return [{ conn, cfg: awsConfigOf(conn) }]
    } catch {
      return []
    }
  })
  const hit = accountId ? withCfg.find((x) => x.cfg.accountId === accountId) : withCfg[0]
  if (!hit) {
    const known = withCfg.map((x) => x.cfg.accountId).join(', ') || 'none'
    throw new ToolInputError(accountId ? `AWS account ${accountId} is not connected; connected: ${known}` : 'No valid AWS connector config')
  }
  return { conn: hit.conn, accountId: hit.cfg.accountId, region: pickRegion(hit.cfg, region) }
}
