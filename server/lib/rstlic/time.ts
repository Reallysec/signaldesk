// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 受信时间 + 时钟回拨检测(SEC-TM-1)—— TS port of rstlic_time.py。
 *
 * LicenseVerifier.checkExpiry 默认信任本地钟。在线产品没问题(服务端钟权威 +
 * 心跳复验);但 OFFLINE/气隙许可证(validateOffline)没有心跳,攻击者可把本地钟
 * 回拨到有效期内长期赖着。两道防御:
 *
 *  - 受信时间:从 license-server 的签名时间端点(GET /v1/time/<app>,RSA-PSS 验签)
 *    取"现在",用与许可证同一把公钥验证 —— 比明文 HTTPS Date 更强,伪造不了。
 *  - 回拨检测(完全离线可用):持久化曾见过的最靠前时间(last_seen),当未受信且
 *    now < last_seen − skew 时拒绝(enforce)或告警(warn)。last_seen 只前进。
 *
 * 默认 policy='local',无行为变化。
 */
import { constants, createPublicKey, verify as cryptoVerify } from 'node:crypto'

import { LicenseError } from './errors'
import { parseIsoMs } from './iso'
import type { Storage } from './storage'
import type { Pem } from './verifier'

export type TimePolicy = 'local' | 'warn' | 'enforce'

const TIME_DOMAIN = Buffer.from('rstlic-time-v1\x00', 'binary') // 必须与 signing._TIME_DOMAIN 一致
const TIME_CACHE_KEY = 'rstlic_time_cache'
const LASTSEEN_PREFIX = 'rstlic_lastseen_'
const DEFAULT_TTL_MS = 3600 * 1000
const DEFAULT_SKEW_MS = 24 * 60 * 60 * 1000

export function lastseenKey(licenseId?: string | null): string {
  return LASTSEEN_PREFIX + String(licenseId || 'default')
}

/**
 * 从 license-server 的 GET <signedTimeUrl> 取受信 unix 毫秒。
 * 响应 {ts, sig},sig 是对 `rstlic-time-v1\0` + ts 的 RSA-PSS 签名,用 app 公钥验。
 * 任意失败返回 null。
 */
export async function signedTime(
  url: string,
  pems: Pem[],
  timeoutMs = 5000
): Promise<number | null> {
  if (!pems.length) return null
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), timeoutMs)
  let data: { ts?: string; sig?: string }
  try {
    const r = await fetch(url, { signal: ctrl.signal })
    if (!r.ok) return null
    data = (await r.json()) as { ts?: string; sig?: string }
  } catch {
    return null
  } finally {
    clearTimeout(t)
  }
  const ts = String(data.ts ?? '')
  if (!ts || !data.sig) return null
  let sig: Buffer
  try {
    sig = Buffer.from(data.sig, 'base64')
  } catch {
    return null
  }
  const message = Buffer.concat([TIME_DOMAIN, Buffer.from(ts, 'utf-8')])
  for (const pem of pems) {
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
      if (ok) return parseIsoMs(ts)
    } catch {
      // try next key
    }
  }
  return null
}

export interface RollbackGuardOptions {
  policy: TimePolicy
  storage: Storage
  /** 签名时间端点 URL(可选,最强源)。 */
  signedTimeUrl?: string
  pems?: Pem[]
  ttlMs?: number
  skewMs?: number
}

/**
 * 回拨守卫:被 LicenseVerifier 在 validateFull 里调用。
 * resolveNow() 返回 (nowMs, trusted);guard() 在未受信且检测到回拨时按策略
 * 抛错(enforce)或告警(warn),并把 last_seen 只前进地推进。
 */
export class RollbackGuard {
  private readonly policy: TimePolicy
  private readonly storage: Storage
  private readonly signedTimeUrl?: string
  private readonly pems: Pem[]
  private readonly ttlMs: number
  private readonly skewMs: number

  constructor(opts: RollbackGuardOptions) {
    this.policy = opts.policy
    this.storage = opts.storage
    this.signedTimeUrl = opts.signedTimeUrl
    this.pems = opts.pems ?? []
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS
    this.skewMs = opts.skewMs ?? DEFAULT_SKEW_MS
    if (this.policy !== 'local' && !this.storage) {
      throw new LicenseError('non-local time policy requires a storage backend')
    }
  }

  /** 返回 (nowMs, trusted)。local 策略直接用本地钟(trusted=false)。 */
  async resolveNow(): Promise<{ nowMs: number; trusted: boolean }> {
    if (this.policy === 'local') return { nowMs: Date.now(), trusted: false }

    const localMs = Date.now()
    const raw = this.storage.get(TIME_CACHE_KEY)
    if (raw) {
      try {
        const cache = JSON.parse(raw) as { unix: number; at: number }
        const age = localMs - cache.at
        if (age >= 0 && age < this.ttlMs) {
          return { nowMs: cache.unix + age, trusted: true }
        }
      } catch {
        // 缓存损坏 → 重取
      }
    }

    let stamp: number | null = null
    if (this.signedTimeUrl) {
      stamp = await signedTime(this.signedTimeUrl, this.pems)
    }
    if (stamp != null) {
      this.storage.set(TIME_CACHE_KEY, JSON.stringify({ unix: stamp, at: localMs }))
      return { nowMs: stamp, trusted: true }
    }
    // 取不到受信源 → 回落本地钟 + 靠回拨检测(非 strict)。
    return { nowMs: localMs, trusted: false }
  }

  /** 检测回拨并按策略处置;推进 last_seen 高水位。 */
  guard(licenseId: string | undefined, nowMs: number, trusted: boolean): void {
    if (this.policy === 'local') return
    const key = lastseenKey(licenseId)
    if (!trusted && this.isRollback(key, nowMs)) {
      if (this.policy === 'enforce') {
        throw new LicenseError(
          'System clock rollback detected — refusing to validate license. Set the clock correctly or reconnect to a trusted time source.'
        )
      }
      // warn 模式仅记录(此处交由调用方日志)
    }
    this.recordSeen(key, nowMs)
  }

  private isRollback(key: string, nowMs: number): boolean {
    const raw = this.storage.get(key)
    if (!raw) return false
    let lastSeen: number
    try {
      lastSeen = parseIsoMs(raw)
    } catch {
      return false
    }
    return nowMs < lastSeen - this.skewMs
  }

  private recordSeen(key: string, nowMs: number): void {
    const raw = this.storage.get(key)
    if (raw) {
      try {
        if (parseIsoMs(raw) >= nowMs) return // 只前进
      } catch {
        // ignore
      }
    }
    this.storage.set(key, new Date(nowMs).toISOString())
  }
}
