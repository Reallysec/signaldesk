// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import {
  AUDIT_RETENTION_MIN_DAYS,
  AUDIT_RETENTION_MAX_DAYS,
  GENESIS_HASH,
  auditCanonical,
  chainStartSeq,
  compareJsonbKeys,
  computeAuditHash,
  jsonbText,
  pgNumericText,
  resolveAuditRetentionDays,
  verifyChainRows,
  type AuditHashFields,
  type ChainRow,
} from '../../server/lib/audit-chain'
import { shouldAuditView } from '../../server/services/audit-view'
import { stripNul } from '../../server/services/audit'

/**
 * 金样本：来自真实 PostgreSQL 16 对同一行执行 audit_log_canonical() / audit_log_compute_hash()
 * 的输出（迁移 20261023000010 的函数）。TS 实现必须逐字复现，导出文件的外部校验才成立。
 */
const PG_ROW: AuditHashFields = {
  id: 'a3',
  tenantId: 't1',
  seq: 3,
  createdAt: new Date('2025-01-01T00:00:02.123Z'),
  userId: null,
  userName: null,
  type: 'LOGIN',
  action: '登录',
  description: null,
  severity: 'INFO',
  resourceType: null,
  resourceId: null,
  resourceName: null,
  before: { b: 1, aa: [1, 2.5, 'x"y\n'], z: null },
  after: null,
  ipAddress: null,
  userAgent: null,
  method: null,
  path: null,
  statusCode: 200,
  duration: null,
  success: true,
  errorMessage: null,
  metadata: { big: 1e21, tiny: 1.5e-7, 中文: '值' },
}
const PG_CANONICAL =
  '{"v": 1, "id": "a3", "seq": 3, "path": null, "type": "LOGIN", "after": null, "action": "登录", "before": {"b": 1, "z": null, "aa": [1, 2.5, "x\\"y\\n"]}, "method": null, "userId": null, "success": true, "duration": null, "metadata": {"big": 1000000000000000000000, "tiny": 0.00000015, "中文": "值"}, "severity": "INFO", "tenantId": "t1", "userName": null, "createdAt": "2025-01-01T00:00:02.123Z", "ipAddress": null, "userAgent": null, "resourceId": null, "statusCode": 200, "description": null, "errorMessage": null, "resourceName": null, "resourceType": null}'
const PG_PREV = 'e45ff54ace6019c3fa63ec88261b5b3de8b0bf7cb15ec334d8d67b99fa6314a0'
const PG_HASH = '775a82ab59dc0f7bfb708237b4d8a943fb5a394bc58a3e2fa022e94b8b52b797'

describe('audit-chain — 规范化序列化与 PostgreSQL jsonb 逐字一致', () => {
  it('复现 PG 的 canonical 文本', () => {
    expect(auditCanonical(PG_ROW)).toBe(PG_CANONICAL)
  })

  it('复现 PG 算出的 hash', () => {
    expect(computeAuditHash(PG_ROW, PG_PREV)).toBe(PG_HASH)
  })

  it('jsonb 键序：先比字节长度再比字节，不是字典序', () => {
    expect(['aa', 'z', 'b', '中文', 'tiny'].sort(compareJsonbKeys)).toEqual(['b', 'z', 'aa', 'tiny', '中文'])
  })

  it('数字按 numeric 十进制展开，不出现指数', () => {
    expect(pgNumericText(1e21)).toBe('1000000000000000000000')
    expect(pgNumericText(1.5e-7)).toBe('0.00000015')
    expect(pgNumericText(-2.5e-8)).toBe('-0.000000025')
    expect(pgNumericText(1.25e22)).toBe('12500000000000000000000')
    expect(pgNumericText(-0)).toBe('0')
    expect(pgNumericText(42)).toBe('42')
    expect(pgNumericText(0.1)).toBe('0.1')
    expect(pgNumericText(NaN)).toBe('null')
  })

  it('字符串转义与 escape_json 一致：控制字符小写 \\u00xx，非 ASCII 原样', () => {
    expect(jsonbText('a\u0001b\tc"\\é')).toBe('"a\\u0001b\\tc\\"\\\\é"')
    expect(jsonbText([])).toBe('[]')
    expect(jsonbText({})).toBe('{}')
  })
})

describe('audit-chain — 哈希稳定性', () => {
  it('JSON 字段的键插入顺序不影响结果', () => {
    const a = { ...PG_ROW, metadata: { x: 1, y: { q: 2, p: 3 } } }
    const b = { ...PG_ROW, metadata: { y: { p: 3, q: 2 }, x: 1 } }
    expect(computeAuditHash(a, GENESIS_HASH)).toBe(computeAuditHash(b, GENESIS_HASH))
  })

  it('createdAt 传 Date 或 ISO 字符串结果相同；undefined 与 null 等价', () => {
    const asString = { ...PG_ROW, createdAt: '2025-01-01T00:00:02.123Z' }
    expect(computeAuditHash(asString, PG_PREV)).toBe(PG_HASH)
    const withUndefined = { ...PG_ROW, userId: undefined as unknown as null }
    expect(computeAuditHash(withUndefined, PG_PREV)).toBe(PG_HASH)
  })

  it('JSON 里值为 undefined 的键按 JSON.stringify 语义丢弃（与 Prisma 写库一致）', () => {
    const a = { ...PG_ROW, metadata: { k: 1, gone: undefined } }
    const b = { ...PG_ROW, metadata: { k: 1 } }
    expect(computeAuditHash(a, GENESIS_HASH)).toBe(computeAuditHash(b, GENESIS_HASH))
  })

  it('任一字段或 prevHash 变化，hash 都变', () => {
    const base = computeAuditHash(PG_ROW, PG_PREV)
    expect(computeAuditHash({ ...PG_ROW, action: '登录 ' }, PG_PREV)).not.toBe(base)
    expect(computeAuditHash({ ...PG_ROW, success: false }, PG_PREV)).not.toBe(base)
    expect(computeAuditHash({ ...PG_ROW, seq: 4 }, PG_PREV)).not.toBe(base)
    expect(computeAuditHash(PG_ROW, GENESIS_HASH)).not.toBe(base)
  })
})

/** 造一条合法的链 */
function buildChain(n: number, start = { seq: 0, hash: GENESIS_HASH }): (ChainRow & { fields: AuditHashFields })[] {
  const rows: (ChainRow & { fields: AuditHashFields })[] = []
  let prev = start.hash
  for (let i = 1; i <= n; i++) {
    const seq = start.seq + i
    const fields: AuditHashFields = { ...PG_ROW, id: `r${seq}`, seq, action: `动作 ${seq}` }
    const hash = computeAuditHash(fields, prev)
    rows.push({ id: fields.id, seq, prevHash: prev, hash, recomputed: hash, fields })
    prev = hash
  }
  return rows
}

describe('audit-chain — 断链检测', () => {
  it('完整的链校验通过', () => {
    const rows = buildChain(5)
    expect(verifyChainRows(rows, { seq: 0, hash: GENESIS_HASH })).toEqual({ ok: true, checked: 5, break: null })
  })

  it('篡改中间一条的内容 → 在该条报 HASH_MISMATCH', () => {
    const rows = buildChain(5)
    // 攻击者改了 action，但没有（也无法在不改后续所有行的情况下）重算 hash
    const tampered = { ...rows[2].fields, action: '被改过' }
    rows[2] = { ...rows[2], recomputed: computeAuditHash(tampered, rows[2].prevHash) }
    const r = verifyChainRows(rows, { seq: 0, hash: GENESIS_HASH })
    expect(r.ok).toBe(false)
    expect(r.break).toMatchObject({ reason: 'HASH_MISMATCH', seq: 3, id: 'r3' })
    expect(r.checked).toBe(2)
  })

  it('篡改后重算本条 hash → 下一条报 PREV_HASH_MISMATCH', () => {
    const rows = buildChain(5)
    const tampered = { ...rows[2].fields, action: '被改过' }
    const forged = computeAuditHash(tampered, rows[2].prevHash)
    rows[2] = { ...rows[2], hash: forged, recomputed: forged }
    const r = verifyChainRows(rows, { seq: 0, hash: GENESIS_HASH })
    expect(r.break).toMatchObject({ reason: 'PREV_HASH_MISMATCH', seq: 4 })
  })

  it('删掉中间一条 → SEQ_GAP', () => {
    const rows = buildChain(5)
    rows.splice(1, 1)
    const r = verifyChainRows(rows, { seq: 0, hash: GENESIS_HASH })
    expect(r.break).toMatchObject({ reason: 'SEQ_GAP', seq: 3, expected: '2', actual: '3' })
  })

  it('删掉链头且没有锚点 → 第一条就断', () => {
    const rows = buildChain(5).slice(2)
    const r = verifyChainRows(rows, { seq: 0, hash: GENESIS_HASH })
    expect(r.break?.reason).toBe('SEQ_GAP')
    expect(r.break?.seq).toBe(3)
  })

  it('保留期清理后从锚点起校验通过；锚点 hash 不符则断', () => {
    const rows = buildChain(5)
    const anchor = { seq: rows[1].seq, hash: rows[1].hash }
    const rest = rows.slice(2)
    expect(verifyChainRows(rest, anchor).ok).toBe(true)
    const r = verifyChainRows(rest, { seq: anchor.seq, hash: GENESIS_HASH })
    expect(r.break).toMatchObject({ reason: 'PREV_HASH_MISMATCH', seq: 3 })
  })
})

describe('audit-chain — 保留期', () => {
  it('默认且最低 365 天，上限 3650', () => {
    expect(resolveAuditRetentionDays(null, 365)).toBe(365)
    expect(resolveAuditRetentionDays(30, 365)).toBe(AUDIT_RETENTION_MIN_DAYS)
    expect(resolveAuditRetentionDays(400, 365)).toBe(400)
    expect(resolveAuditRetentionDays(99999, 365)).toBe(AUDIT_RETENTION_MAX_DAYS)
    // 环境变量设短了同样被抬到 365
    expect(resolveAuditRetentionDays(null, 90)).toBe(365)
    expect(resolveAuditRetentionDays(null, 800)).toBe(800)
  })

  it('环境变量 <= 0 表示永久保留；脏的租户设置值被忽略', () => {
    expect(resolveAuditRetentionDays(null, 0)).toBe(0)
    expect(resolveAuditRetentionDays('400', 365)).toBe(365)
    expect(resolveAuditRetentionDays(1.5, 365)).toBe(365)
  })
})


describe('audit-chain — 两段链（存量段 -L..-1 + 新段 1..）', () => {
  /** 造一段从 startSeq 起、首条 prevHash 为创世值的链 */
  function segment(fromSeq: number, n: number): ChainRow[] {
    const rows: ChainRow[] = []
    let prev = GENESIS_HASH
    for (let i = 0; i < n; i++) {
      const seq = fromSeq + i
      const fields: AuditHashFields = { ...PG_ROW, id: `s${seq}`, seq }
      const hash = computeAuditHash(fields, prev)
      rows.push({ id: fields.id, seq, prevHash: prev, hash, recomputed: hash })
      prev = hash
    }
    return rows
  }

  it('存量段与新段在 -1 → 1 处衔接：新段首条 prevHash 是创世值，并核对存量链尾', () => {
    const legacy = segment(-3, 3)
    const fresh = segment(1, 2)
    const tail = legacy[2].hash
    const start = { seq: chainStartSeq(3), hash: GENESIS_HASH }
    expect(verifyChainRows([...legacy, ...fresh], start, { legacyTailHash: tail })).toMatchObject({ ok: true, checked: 5 })
    // 存量段被整段替换（链尾对不上登记值）
    expect(verifyChainRows([...legacy, ...fresh], start, { legacyTailHash: 'f'.repeat(64) }).break).toMatchObject({
      reason: 'LEGACY_TAIL_MISMATCH', seq: 1,
    })
    // 存量段最后一条被删：-2 之后直接是 1
    expect(verifyChainRows([...legacy.slice(0, 2), ...fresh], start, { legacyTailHash: tail }).break).toMatchObject({
      reason: 'SEQ_GAP', seq: 1, expected: '-1',
    })
    // 从锚点 -1 起（存量段已被清理）
    expect(verifyChainRows(fresh, { seq: -1, hash: tail }, { legacyTailHash: tail }).ok).toBe(true)
  })
})

describe('audit — 写入前去掉 NUL', () => {
  it('字符串与 JSON（含键）里的 \\u0000 被去掉，Date 等按 JSON 形态处理', () => {
    const out = stripNul({
      action: 'a\u0000b',
      metadata: { 'k\u0000': ['x\u0000', 1, null, { d: new Date('2025-01-01T00:00:00.000Z') }] },
    })
    expect(out).toEqual({ action: 'ab', metadata: { k: ['x', 1, null, { d: '2025-01-01T00:00:00.000Z' }] } })
  })
})

describe('audit-view — 查看类审计去重', () => {
  it('窗口内同一键只记一次，窗口过后再记', () => {
    const key = `test:${Math.random()}`
    expect(shouldAuditView(key, 1000, 10_000)).toBe(true)
    expect(shouldAuditView(key, 1000, 10_500)).toBe(false)
    expect(shouldAuditView(key, 1000, 11_000)).toBe(true)
    expect(shouldAuditView(`${key}:other`, 1000, 11_000)).toBe(true)
  })
})
