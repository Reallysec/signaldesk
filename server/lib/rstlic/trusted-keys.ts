// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 内嵌信任锚 + 密钥轮换(SEC-PK-1)—— TS port of rstlic_trusted_keys.py + PROTOCOL §6。
 *
 * 签名信任根是产品的 RSA **公钥**。本服务端把它内嵌为常量(embedded-key.ts),
 * 编译进发布产物。信任解析:
 *  - 有内嵌 key → 它是唯一权威根(authoritative)。config 里的 key 只有带有效背书才接受。
 *  - 无内嵌 key → 回落到 config 提供的 key(legacy)。
 *
 * 背书包(counter-signed key rotation):服务端用**当前(已内嵌)**key 对新公钥签名,
 * SDK 验过才把新 key 加进信任集 —— 无需重发每个产物即可轮换。
 *
 * 红线:绝不信任来自可编辑 config 的未背书 key。
 */
import { constants, createPublicKey, verify as cryptoVerify } from 'node:crypto'

import type { Pem } from './verifier'

const ENDORSE_DOMAIN = Buffer.from('rstlic-key-endorsement-v1\x00', 'binary')

export interface EndorsementBundle {
  new_pub: string
  kid?: string
  not_before?: string
  sig: string
}

export type TrustMode = 'auto' | 'additive' | 'authoritative'

function spkiDer(pubPem: Pem): Buffer {
  const key = createPublicKey(pubPem)
  return key.export({ type: 'spki', format: 'der' }) as Buffer
}

function normalize(pems: Array<Pem>): Buffer[] {
  return pems.filter((p): p is Pem => p != null).map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p, 'utf-8')))
}

/**
 * 验证一个轮换背书包:`sig` 必须在某个 embedded key 下、对
 * `rstlic-key-endorsement-v1\0` + SPKI_DER(new_pub) + `\0` + not_before 验过。
 * 永不抛错 —— 坏包就是 false。
 */
export function verifyKeyEndorsement(bundle: EndorsementBundle, embeddedPems: Pem[]): boolean {
  try {
    const newPub = Buffer.from(bundle.new_pub, 'utf-8')
    const notBefore = String(bundle.not_before ?? '')
    const message = Buffer.concat([
      ENDORSE_DOMAIN,
      spkiDer(newPub),
      Buffer.from([0]),
      Buffer.from(notBefore, 'utf-8'),
    ])
    const sig = Buffer.from(bundle.sig, 'base64')
    for (const pem of normalize(embeddedPems)) {
      try {
        const ok = cryptoVerify(
          'sha256',
          message,
          {
            key: createPublicKey(pem),
            padding: constants.RSA_PKCS1_PSS_PADDING,
            saltLength: constants.RSA_PSS_SALTLEN_AUTO,
          },
          sig
        )
        if (ok) return true
      } catch {
        // try next
      }
    }
    return false
  } catch {
    return false
  }
}

export interface ResolveOptions {
  /** 内嵌信任锚(embedded-key.ts 的常量)。 */
  embeddedPems?: Pem[]
  /** config / env 提供的 key(本地服务端通常没有)。 */
  configPems?: Pem[]
  /** 轮换背书包列表。 */
  endorsements?: EndorsementBundle[]
  mode?: TrustMode
}

/**
 * 解析最终用于验签的公钥集。
 *  - authoritative(有内嵌 key 时的默认):内嵌 key 为根;config key 仅当被背书才加入;
 *    背书过的 new_pub 也加入(轮换)。
 *  - additive(无内嵌 key):内嵌 ∪ config(legacy 行为)。
 */
export function resolveTrustedPems(opts: ResolveOptions): Buffer[] {
  const embedded = normalize(opts.embeddedPems ?? [])
  const config = normalize(opts.configPems ?? [])
  const endorsements = opts.endorsements ?? []

  const mode: TrustMode = opts.mode ?? (embedded.length > 0 ? 'authoritative' : 'additive')

  if (mode === 'additive' || embedded.length === 0) {
    // 去重(按 DER)合并。
    return dedupe([...embedded, ...config])
  }

  // authoritative:内嵌为根。
  const result = [...embedded]
  // 接受被有效背书认证的 new_pub。
  for (const b of endorsements) {
    if (verifyKeyEndorsement(b, embedded)) {
      result.push(Buffer.from(b.new_pub, 'utf-8'))
    }
  }
  // config key 仅当其 SPKI 恰好等于某个已背书 key 才接受(否则忽略)。
  for (const c of config) {
    const cDer = spkiDer(c).toString('base64')
    if (result.some((r) => spkiDer(r).toString('base64') === cDer)) {
      // 已在集合里,跳过
      continue
    }
  }
  return dedupe(result)
}

function dedupe(pems: Buffer[]): Buffer[] {
  const seen = new Set<string>()
  const out: Buffer[] = []
  for (const p of pems) {
    let der: string
    try {
      der = spkiDer(p).toString('base64')
    } catch {
      continue
    }
    if (seen.has(der)) continue
    seen.add(der)
    out.push(p)
  }
  return out
}
