// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import {
  deriveCorrelation,
  stableFingerprint,
  isHigherPriority,
  shouldMergeIntoParent,
  selectChainLinks,
  CHAIN_LINK_MAX,
  CHAIN_LINK_TARGET_CAP,
  GENERIC_CHAIN_ENTITIES,
  isGenericEntity,
  type CorrelatableAlert,
} from '../../server/services/alert-correlation'

function mk(over: Partial<CorrelatableAlert>): CorrelatableAlert {
  return {
    provider: 'WAZUH',
    title: '',
    ruleName: '',
    hostnames: [],
    sourceIps: [],
    usernames: [],
    destIps: [],
    ...over,
  }
}

describe('deriveCorrelation', () => {
  it('prefers hostname over ip/user', () => {
    const c = deriveCorrelation(mk({ hostnames: ['web01'], sourceIps: ['1.1.1.1'], usernames: ['bob'] }))
    expect(c).toEqual({ field: 'hostnames', key: 'web01' })
  })

  it('falls through to sourceIps then usernames then destIps', () => {
    expect(deriveCorrelation(mk({ sourceIps: ['1.1.1.1'], usernames: ['bob'] }))).toEqual({ field: 'sourceIps', key: '1.1.1.1' })
    expect(deriveCorrelation(mk({ usernames: ['bob'] }))).toEqual({ field: 'usernames', key: 'bob' })
    expect(deriveCorrelation(mk({ destIps: ['2.2.2.2'] }))).toEqual({ field: 'destIps', key: '2.2.2.2' })
  })

  it('skips blank entries and returns null when no entity present', () => {
    expect(deriveCorrelation(mk({ hostnames: ['', '  '], sourceIps: ['10.0.0.5'] }))).toEqual({ field: 'sourceIps', key: '10.0.0.5' })
    expect(deriveCorrelation(mk({}))).toBeNull()
  })
})

describe('stableFingerprint', () => {
  it('is stable across dynamic titles when rule+entity present', () => {
    const a = mk({ ruleName: 'Brute Force', hostnames: ['web01'], title: 'Failed login at 2026-07-12T10:00:01Z #a1b2' })
    const b = mk({ ruleName: 'Brute Force', hostnames: ['web01'], title: 'Failed login at 2026-07-12T10:00:59Z #z9y8' })
    expect(stableFingerprint(a)).toBe(stableFingerprint(b))
    expect(stableFingerprint(a)).not.toContain('2026') // title 噪声不进指纹
  })

  it('separates different rules or different hosts', () => {
    expect(stableFingerprint(mk({ ruleName: 'A', hostnames: ['h1'] }))).not.toBe(stableFingerprint(mk({ ruleName: 'B', hostnames: ['h1'] })))
    expect(stableFingerprint(mk({ ruleName: 'A', hostnames: ['h1'] }))).not.toBe(stableFingerprint(mk({ ruleName: 'A', hostnames: ['h2'] })))
  })

  it('hashes title only when no rule and no entity, converging dynamic noise length', () => {
    const fp = stableFingerprint(mk({ title: 'x'.repeat(500) }))
    expect(fp.startsWith('fp-WAZUH-')).toBe(true)
    expect(fp.length).toBeLessThanOrEqual(30)
    // 同 title 稳定
    expect(stableFingerprint(mk({ title: 'boom' }))).toBe(stableFingerprint(mk({ title: 'boom' })))
  })

  it('caps length at 255', () => {
    expect(stableFingerprint(mk({ ruleName: 'r'.repeat(400), hostnames: ['h'.repeat(400)] })).length).toBeLessThanOrEqual(255)
  })
})

describe('isHigherPriority', () => {
  it('P1 outranks P2..P4; equal or lower is not higher', () => {
    expect(isHigherPriority('P1', 'P3')).toBe(true)
    expect(isHigherPriority('P2', 'P2')).toBe(false)
    expect(isHigherPriority('P4', 'P1')).toBe(false)
  })

  it('unknown values never trigger an upgrade', () => {
    expect(isHigherPriority('P0', 'P3')).toBe(false)
    expect(isHigherPriority('P1', 'BOGUS')).toBe(true)
  })
})

describe('shouldMergeIntoParent', () => {
  it('merges same or lower severity into the existing ticket (storm suppression)', () => {
    expect(shouldMergeIntoParent('P3', 'P3')).toBe(true) // 同级 → 归并
    expect(shouldMergeIntoParent('P4', 'P2')).toBe(true) // 更低危 → 归并
  })

  it('does NOT merge a more urgent alert — it must get its own notified ticket', () => {
    expect(shouldMergeIntoParent('P1', 'P4')).toBe(false)
    expect(shouldMergeIntoParent('P2', 'P3')).toBe(false)
  })
})

describe('isGenericEntity（不拿来串攻击链的泛化实体）', () => {
  it('常见泛化账号 / 本机地址 / 公共 DNS 命中，大小写与首尾空白不影响', () => {
    for (const v of ['admin', 'Administrator', ' ROOT ', 'system', 'localhost', '127.0.0.1', '::1', '8.8.8.8', '1.1.1.1', 'NT AUTHORITY\\SYSTEM']) {
      expect(isGenericEntity(v)).toBe(true)
    }
  })

  it('具体主机 / 账号 / 内网地址不命中', () => {
    for (const v of ['bastion-01', 'alice', '10.0.0.5', '203.0.113.10', 'admin-portal']) {
      expect(isGenericEntity(v)).toBe(false)
    }
  })

  it('常量表全是小写（isGenericEntity 按小写比）', () => {
    for (const v of GENERIC_CHAIN_ENTITIES) expect(v).toBe(v.toLowerCase())
  })
})

describe('selectChainLinks（攻击链自动关联挑选）', () => {
  const c = (id: string, priority: string, relationCount = 0) => ({ id, ticketNumber: id.toUpperCase(), priority, relationCount })

  it('只挑比新单不紧急的旧单（被拆开的前序阶段），保持调用方给的新近顺序', () => {
    const out = selectChainLinks('P1', [c('a', 'P3'), c('b', 'P1'), c('c', 'P2')])
    expect(out.map((x) => x.id)).toEqual(['a', 'c'])
  })

  it('同级或更紧急的不挑：P2 新单不关联 P1 / P2 旧单', () => {
    expect(selectChainLinks('P2', [c('a', 'P1'), c('b', 'P2')])).toEqual([])
  })

  it('最多关联 CHAIN_LINK_MAX 张；已被关联满上限的旧单跳过', () => {
    const many = Array.from({ length: 9 }, (_, i) => c(`t${i}`, 'P4'))
    expect(selectChainLinks('P1', many)).toHaveLength(CHAIN_LINK_MAX)
    const out = selectChainLinks('P1', [c('full', 'P4', CHAIN_LINK_TARGET_CAP), c('ok', 'P4', CHAIN_LINK_TARGET_CAP - 1)])
    expect(out.map((x) => x.id)).toEqual(['ok'])
  })
})
