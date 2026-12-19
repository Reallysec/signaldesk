// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 测试用的本地许可证签发器:本地生成一对 RSA 密钥充当签发方,让验签测试完全自包含、
 * 可在 CI 离线跑。
 *
 * 令牌:sort_keys 紧凑 JSON → 标准 base64 → RSA-PSS(SHA-256, MGF1, salt=MAX)
 * 覆盖 payload_b64 的 ASCII;SDK verifier 用 salt=AUTO 必须吃下它。
 */
import {
  constants,
  createSign,
  generateKeyPairSync,
  type KeyObject,
} from 'node:crypto'

// 确定性 JSON(sorted keys, compact)—— 与 Python json.dumps(sort_keys, separators(',',':')) 一致。
function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']'
  const keys = Object.keys(value as Record<string, unknown>).sort()
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stable((value as Record<string, unknown>)[k])).join(',') + '}'
}

export interface Minter {
  publicPem: string
  privateKey: KeyObject
  signToken(payload: Record<string, unknown>): string
}

export function makeMinter(bits = 3072): Minter {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: bits })
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }) as string

  function signToken(payload: Record<string, unknown>): string {
    const payloadB64 = Buffer.from(stable(payload), 'utf-8').toString('base64')
    const signer = createSign('sha256')
    signer.update(Buffer.from(payloadB64, 'ascii'))
    signer.end()
    const sig = signer.sign({
      key: privateKey,
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: constants.RSA_PSS_SALTLEN_MAX_SIGN, // = Python PSS.MAX_LENGTH
    })
    return payloadB64 + '.' + sig.toString('base64')
  }


  return { publicPem, privateKey, signToken }
}

/** 便捷:常用字段齐全的在线许可证 payload。 */
export function onlinePayload(over: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Date.now()
  const iso = (ms: number) => new Date(ms).toISOString()
  return {
    license_id: 'LIC-TEST-0001',
    app_id: 'signaldesk',
    product: 'signaldesk',
    license_type: 'enterprise',
    email: 'test@reallysec.com',
    issue_date: iso(now - 60_000),
    expiry_date: iso(now + 365 * 24 * 3600 * 1000),
    server_guid: 'UNBOUND',
    max_nodes: 3,
    features: ['*'],
    version: 2,
    offline_grace_days: 3,
    ...over,
  }
}

/** 便捷:离线许可证 payload(mode=offline + bound_fingerprint,可带 feature_keyring)。 */
export function offlinePayload(fingerprint: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...onlinePayload(),
    license_id: 'LIC-TEST-OFFLINE',
    mode: 'offline',
    bound_fingerprint: fingerprint,
    customer_id: 'cust_test',
    nbf: new Date(Date.now() - 60_000).toISOString(),
    ...over,
  }
}
