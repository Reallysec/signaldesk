// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * RST 授权 SDK 本地测试网 —— 覆盖 definition-of-done 全矩阵,完全自包含(本地 keypair
 * 充当 license-server,无网络),可在 CI 离线跑。SEC-CC-1 部分镜像 license-server 的
 * sdk/python/tests/test_features.py。
 *
 * 这里是核心部分:验签、会话 token、信任锚与轮换背书、时钟回拨。密封特征、心跳、
 * 指纹、离线 grace 生命周期是企业版,在 tests/ee/license/sdk.test.ts。
 */
import { describe, it, expect, beforeEach } from 'vitest'

import { LicenseVerifier, verifyToken, verifySessionToken } from '../../../server/lib/rstlic/verifier'
import { LicenseError } from '../../../server/lib/rstlic/errors'
import { MemoryStorage } from '../../../server/lib/rstlic/storage'
import { resolveTrustedPems, verifyKeyEndorsement } from '../../../server/lib/rstlic/trusted-keys'
import { RollbackGuard, lastseenKey } from '../../../server/lib/rstlic/time'
import { makeMinter, onlinePayload, offlinePayload, type Minter } from './minter'

const APP = 'signaldesk'

describe('verifier —— DoD 拒绝矩阵', () => {
  let m: Minter
  let v: LicenseVerifier
  beforeEach(() => {
    m = makeMinter(2048) // 2048 加速测试;算法与 3072 同
    v = new LicenseVerifier({ publicKeyPem: m.publicPem, expectedProduct: APP })
  })

  it('真 token 过验签(salt=MAX 由 salt=AUTO 接受)', async () => {
    const token = m.signToken(onlinePayload())
    const p = await v.validateFull(token)
    expect(p.license_id).toBe('LIC-TEST-0001')
    expect(p.license_type).toBe('enterprise')
  })

  it('改一字节 → 拒', () => {
    const token = m.signToken(onlinePayload())
    const [b64, sig] = token.split('.')
    const buf = Buffer.from(b64, 'base64')
    buf[12] ^= 0x01
    expect(() => verifyToken(buf.toString('base64') + '.' + sig, m.publicPem)).toThrow(LicenseError)
  })

  it('过期 → 拒', async () => {
    const token = m.signToken(onlinePayload({ expiry_date: new Date(Date.now() - 1000).toISOString() }))
    await expect(v.validateFull(token)).rejects.toThrow(/expired/)
  })

  it('换 app_id(product 不符)→ 拒', async () => {
    const token = m.signToken(onlinePayload({ product: 'other-app', app_id: 'other-app' }))
    await expect(v.validateFull(token)).rejects.toThrow(/product/)
  })

  it('换 key(别的签名者)→ 拒', () => {
    const token = m.signToken(onlinePayload())
    const other = makeMinter(2048)
    expect(() => verifyToken(token, other.publicPem)).toThrow(/signature/)
  })

  it('密钥轮换:多 key 列表里任一验过即接受', async () => {
    const token = m.signToken(onlinePayload())
    const other = makeMinter(2048)
    const v2 = new LicenseVerifier({ publicKeyPem: [other.publicPem, m.publicPem], expectedProduct: APP })
    await expect(v2.validateFull(token)).resolves.toBeTruthy()
  })

  it('version < 2 → 拒', async () => {
    const token = m.signToken(onlinePayload({ version: 1 }))
    await expect(v.validateFull(token)).rejects.toThrow(/version/)
  })
})

describe('离线激活 —— 主机绑定', () => {
  let m: Minter
  let v: LicenseVerifier
  const FP = 'a'.repeat(64)
  beforeEach(() => {
    m = makeMinter(2048)
    v = new LicenseVerifier({ publicKeyPem: m.publicPem, expectedProduct: APP })
  })

  it('正确指纹 → 过', async () => {
    const token = m.signToken(offlinePayload(FP))
    const p = await v.validateOffline(token, { hostFingerprint: FP })
    expect(p.mode).toBe('offline')
  })

  it('错误指纹(复制许可证攻击)→ 拒', async () => {
    const token = m.signToken(offlinePayload(FP))
    await expect(v.validateOffline(token, { hostFingerprint: 'b'.repeat(64) })).rejects.toThrow(/different host/)
  })

  it('非离线 token 走 validateOffline → 拒', async () => {
    const token = m.signToken(onlinePayload())
    await expect(v.validateOffline(token, { hostFingerprint: FP })).rejects.toThrow(/Not an offline/)
  })
})

describe('HIGH-1 会话 token 绑 license_id(verifySessionToken)', () => {
  // SEC-AC-1 在线会话 token:{kind:'session', fingerprint, license_id},RSA-PSS 签名。
  // 若不传 expected_license_id,一张 trial 的主机绑定 token 可为同主机上更贵的 license 背书。
  let m: Minter
  const FP = 'a'.repeat(64)
  beforeEach(() => {
    m = makeMinter(2048)
  })

  const sessionToken = (fp: string, licenseId: string) =>
    m.signToken({ kind: 'session', fingerprint: fp, license_id: licenseId })

  it('匹配 license_id + 匹配主机 → 接受', () => {
    const token = sessionToken(FP, 'LIC-A')
    const p = verifySessionToken(token, m.publicPem, FP, 'LIC-A')
    expect(p.kind).toBe('session')
    expect(p.license_id).toBe('LIC-A')
  })

  it('异 license_id(trial 蹭付费)→ 拒', () => {
    const token = sessionToken(FP, 'LIC-A')
    expect(() => verifySessionToken(token, m.publicPem, FP, 'LIC-B')).toThrow(/different license/)
  })

  it('异主机(复制 token 到别机)→ 拒', () => {
    const token = sessionToken(FP, 'LIC-A')
    expect(() => verifySessionToken(token, m.publicPem, 'b'.repeat(64), 'LIC-A')).toThrow(/different machine/)
  })

  it('非 session token(缺 kind)→ 拒', () => {
    const token = m.signToken(onlinePayload())
    expect(() => verifySessionToken(token, m.publicPem, FP, 'LIC-TEST-0001')).toThrow(/not a session token/)
  })
})

describe('SEC-PK-1 内嵌信任锚 + 轮换背书', () => {
  it('有内嵌 key 时默认 authoritative;config key 未背书则不进信任集', () => {
    const embedded = makeMinter(2048)
    const rogue = makeMinter(2048)
    const pems = resolveTrustedPems({ embeddedPems: [embedded.publicPem], configPems: [rogue.publicPem] })
    // 只信任内嵌 key;rogue 签的 token 验不过。
    const rogueToken = rogue.signToken(onlinePayload())
    expect(() => verifyToken(rogueToken, pems)).toThrow()
  })

  it('坏背书包 → false', () => {
    const embedded = makeMinter(2048)
    const bad = { new_pub: makeMinter(2048).publicPem, sig: Buffer.from('bad').toString('base64') }
    expect(verifyKeyEndorsement(bad, [embedded.publicPem])).toBe(false)
  })
})

describe('SEC-TM-1 时钟回拨检测', () => {
  it('enforce:回拨超 skew → 拒;正常前进 → 放行', () => {
    const store = new MemoryStorage()
    const guard = new RollbackGuard({ policy: 'enforce', storage: store, skewMs: 86400_000 })
    const now = Date.now()
    // 先记录一个高水位(当前)
    guard.guard('LIC-T', now, false)
    // 正常:稍后的时间,放行
    expect(() => guard.guard('LIC-T', now + 1000, false)).not.toThrow()
    // 回拨 3 天(> 1 天 skew)→ 拒
    expect(() => guard.guard('LIC-T', now - 3 * 86400_000, false)).toThrow(/rollback/)
  })

  it('受信时间不触发回拨(trusted=true 跳过判定)', () => {
    const store = new MemoryStorage()
    store.set(lastseenKey('LIC-T'), new Date(Date.now()).toISOString())
    const guard = new RollbackGuard({ policy: 'enforce', storage: store, skewMs: 0 })
    expect(() => guard.guard('LIC-T', Date.now() - 10 * 86400_000, true)).not.toThrow()
  })
})
