// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * rstlic verifier —— 本地验签 + 全量约束校验(TS port of rstlic_verifier.py)。
 *
 * 这是 SDK 的"验证半边",对应 PROTOCOL.md §2。仅依赖 node:crypto,纯函数。
 * 任何产品(本服务端 Node)用 per-app RSA **公钥** 即可离线验证一张签名许可证。
 *
 * Token 线格式(必须与 server/crypto/signing.py 对齐):
 *     <base64(json_payload)> '.' <base64(rsa_pss_signature)>
 * - payload 是明文 JSON;完整性仅由 RSA-PSS/SHA-256 签名保证(无 AES 层)。
 * - 签名覆盖的是 **payload_b64 字符串的 ASCII 字节**,不是原始 JSON。
 * - salt 长度用 AUTO:服务端本地签名用 MAX_LENGTH、KMS/Vault 用 hash 长度,
 *   硬编码任一长度都会误拒另一种 —— 红线之一。
 */
import { constants, createPublicKey, timingSafeEqual, verify as cryptoVerify } from 'node:crypto'

import { LicenseError } from './errors'
import { parseIsoMs } from './iso'
import type { RollbackGuard } from './time'

/** 服务端当前会铸的 tier 集合(大小写不敏感)。保留 legacy 名,老 token 仍验得过。 */
const ALLOWED_LICENSE_TYPES = new Set([
  'trial',
  'standard',
  'starter',
  'professional',
  'enterprise',
])

/** 最低可接受的 payload schema 版本。v1(RST License Server 之前)不再接受。 */
const MIN_VERSION = 2

const ISSUE_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000

export type Pem = string | Buffer

export interface LicensePayload {
  license_id?: string
  app_id?: string
  product?: string
  license_type?: string
  email?: string
  issue_date?: string
  expiry_date?: string
  server_guid?: string
  max_nodes?: number
  features?: string[]
  version?: number
  offline_grace_days?: number
  // 离线 token 额外字段(SEC-CC-1 / PROTOCOL §8)
  mode?: string
  bound_fingerprint?: string
  feature_keyring?: Record<string, string>
  // 水印
  [k: string]: unknown
}

function coercePemList(input: Pem | Iterable<Pem>): Buffer[] {
  const items: Pem[] =
    typeof input === 'string' || Buffer.isBuffer(input) ? [input] : [...input]
  const out: Buffer[] = []
  for (const p of items) {
    if (p == null) continue
    out.push(Buffer.isBuffer(p) ? p : Buffer.from(p, 'utf-8'))
  }
  return out
}

/** 不验签直接解出 payload。仅用于已验签后/调试。信任决策请用 verifyToken。 */
export function decodePayload(token: string): LicensePayload {
  if (!token || !token.includes('.')) {
    throw new LicenseError("token must be 'base64.base64'")
  }
  const payloadB64 = token.trim().split('.', 1)[0]
  let payload: unknown
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64').toString('utf-8'))
  } catch (e) {
    throw new LicenseError(`payload is not valid JSON: ${(e as Error).message}`)
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new LicenseError('payload is not a JSON object')
  }
  return payload as LicensePayload
}

/**
 * 验证一张签名 token 的 RSA-PSS 签名并返回其 JSON payload。
 * `pems` 可以是一把或多把公钥(密钥轮换):任意一把验过即接受。
 * salt 长度 AUTO —— 见文件头说明。
 */
export function verifyToken(token: string, pems: Pem | Iterable<Pem>): LicensePayload {
  if (!token || !token.includes('.')) {
    throw new LicenseError("token must be 'base64.base64'")
  }
  const parts = token.trim().split('.')
  if (parts.length !== 2) {
    throw new LicenseError("token must have exactly one '.' separator")
  }
  const [payloadB64, sigB64] = parts
  let sig: Buffer
  try {
    sig = Buffer.from(sigB64, 'base64')
  } catch (e) {
    throw new LicenseError(`signature base64 decode failed: ${(e as Error).message}`)
  }

  const keys = coercePemList(pems)
  if (keys.length === 0) throw new LicenseError('no public keys configured')

  const message = Buffer.from(payloadB64, 'ascii')
  for (const pem of keys) {
    let keyObj
    try {
      keyObj = createPublicKey(pem)
    } catch {
      // 轮换列表里一把坏 PEM 不能让整个校验失败 —— 跳过试下一把。
      continue
    }
    let ok: boolean
    try {
      ok = cryptoVerify(
        'sha256',
        message,
        {
          key: keyObj,
          padding: constants.RSA_PKCS1_PSS_PADDING,
          saltLength: constants.RSA_PSS_SALTLEN_AUTO,
        },
        sig
      )
    } catch {
      ok = false
    }
    if (ok) return decodePayload(token)
  }
  throw new LicenseError('RSA-PSS signature verification failed')
}

/**
 * 验证 SEC-AC-1 session token 并强制其绑定。
 * 校验:RSA-PSS 签名、kind==='session'、内嵌 fingerprint 与本机一致、
 * (给了 expectedLicenseId 时)token 是为该 license 铸的。
 *
 * 不校验过期 —— 主机绑定不随时间衰减,旋转交给 heartbeat/refresh。
 */
export function verifySessionToken(
  token: string,
  pems: Pem | Iterable<Pem>,
  expectedFingerprint: string,
  expectedLicenseId?: string
): LicensePayload {
  const payload = verifyToken(token, pems)
  if (payload.kind !== 'session') throw new LicenseError('not a session token')
  const fp = String(payload.fingerprint ?? '')
  if (!fp || fp !== expectedFingerprint) {
    throw new LicenseError(
      'session token is bound to a different machine (hardware fingerprint mismatch) — licenses are not portable'
    )
  }
  if (expectedLicenseId != null) {
    const tokLid = String(payload.license_id ?? '')
    if (!tokLid || tokLid !== expectedLicenseId) {
      throw new LicenseError(
        `session token was issued for a different license (${tokLid} != ${expectedLicenseId}) — it cannot vouch for this license on this host`
      )
    }
  }
  return payload
}

export type CrlFetcher = (since: string | null) => Promise<{
  revoked?: Array<{ license_id?: string }>
  as_of?: string
  next_since?: string
}>

export interface VerifierOptions {
  /** 一把或多把公钥 PEM(已由 trusted-keys 解析过)。本地验签必填。 */
  publicKeyPem?: Pem | Iterable<Pem>
  /** 本 verifier 接受的 app_id;token 的 product 必须等于它(传 undefined 跳过)。 */
  expectedProduct?: string
  /** false → remote-online 姿态:跳过本地验签,完全靠 phone-home+CRL。默认 true。 */
  verifySignatureLocally?: boolean
  /** 可选 CRL 拉取器(包一层 client.fetchCrl,内部吞掉传输错误)。 */
  crlFetcher?: CrlFetcher
  /** SEC-TM-1 回拨守卫(time.ts 构造,可选)。 */
  rollbackGuard?: RollbackGuard
}

interface CrlState {
  revokedIds: Set<string>
  lastFetchedMs: number
  lastSince: string
}

const CRL_TTL_MS = 24 * 60 * 60 * 1000

/** 完整验证一张许可证(单产品)。 */
export class LicenseVerifier {
  private readonly pems: Buffer[]
  private readonly expectedProduct?: string
  private readonly verifySig: boolean
  private readonly crlFetcher?: CrlFetcher
  private readonly rollbackGuard?: RollbackGuard
  private readonly crl: CrlState = {
    revokedIds: new Set(),
    lastFetchedMs: 0,
    lastSince: '',
  }

  constructor(opts: VerifierOptions) {
    this.pems = opts.publicKeyPem != null ? coercePemList(opts.publicKeyPem) : []
    this.expectedProduct = opts.expectedProduct
    this.verifySig = opts.verifySignatureLocally !== false
    if (this.verifySig && this.pems.length === 0) {
      throw new LicenseError(
        'verifySignatureLocally=true requires publicKeyPem; pass the per-product RSA public key, or set verifySignatureLocally=false for remote-online mode'
      )
    }
    this.crlFetcher = opts.crlFetcher
    this.rollbackGuard = opts.rollbackGuard
  }

  /** 把吊销集塞进缓存(给 lifecycle 在线吊销直接写入用)。 */
  markRevoked(licenseId: string): void {
    if (licenseId) this.crl.revokedIds.add(licenseId)
  }

  private static validateSchema(d: LicensePayload): void {
    const lt = d.license_type
    if (typeof lt !== 'string' || !ALLOWED_LICENSE_TYPES.has(lt.trim().toLowerCase())) {
      throw new LicenseError('Unsupported license_type. Please request an updated license.')
    }
    if (!d.expiry_date || typeof d.expiry_date !== 'string') {
      throw new LicenseError('License missing expiry_date')
    }
    try {
      parseIsoMs(d.expiry_date)
    } catch {
      throw new LicenseError('expiry_date is not a valid ISO datetime')
    }
    if (typeof d.server_guid !== 'string' || !d.server_guid.trim()) {
      throw new LicenseError('server_guid must be a non-empty string')
    }
    if (typeof d.product !== 'string' || !d.product.trim()) {
      throw new LicenseError('product must be a non-empty string')
    }
    const v = d.version
    if (typeof v !== 'number' || !Number.isInteger(v) || v < MIN_VERSION) {
      throw new LicenseError(`License version must be an integer >= ${MIN_VERSION}`)
    }
  }

  static checkExpiry(d: LicensePayload, nowMs: number): void {
    if (!d.expiry_date) throw new LicenseError('License missing expiry_date')
    let expiry: number
    try {
      expiry = parseIsoMs(d.expiry_date)
    } catch {
      throw new LicenseError('Invalid expiry_date format')
    }
    if (nowMs > expiry) throw new LicenseError('License has expired')
    if (d.issue_date) {
      try {
        const issue = parseIsoMs(d.issue_date)
        if (issue > nowMs + ISSUE_FUTURE_SKEW_MS) {
          throw new LicenseError('License issue_date is in the future')
        }
      } catch (e) {
        if (e instanceof LicenseError) throw e
        // 解析失败仅记 debug,不阻断(与 Python 一致)。
      }
    }
  }

  private checkProduct(d: LicensePayload, expectedProduct?: string): void {
    const product = expectedProduct !== undefined ? expectedProduct : this.expectedProduct
    if (product == null) return
    const licensed = d.product ?? ''
    if (!licensed) {
      throw new LicenseError('License is too old, please request an updated license')
    }
    if (licensed !== product) {
      throw new LicenseError(`License is for product '${licensed}', expected '${product}'`)
    }
  }

  private static checkServerGuid(d: LicensePayload, serverGuid?: string | null): void {
    if (serverGuid == null) return
    const licensed = String(d.server_guid ?? '')
    if (!licensed) throw new LicenseError('License missing server_guid')
    if (licensed.toUpperCase() === 'UNBOUND') return
    if (licensed.toUpperCase() !== serverGuid.toUpperCase()) {
      throw new LicenseError(`License is for server ${licensed}, but this server is ${serverGuid}`)
    }
  }

  private async refreshCrlIfDue(): Promise<void> {
    if (!this.crlFetcher) return
    const now = Date.now()
    if (now - this.crl.lastFetchedMs < CRL_TTL_MS) return
    let resp
    try {
      resp = await this.crlFetcher(this.crl.lastSince || null)
    } catch {
      // 旧缓存好过没缓存。
      return
    }
    if (!resp || typeof resp !== 'object') return
    for (const entry of resp.revoked ?? []) {
      if (entry?.license_id) this.crl.revokedIds.add(entry.license_id)
    }
    this.crl.lastFetchedMs = now
    const nextSince = resp.next_since || resp.as_of
    if (nextSince) this.crl.lastSince = nextSince
  }

  /**
   * 全量验证流水线。返回已验证 payload 或抛 LicenseError。
   * 步骤:(1) 签名[除非 remote-online] (2) 解码 (3) schema
   *       (4) version/expiry/product/server_guid (5) CRL 吊销。
   */
  async validateFull(
    licenseKey: string,
    opts: { serverGuid?: string | null; expectedProduct?: string } = {}
  ): Promise<LicensePayload> {
    if (!licenseKey || !licenseKey.includes('.')) {
      throw new LicenseError('Invalid license format: expected <payload>.<signature>')
    }

    const data = this.verifySig ? verifyToken(licenseKey, this.pems) : decodePayload(licenseKey)

    LicenseVerifier.validateSchema(data)

    // SEC-TM-1:解析受信时间(策略 != local 时),让被回拨的本地钟无法绕过过期。
    let nowMs = Date.now()
    let trusted = false
    if (this.rollbackGuard) {
      const r = await this.rollbackGuard.resolveNow()
      nowMs = r.nowMs
      trusted = r.trusted
    }
    LicenseVerifier.checkExpiry(data, nowMs)
    if (this.rollbackGuard) {
      this.rollbackGuard.guard(data.license_id, nowMs, trusted)
    }
    LicenseVerifier.checkServerGuid(data, opts.serverGuid)
    this.checkProduct(data, opts.expectedProduct)

    try {
      await this.refreshCrlIfDue()
    } catch {
      // CRL 抖动绝不让验证失败。
    }
    const licenseId = data.license_id
    if (licenseId && this.crl.revokedIds.has(licenseId)) {
      throw new LicenseError('License has been revoked. Please contact support for a replacement.')
    }
    return data
  }

  /**
   * 验证气隙 OFFLINE 许可证并强制其主机绑定(PROTOCOL §8)。
   * 离线 token 把绑定烤进签名 payload:mode='offline' + bound_fingerprint。
   * 没有 /activate 往返,主机锁只能在这里、客户端侧,用常量时间比对强制。
   */
  async validateOffline(
    licenseKey: string,
    opts: { hostFingerprint: string; expectedProduct?: string }
  ): Promise<LicensePayload> {
    const { hostFingerprint } = opts
    if (!hostFingerprint || typeof hostFingerprint !== 'string') {
      throw new LicenseError('host_fingerprint is required to validate an offline license')
    }
    const payload = await this.validateFull(licenseKey, {
      serverGuid: null,
      expectedProduct: opts.expectedProduct,
    })
    if (payload.mode !== 'offline') {
      throw new LicenseError(
        'Not an offline license. Use validateFull() / the online activation flow for this token.'
      )
    }
    const bound = payload.bound_fingerprint
    if (!bound || typeof bound !== 'string') {
      throw new LicenseError('Offline license is missing its host binding (bound_fingerprint)')
    }
    // 常量时间、大小写不敏感地比对两个 64-hex 指纹。
    const a = Buffer.from(bound.trim().toLowerCase())
    const b = Buffer.from(hostFingerprint.trim().toLowerCase())
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new LicenseError(
        'Offline license is bound to a different host. This license cannot be used on this machine — request a new offline license for this host.'
      )
    }
    return payload
  }

  static daysRemaining(d: LicensePayload): number {
    if (!d.expiry_date) return 0
    try {
      const expiry = parseIsoMs(d.expiry_date)
      return Math.max(0, Math.floor((expiry - Date.now()) / (24 * 60 * 60 * 1000)))
    } catch {
      return 0
    }
  }
}
