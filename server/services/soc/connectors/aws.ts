// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * AWS 访问底座：STS AssumeRole 换临时凭据。
 *
 * - 我方身份走 SDK 默认凭据链（部署机的环境变量 / 实例角色），客户侧不交任何长期密钥；
 *   本模块也从不把凭据写库、写日志或放进返回值。
 * - 临时凭据按 (连接器, 角色, Region, ExternalId) 缓存在进程内存，离过期 5 分钟内重新换。
 *   why 要缓存：一次调查十来次工具调用，每次都 AssumeRole 会多一跳延迟，还会把客户
 *   CloudTrail 刷满 AssumeRole 事件。why 不进 Redis：临时凭据本身就是秘密，留在内存里最小暴露面。
 * - 调查只用 investigate 角色；respond 角色给处置框架用（本模块只负责换凭据，不调任何写 API）。
 */
import { AssumeRoleCommand, GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts'
import type { ResolvedConnector } from '../contracts'
import { readAwsConfig, type ParsedAwsConfig } from './schemas'

export interface AwsTempCredentials {
  accessKeyId: string
  secretAccessKey: string
  sessionToken: string
  expiration: Date
}

export type AwsRoleKind = 'investigate' | 'respond'

/** 过期前多久就当它已过期：留出单次工具调用的余量，避免请求发到一半凭据失效 */
const REFRESH_MARGIN_MS = 5 * 60_000
const SESSION_DURATION_SEC = 3600

const credCache = new Map<string, AwsTempCredentials>()
/** 同一把凭据并发请求时只 AssumeRole 一次 */
const inflight = new Map<string, Promise<AwsTempCredentials>>()

export class AwsConnectorError extends Error {
  constructor(
    public code: 'CONFIG_INVALID' | 'NO_RESPOND_ROLE' | 'REGION_NOT_ALLOWED' | 'ASSUME_ROLE_FAILED' | 'ACCOUNT_MISMATCH',
    message: string
  ) {
    super(message)
    this.name = 'AwsConnectorError'
  }
}

export function awsConfigOf(conn: ResolvedConnector): ParsedAwsConfig {
  const cfg = conn.kind === 'AWS' ? readAwsConfig(conn.config) : null
  if (!cfg) throw new AwsConnectorError('CONFIG_INVALID', `AWS connector "${conn.name}" has an invalid config`)
  return cfg
}

/** region 不填用第一个；填了必须在连接器登记的 Region 里（不让模型随便去别的 Region 查） */
export function pickRegion(cfg: ParsedAwsConfig, region?: string): string {
  if (!region) return cfg.regions[0]
  if (!cfg.regions.includes(region)) {
    throw new AwsConnectorError('REGION_NOT_ALLOWED', `Region ${region} is not configured; allowed: ${cfg.regions.join(', ')}`)
  }
  return region
}

function roleArnOf(cfg: ParsedAwsConfig, role: AwsRoleKind): string {
  if (role === 'investigate') return cfg.investigateRoleArn
  if (!cfg.respondRoleArn) throw new AwsConnectorError('NO_RESPOND_ROLE', 'No respond role configured for this AWS connector')
  return cfg.respondRoleArn
}

function cacheKey(conn: ResolvedConnector, cfg: ParsedAwsConfig, role: AwsRoleKind, region: string): string {
  // ARN 与 ExternalId 进键：连接器被改配置后旧凭据自然失配，不会拿旧角色继续查
  return [conn.id, role, region, roleArnOf(cfg, role), cfg.externalId].join('|')
}

/** RoleSessionName 会出现在客户的 CloudTrail 里，让客户一眼认出是 SignalDesk 在操作 */
function sessionName(role: AwsRoleKind, tenantId: string): string {
  return `signaldesk-${role}-${tenantId.replace(/[^\w+=,.@-]/g, '').slice(0, 32)}`
}

async function assume(
  conn: ResolvedConnector,
  cfg: ParsedAwsConfig,
  role: AwsRoleKind,
  region: string,
  signal?: AbortSignal
): Promise<AwsTempCredentials> {
  const sts = new STSClient({ region, maxAttempts: 2 })
  try {
    const out = await sts.send(
      new AssumeRoleCommand({
        RoleArn: roleArnOf(cfg, role),
        RoleSessionName: sessionName(role, conn.tenantId),
        ExternalId: cfg.externalId,
        DurationSeconds: SESSION_DURATION_SEC,
      }),
      { abortSignal: signal }
    )
    const c = out.Credentials
    if (!c?.AccessKeyId || !c.SecretAccessKey || !c.SessionToken || !c.Expiration) {
      throw new AwsConnectorError('ASSUME_ROLE_FAILED', 'AssumeRole returned no credentials')
    }
    return {
      accessKeyId: c.AccessKeyId,
      secretAccessKey: c.SecretAccessKey,
      sessionToken: c.SessionToken,
      expiration: new Date(c.Expiration),
    }
  } catch (err) {
    if (err instanceof AwsConnectorError) throw err
    // 只透出 AWS 的错误名与文案，不带请求参数
    const e = err as { name?: string; message?: string }
    throw new AwsConnectorError('ASSUME_ROLE_FAILED', `AssumeRole failed: ${e.name ?? 'Error'}: ${e.message ?? ''}`.trim())
  } finally {
    sts.destroy()
  }
}

/**
 * 取临时凭据（带缓存）。fresh=true 跳过缓存强制重换 —— 测试连接用，
 * 否则改了客户侧信任策略之后「测试」还会拿着缓存的旧凭据报成功。
 */
export async function getAwsCredentials(
  conn: ResolvedConnector,
  opts: { role?: AwsRoleKind; region?: string; signal?: AbortSignal; fresh?: boolean } = {}
): Promise<AwsTempCredentials> {
  const cfg = awsConfigOf(conn)
  const role = opts.role ?? 'investigate'
  const region = pickRegion(cfg, opts.region)
  const key = cacheKey(conn, cfg, role, region)

  if (!opts.fresh) {
    const hit = credCache.get(key)
    if (hit && hit.expiration.getTime() - Date.now() > REFRESH_MARGIN_MS) return hit
    const pending = inflight.get(key)
    if (pending) return pending
  }

  const p = assume(conn, cfg, role, region, opts.signal)
    .then((creds) => {
      credCache.set(key, creds)
      return creds
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

/** 连接器被改 / 删时调用：丢掉它的全部缓存凭据 */
export function invalidateAwsCredentials(connectorId: string): void {
  for (const key of credCache.keys()) {
    if (key.startsWith(`${connectorId}|`)) credCache.delete(key)
  }
}

/** 仅测试用 */
export function resetAwsCredentialCache(): void {
  credCache.clear()
  inflight.clear()
}

interface AwsClientLike {
  destroy(): void
}

/**
 * 用临时凭据构造任意 AWS SDK v3 客户端。调用方用完必须 destroy()，
 * 或者用下面的 withAwsClient。
 */
export async function awsClient<C extends AwsClientLike>(
  Ctor: new (cfg: { region: string; credentials: AwsTempCredentials; maxAttempts: number }) => C,
  conn: ResolvedConnector,
  opts: { role?: AwsRoleKind; region?: string; signal?: AbortSignal } = {}
): Promise<C> {
  const cfg = awsConfigOf(conn)
  const region = pickRegion(cfg, opts.region)
  const credentials = await getAwsCredentials(conn, { ...opts, region })
  return new Ctor({ region, credentials, maxAttempts: 2 })
}

export async function withAwsClient<C extends AwsClientLike, T>(
  Ctor: new (cfg: { region: string; credentials: AwsTempCredentials; maxAttempts: number }) => C,
  conn: ResolvedConnector,
  opts: { role?: AwsRoleKind; region?: string; signal?: AbortSignal },
  fn: (client: C) => Promise<T>
): Promise<T> {
  const client = await awsClient(Ctor, conn, opts)
  try {
    return await fn(client)
  } finally {
    client.destroy()
  }
}

/**
 * 测试连接：重新 AssumeRole 调查角色，再用临时凭据 GetCallerIdentity，
 * 并核对落到的账号就是配置的 accountId。
 */
export async function testAwsConnector(
  conn: ResolvedConnector,
  signal?: AbortSignal
): Promise<{ account: string; arn: string }> {
  const cfg = awsConfigOf(conn)
  const region = cfg.regions[0]
  const credentials = await getAwsCredentials(conn, { region, signal, fresh: true })
  const sts = new STSClient({ region, credentials, maxAttempts: 2 })
  try {
    const id = await sts.send(new GetCallerIdentityCommand({}), { abortSignal: signal })
    if (id.Account !== cfg.accountId) {
      throw new AwsConnectorError('ACCOUNT_MISMATCH', `Assumed identity is in account ${id.Account}, expected ${cfg.accountId}`)
    }
    return { account: id.Account ?? '', arn: id.Arn ?? '' }
  } finally {
    sts.destroy()
  }
}
